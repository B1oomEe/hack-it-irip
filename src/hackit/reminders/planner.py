"""Планировщик напоминаний: ставит сообщения в outbox. Каждая функция возвращает
число поставленных в outbox сообщений (дедуп — по dedup_key).

Какие ивенты «живые» (R10/R25): ивент не отменён (`cancelled_at IS NULL`), участие
в `participating`, либо в `finished` — только ивенты этапов `is_post_results`.
ActionState синхронизирует домен участия; планировщик их только читает (и двигает
`last_slot_at`), но сам ещё раз проверяет состав, активность человека и
ответственного — висящая галочка не должна приводить к сообщению.

Тихие часы (R31): в тихое время `now` ни одна функция ничего не ставит (и не двигает
`last_slot_at`) — догоняющее напоминание уйдёт в 09:00 по свежему состоянию. Строки,
которые всё же дождались тихих часов в outbox, перед отправкой проверяет
`reminders.staleness` (drain).

Известные ограничения:
- вехи и сводки ставятся только в 30-минутном окне после слота; если воркер лежал
  дольше, такое окно пропадает (догонять «за сутки» через полдня бессмысленно);
- окно, которое обрезают тихие часы, короче 30 минут: слот вехи/сводки в 22:30–22:59
  (например, «за час» до вехи в 23:40 = 22:40) после 23:00 уже не ставится, а к 09:00
  окно закрыто — если до 23:00 тик его не застал (воркер лежал), напоминание потеряно;
- дедлайн в тихие часы вскоре после `available_from` может не дать ни одного
  напоминания: initial сдвигается на 09:00 (уже после дедлайна), а «за час»
  на 22:00 — раньше `available_from`.
"""

from datetime import datetime, timedelta

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.clock import is_quiet
from hackit.db.models import (
    ActionState,
    Hackathon,
    Participation,
    RosterEntry,
    Stage,
    Team,
    TeamEvent,
    User,
)
from hackit.domain.types import EventKind, PartStatus
from hackit.notify.messages import (
    Msg,
    group_summary,
    milestone,
    msg_to_payload,
    reminder,
    team_summary,
)
from hackit.notify.outbox import enqueue
from hackit.reminders.schedule import action_slots, milestone_slots, next_due_slot, summary_slots

# окно, в котором ещё ставим «точечные» слоты (вехи, сводки) — воркер ходит раз в минуту
_WINDOW = timedelta(minutes=30)
# с запасом: слоты вех/сводок не раньше чем за ~1,5 суток до своего времени
_LOOKAHEAD = timedelta(days=2)


def _live_event():
    return and_(
        TeamEvent.cancelled_at.is_(None),
        or_(
            Participation.status == PartStatus.participating,
            and_(Participation.status == PartStatus.finished, Stage.is_post_results.is_(True)),
        ),
    )


def _event_ctx(*cols):
    """select(*cols) по ивенту с его участием, этапом, командой и хаком."""
    return (
        select(*cols)
        .select_from(TeamEvent)
        .join(Participation, Participation.id == TeamEvent.participation_id)
        .join(Stage, Stage.id == TeamEvent.stage_id)
        .join(Team, Team.id == Participation.team_id)
        .join(Hackathon, Hackathon.id == Participation.hackathon_id)
    )


def _in_window(slot_at: datetime, now: datetime) -> bool:
    return slot_at <= now < slot_at + _WINDOW


async def plan_actions(s: AsyncSession, now: datetime) -> int:
    """Для каждого невыполненного дела с доступным слотом (`next_due_slot`) ставит
    напоминание в outbox и обновляет `last_slot_at`.

    Отбор: `done_at IS NULL`, живой ивент вида personal/team (team — только
    `user_id == assignee_id`), человек активен и в составе, ивент уже открыт и
    дедлайн ещё не прошёл (после дедлайна — тишина, даже если воркер лежал).
    `available_from = max(participating_since, state.created_at, opens_at)`.
    Нет `tg_id` -> ничего не ставим и `last_slot_at` не трогаем (слот достанется
    человеку, когда он запустит бота). Если такой dedup_key уже в outbox —
    сообщение уже стоит, `last_slot_at` всё равно сдвигается на слот.
    """
    if is_quiet(now):
        return 0
    stmt = (
        _event_ctx(ActionState, TeamEvent, Participation, Team, Hackathon, User)
        .join(ActionState, ActionState.team_event_id == TeamEvent.id)
        .join(User, User.id == ActionState.user_id)
        .join(
            RosterEntry,
            and_(
                RosterEntry.participation_id == Participation.id,
                RosterEntry.user_id == ActionState.user_id,
            ),
        )
        .where(
            ActionState.done_at.is_(None),
            _live_event(),
            or_(
                TeamEvent.kind == EventKind.personal,
                and_(
                    TeamEvent.kind == EventKind.team,
                    TeamEvent.assignee_id == ActionState.user_id,
                ),
            ),
            User.is_active.is_(True),
            User.tg_id.is_not(None),
            Participation.participating_since.is_not(None),
            or_(TeamEvent.opens_at.is_(None), TeamEvent.opens_at <= now),
            or_(TeamEvent.due_at.is_(None), TeamEvent.due_at > now),
        )
        .order_by(ActionState.id)
    )
    n = 0
    for st, te, part, team, hack, user in (await s.execute(stmt)).all():
        available_from = max(
            x for x in (part.participating_since, st.created_at, te.opens_at) if x is not None
        )
        slot = next_due_slot(
            action_slots(available_from=available_from, due_at=te.due_at),
            now=now,
            last_slot_at=st.last_slot_at,
            snoozed_until=st.snoozed_until,
        )
        if slot is None:
            continue
        msg = reminder(team.name, hack.title, te.title, te.due_at, te.action_url, st.id)
        if await enqueue(
            s,
            dedup_key=f"rem:{st.id}:{slot.at.isoformat()}",
            chat_id=user.tg_id,
            method="message",
            payload=msg_to_payload(msg),
            send_after=now,
        ):
            n += 1
        st.last_slot_at = slot.at
    await s.flush()
    return n


async def plan_milestones(s: AsyncSession, now: datetime) -> int:
    """Напоминания о вехах хакатона (`milestone_slots`) -> outbox.

    Время вехи (R32) — `opens_at` (начало), иначе `due_at`. Каждому активному из
    состава с `tg_id`, если `slot ≤ now < slot + 30 мин`; ключ
    `ms:{te.id}:{user.id}:{slot}`.
    """
    if is_quiet(now):
        return 0
    at_col = func.coalesce(TeamEvent.opens_at, TeamEvent.due_at)
    stmt = (
        _event_ctx(TeamEvent, Team, Hackathon, User)
        .join(RosterEntry, RosterEntry.participation_id == Participation.id)
        .join(User, User.id == RosterEntry.user_id)
        .where(
            TeamEvent.kind == EventKind.milestone,
            _live_event(),
            at_col > now,
            at_col <= now + _LOOKAHEAD,
            User.is_active.is_(True),
            User.tg_id.is_not(None),
        )
        .order_by(TeamEvent.id, User.id)
    )
    n = 0
    for te, team, hack, user in (await s.execute(stmt)).all():
        at = te.opens_at or te.due_at
        for slot in milestone_slots(at):
            if not _in_window(slot.at, now):
                continue
            if await enqueue(
                s,
                dedup_key=f"ms:{te.id}:{user.id}:{slot.at.isoformat()}",
                chat_id=user.tg_id,
                method="message",
                payload=msg_to_payload(milestone(team.name, hack.title, te.title, at)),
                send_after=now,
            ):
                n += 1
    return n


async def plan_summaries(s: AsyncSession, now: datetime) -> int:
    """Сводки по дедлайну (`summary_slots`) -> outbox.

    Живые personal/team ивенты с дедлайном, уже открытые, у команд с привязанным
    чатом (`Team.chat_id`); слот в окне `slot ≤ now < slot + 30 мин`; ключ
    `sum:{te.id}:{slot}`. personal — по активным из состава: отметились / не
    отметились / не запустили бота (нет `tg_id`); сводка, только если кто-то не
    отметился. team — только если у ответственного ещё не сделано; нет ответственного
    (или он неактивен / не в составе) -> «ответственный не назначен».
    """
    if is_quiet(now):
        return 0
    stmt = (
        _event_ctx(TeamEvent, Participation, Team, Hackathon)
        .where(
            TeamEvent.kind.in_([EventKind.personal, EventKind.team]),
            _live_event(),
            Team.chat_id.is_not(None),
            TeamEvent.due_at > now,
            TeamEvent.due_at <= now + _LOOKAHEAD,
            or_(TeamEvent.opens_at.is_(None), TeamEvent.opens_at <= now),
        )
        .order_by(TeamEvent.id)
    )
    n = 0
    for te, part, team, hack in (await s.execute(stmt)).all():
        for slot in summary_slots(te.due_at):
            if not _in_window(slot, now):
                continue
            msg = await _summary_msg(s, te, part, hack, now)
            if msg is None:
                continue
            if await enqueue(
                s,
                dedup_key=f"sum:{te.id}:{slot.isoformat()}",
                chat_id=team.chat_id,
                method="message",
                payload=msg_to_payload(msg),
                send_after=now,
            ):
                n += 1
    return n


async def _summary_msg(
    s: AsyncSession, te: TeamEvent, part: Participation, hack: Hackathon, now: datetime
) -> Msg | None:
    if te.kind == EventKind.team:
        name = "не назначен"
        if te.assignee_id is not None:
            done_at = await s.scalar(
                select(ActionState.done_at).where(
                    ActionState.team_event_id == te.id, ActionState.user_id == te.assignee_id
                )
            )
            if done_at is not None:
                return None
            assignee = await s.scalar(
                select(User.display_name)
                .join(RosterEntry, RosterEntry.user_id == User.id)
                .where(
                    User.id == te.assignee_id,
                    User.is_active.is_(True),
                    RosterEntry.participation_id == part.id,
                )
            )
            name = assignee or name
        return team_summary(hack.title, te.title, te.due_at, name, done=False)

    rows = (
        await s.execute(
            select(User.display_name, User.tg_id, ActionState.done_at)
            .join(RosterEntry, RosterEntry.user_id == User.id)
            .outerjoin(
                ActionState,
                and_(ActionState.team_event_id == te.id, ActionState.user_id == User.id),
            )
            .where(RosterEntry.participation_id == part.id, User.is_active.is_(True))
            .order_by(User.display_name, User.id)
        )
    ).all()
    done = [name for name, _, done_at in rows if done_at is not None]
    not_done = [name for name, tg, done_at in rows if done_at is None and tg is not None]
    not_started = [name for name, tg, done_at in rows if done_at is None and tg is None]
    if not not_done and not not_started:
        return None
    return group_summary(
        hack.title, te.title, te.due_at, te.action_url, done, not_done, not_started, now
    )
