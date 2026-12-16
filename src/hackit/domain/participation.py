"""Участие команды в хакатоне (§6, §7, §8).

Управляет участием капитан команды или суперадмин (иначе Forbidden).

Переходы статусов: `considering→proposed|participating|declined`,
`proposed→participating|declined`, `declined→proposed|participating`,
`participating→finished` (только через `finish`); прочие → Invalid.

ActionState («галочки») существуют только у участий в `participating`/`finished`:
personal → по одному на каждого из состава; team → один на `assignee_id` (если задан,
ответственный обязан быть в составе — иначе Invalid); milestone → нет.
R38: у неотменённого командного действия без ответственного (или с ответственным вне
состава) ответственный по умолчанию — капитан, если он в составе, иначе первый из
состава по имени; пустой состав → None. Применяется при взятии, добавлении ивента,
копировании базового ивента и каждой синхронизации (`sync_states`).
Изменение состава/ивентов/ответственного у участия в `participating` синхронизирует
их: недостающие создаются, лишние незакрытые (`done_at IS NULL`) удаляются.
Повторный вход в `participating` (после declined) анонс не дублирует: dedup_key `part:{id}`.
Сообщения — method `message`, send_after = now (или `clock.now()`, если now не передан).

Дела новичка (спека §3.1, `TeamEvent.system`): у участия в `participating` есть личное дело
регистрации — унаследованный ивент со словом «регистрац» или своё `system='reg'`
(`ensure_registration_tasks`). Вступивший после эффективного дедлайна регистрации
(«поздний новичок», `TeamMember.joined_at`) личных ивентов регистрации не получает, вместо
них — `system='ask'` (ему) и `system='add'` (капитану или первому из состава); R38 их не
переназначает, уход человека из команды или состава их отменяет (`cancel_join_tasks`).
"""

from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.db.models import (
    ActionState,
    BaseEvent,
    Case,
    Hackathon,
    HackLink,
    Note,
    Participation,
    ParticipationCase,
    Poll,
    PollVote,
    RosterEntry,
    Stage,
    Team,
    TeamEvent,
    TeamMember,
    User,
)
from hackit.domain import registration, submissions
from hackit.domain.errors import Conflict, Forbidden, Invalid, NotFound
from hackit.domain.types import (
    UNSET,
    Actor,
    CaseItem,
    EventKind,
    EventStatusItem,
    HackStatus,
    HackSummary,
    LinkDraft,
    NoteView,
    ParticipationChoice,
    ParticipationView,
    PartStatus,
    PollKind,
    PollOptionView,
    PollView,
    RosterItem,
    StageView,
    TeamEventView,
    TeamParticipation,
    TeamRef,
    UserRef,
)
from hackit.notify.messages import (
    msg_to_payload,
    participating_announce,
    prize_post,
    team_join_captain,
    team_join_welcome,
)
from hackit.notify.outbox import enqueue

_TRANSITIONS: dict[PartStatus, tuple[PartStatus, ...]] = {
    PartStatus.considering: (PartStatus.proposed, PartStatus.participating, PartStatus.declined),
    PartStatus.proposed: (PartStatus.participating, PartStatus.declined),
    PartStatus.declined: (PartStatus.proposed, PartStatus.participating),
    # участие можно снять (команда отказалась после старта) — R11
    PartStatus.participating: (PartStatus.declined,),
}


# участия «в работе»: новичок попадает в их составы
ACTIVE_STATUSES = (PartStatus.considering, PartStatus.proposed, PartStatus.participating)

SYS_REG, SYS_ASK, SYS_ADD = "reg", "ask", "add"  # TeamEvent.system
JOIN_SYSTEMS = (SYS_ASK, SYS_ADD)
REG_TASK_TITLE = "Зарегистрироваться на хакатон"
ASK_TASK_TITLE = "Попроси капитана добавить тебя в команду на платформе хакатона"


def add_task_title(name: str) -> str:
    return f"Добавить {name} в команду на платформе хакатона"


def is_registration_event(te: TeamEvent) -> bool:
    """Личный ивент регистрации участия: своё дело `system='reg'` или «регистрац» в названии
    (своё «Зарегистрироваться» слова «регистрац» не содержит — отсюда явная метка)."""
    return te.kind == EventKind.personal and (
        te.system == SYS_REG or registration.is_registration_title(te.title)
    )


async def has_registration_task(s: AsyncSession, part: Participation) -> bool:
    """Есть ли у участия неотменённое личное дело регистрации — по ивентам самого участия,
    а не хака (команда могла удалить или отменить унаследованный)."""
    events = await s.scalars(
        select(TeamEvent).where(
            TeamEvent.participation_id == part.id,
            TeamEvent.kind == EventKind.personal,
            TeamEvent.cancelled_at.is_(None),
        )
    )
    return any(is_registration_event(te) for te in events)


def _is_late(joined_at: datetime | None, deadline: datetime | None) -> bool:
    return joined_at is not None and deadline is not None and joined_at > deadline


async def _joined(s: AsyncSession, team_id: int) -> dict[int, datetime]:
    """Когда члены команды вступили в неё: {user_id: joined_at}. Капитана нет: он не бывает
    «поздним новичком» — некого просить добавить его и некому поручать «добавь капитана»."""
    rows = await s.execute(
        select(TeamMember.user_id, TeamMember.joined_at)
        .join(Team, Team.id == TeamMember.team_id)
        .where(TeamMember.team_id == team_id, TeamMember.user_id != Team.captain_id)
    )
    return {u: at for u, at in rows.all()}


async def _reg_deadline(s: AsyncSession, hack: Hackathon) -> datetime | None:
    dl = (await registration.deadlines(s, [hack]))[hack.id]
    return dl.at if dl is not None else None


def _is_manager(actor: Actor, team: Team) -> bool:
    return actor.is_superadmin or team.captain_id == actor.user_id


def _can_manage(actor: Actor, team: Team) -> None:
    if not _is_manager(actor, team):
        raise Forbidden("Управлять может только капитан или суперадмин")


async def _team(s: AsyncSession, team_id: int, *, lock: bool = False) -> Team:
    if lock:  # FOR UPDATE: вступление новичка и «Берём» у одной команды — по очереди
        team = await s.get(Team, team_id, with_for_update=True, populate_existing=True)
    else:
        team = await s.get(Team, team_id)
    if team is None:
        raise NotFound("Команда не найдена")
    return team


async def _part(s: AsyncSession, part_id: int) -> Participation:
    part = await s.get(Participation, part_id)
    if part is None:
        raise NotFound("Участие не найдено")
    return part


async def _managed_part(s: AsyncSession, actor: Actor, part_id: int, *, lock: bool = False):
    part = await _part(s, part_id)
    team = await _team(s, part.team_id, lock=lock)
    if lock:
        await s.refresh(part)
    _can_manage(actor, team)
    return part, team


async def _managed_event(s: AsyncSession, actor: Actor, team_event_id: int):
    te = await s.get(TeamEvent, team_event_id)
    if te is None:
        raise NotFound("Ивент не найден")
    part, team = await _managed_part(s, actor, te.participation_id)
    return te, part, team


async def _check_assignee(s: AsyncSession, part: Participation, assignee_id: int | None) -> None:
    if assignee_id is None:
        return
    in_roster = await s.scalar(
        select(RosterEntry.user_id).where(
            RosterEntry.participation_id == part.id, RosterEntry.user_id == assignee_id
        )
    )
    if in_roster is None:
        raise Invalid("Ответственный должен быть в составе")


def check_window(opens_at: datetime | None, due_at: datetime | None) -> None:
    """Начало ивента не позже дедлайна (точечная веха: начало = конец) — иначе Invalid."""
    if opens_at is not None and due_at is not None and opens_at > due_at:
        raise Invalid("Начало ивента позже дедлайна")


async def _next_sort(s: AsyncSession, part_id: int, stage_id: int) -> int:
    top = await s.scalar(
        select(func.max(TeamEvent.sort)).where(
            TeamEvent.participation_id == part_id, TeamEvent.stage_id == stage_id
        )
    )
    return 0 if top is None else top + 1


async def _fill_assignees(s: AsyncSession, part: Participation) -> None:
    """R38: ответственный по умолчанию для командных действий (см. docstring модуля)."""
    roster = list(
        await s.scalars(
            select(User.id)
            .join(RosterEntry, RosterEntry.user_id == User.id)
            .where(RosterEntry.participation_id == part.id)
            .order_by(User.display_name, User.id)
        )
    )
    stmt = select(TeamEvent).where(
        TeamEvent.participation_id == part.id,
        TeamEvent.kind == EventKind.team,
        TeamEvent.cancelled_at.is_(None),
    )
    # дела новичка ('ask' / 'add') адресны: их не переназначаем
    orphans = [
        te
        for te in await s.scalars(stmt)
        if te.assignee_id not in roster and te.system not in JOIN_SYSTEMS
    ]
    if not orphans:
        return
    default = None
    if roster:
        team = await s.get(Team, part.team_id)
        default = team.captain_id if team is not None and team.captain_id in roster else roster[0]
    for te in orphans:
        te.assignee_id = default
    await s.flush()


async def sync_states(s: AsyncSession, part: Participation, now: datetime) -> None:
    """ActionState = ожидаемые пары (ивент, человек); лишние незакрытые удаляются.
    Новые получают `created_at=now` — от него планировщик считает «доступно с».
    Сначала назначает ответственных по умолчанию (R38). Зовут и другие модули домена
    (пул, команды), когда меняют ивенты или составы участий."""
    await _fill_assignees(s, part)
    if part.status == PartStatus.declined:
        await _delete_open_states(s, part)
        return
    if part.status not in (PartStatus.participating, PartStatus.finished):
        return
    # после финиша живы только ивенты этапов «после итогов» (R10)
    post_only = part.status == PartStatus.finished
    post_stages = set(
        await s.scalars(
            select(Stage.id).where(
                Stage.hackathon_id == part.hackathon_id, Stage.is_post_results.is_(True)
            )
        )
    )
    roster = set(
        await s.scalars(select(RosterEntry.user_id).where(RosterEntry.participation_id == part.id))
    )
    events = list(await s.scalars(select(TeamEvent).where(TeamEvent.participation_id == part.id)))
    joined: dict[int, datetime] | None = None
    hack_deadline: list[datetime | None] = []  # эффективный дедлайн хака, лениво
    desired: set[tuple[int, int]] = set()
    for te in events:
        if te.cancelled_at is not None or (post_only and te.stage_id not in post_stages):
            continue
        if te.kind == EventKind.personal and is_registration_event(te):
            # вступившему после срока регистрации её дело не назначается (спека §3.1); у дела
            # без срока (заведено после дедлайна) порог — эффективный дедлайн хака
            if joined is None:
                joined = await _joined(s, part.team_id)
            due = te.due_at
            if due is None:
                if not hack_deadline:
                    hack = await s.get(Hackathon, part.hackathon_id)
                    hack_deadline.append(await _reg_deadline(s, hack))
                due = hack_deadline[0]
            desired.update((te.id, u) for u in roster if not _is_late(joined.get(u), due))
        elif te.kind == EventKind.personal:
            desired.update((te.id, u) for u in roster)
        elif te.kind == EventKind.team and te.assignee_id in roster:
            desired.add((te.id, te.assignee_id))
    existing = (
        await s.execute(
            select(
                ActionState.id, ActionState.team_event_id, ActionState.user_id, ActionState.done_at
            ).where(ActionState.team_event_id.in_([te.id for te in events]))
        )
    ).all()
    have = {(ev, u) for _, ev, u, _ in existing}
    stale = [sid for sid, ev, u, done in existing if done is None and (ev, u) not in desired]
    if stale:
        await s.execute(delete(ActionState).where(ActionState.id.in_(stale)))
    s.add_all(
        ActionState(team_event_id=ev, user_id=u, created_at=now) for ev, u in sorted(desired - have)
    )
    await s.flush()


_sync_states = sync_states


async def _delete_open_states(s: AsyncSession, part: Participation) -> None:
    ids = select(TeamEvent.id).where(TeamEvent.participation_id == part.id)
    await s.execute(
        delete(ActionState).where(ActionState.team_event_id.in_(ids), ActionState.done_at.is_(None))
    )


async def ensure_registration_tasks(
    s: AsyncSession, part: Participation, now: datetime, *, newcomer_id: int | None = None
) -> None:
    """Дела регистрации участия в `participating` (иначе ничего); идемпотентна.

    Нет личного дела регистрации (`has_registration_task`) — своё: первый этап хака,
    `kind=personal`, `system='reg'`, «Зарегистрироваться на хакатон», ссылка — регистрации
    хака, срок — эффективный дедлайн, если он ещё впереди. Поздним новичкам состава
    (`joined_at` позже дедлайна; с `newcomer_id` — только ему) — `system='ask'` (ему же) и
    `system='add'` (капитану, если он в составе, иначе первому по имени, кроме новичка; нет
    такого — дела нет), оба `kind=team` без срока, `subject_user_id` = новичок; повторно не
    заводятся, пока есть неотменённые. У хака без этапов — ничего (`stage_id NOT NULL`)."""
    if part.status != PartStatus.participating:
        return
    stage_id = await s.scalar(
        select(Stage.id)
        .where(Stage.hackathon_id == part.hackathon_id)
        .order_by(Stage.sort, Stage.id)
        .limit(1)
    )
    if stage_id is None:
        return
    hack = await s.get(Hackathon, part.hackathon_id)
    deadline = await _reg_deadline(s, hack)
    url = hack.registration_url or None
    live = [
        te
        for te in await s.scalars(select(TeamEvent).where(TeamEvent.participation_id == part.id))
        if te.cancelled_at is None
    ]
    sort = await _next_sort(s, part.id, stage_id)
    added: list[TeamEvent] = []

    def add(**fields) -> None:
        added.append(
            TeamEvent(
                participation_id=part.id,
                base_event_id=None,
                stage_id=stage_id,
                overridden=False,
                sort=sort + len(added),
                **fields,
            )
        )

    if not await has_registration_task(s, part):
        add(
            title=REG_TASK_TITLE,
            kind=EventKind.personal,
            system=SYS_REG,
            action_url=url,
            due_at=deadline if deadline is not None and deadline > now else None,
        )

    roster = list(
        (
            await s.execute(
                select(User.id, User.display_name)
                .join(RosterEntry, RosterEntry.user_id == User.id)
                .where(RosterEntry.participation_id == part.id)
                .order_by(User.display_name, User.id)
            )
        ).all()
    )
    names = dict(roster)
    joined = await _joined(s, part.team_id)
    candidates = [newcomer_id] if newcomer_id is not None else list(names)
    late = [u for u in candidates if u in names and _is_late(joined.get(u), deadline)]
    if late:
        team = await _team(s, part.team_id)
        have = {(te.system, te.subject_user_id) for te in live if te.system in JOIN_SYSTEMS}
        for uid in late:
            if (SYS_ASK, uid) not in have:
                add(
                    title=ASK_TASK_TITLE,
                    kind=EventKind.team,
                    system=SYS_ASK,
                    subject_user_id=uid,
                    assignee_id=uid,
                    action_url=url,
                )
            others = [u for u in names if u != uid]
            helper = team.captain_id if team.captain_id in others else next(iter(others), None)
            if (SYS_ADD, uid) not in have and helper is not None:
                add(
                    title=add_task_title(names[uid]),
                    kind=EventKind.team,
                    system=SYS_ADD,
                    subject_user_id=uid,
                    assignee_id=helper,
                )
    if added:
        s.add_all(added)
        await s.flush()


async def cancel_join_tasks(
    s: AsyncSession, part_ids, user_ids: Sequence[int], now: datetime
) -> None:
    """Отменяет дела новичка ('ask' / 'add') о людях `user_ids` в участиях `part_ids`
    (список id или подзапрос): человек ушёл из команды или из состава. Незакрытые галочки
    по ним снимет следующая `sync_states`."""
    await s.execute(
        update(TeamEvent)
        .where(
            TeamEvent.participation_id.in_(part_ids),
            TeamEvent.system.in_(JOIN_SYSTEMS),
            TeamEvent.subject_user_id.in_(list(user_ids)),
            TeamEvent.cancelled_at.is_(None),
        )
        .values(cancelled_at=now)
    )


async def cancel_own_registration(s: AsyncSession, part: Participation, now: datetime) -> None:
    """В участие пришёл унаследованный личный ивент регистрации — своё `system='reg'` больше
    не нужно (`cancelled_at=now`)."""
    await s.execute(
        update(TeamEvent)
        .where(
            TeamEvent.participation_id == part.id,
            TeamEvent.system == SYS_REG,
            TeamEvent.cancelled_at.is_(None),
        )
        .values(cancelled_at=now)
    )


async def enroll_newcomer(
    s: AsyncSession,
    team_id: int,
    user_id: int,
    now: datetime,
    *,
    invitation_id: int,
    miniapp_url: str | None,
) -> list[Participation]:
    """Новичок команды — в составы её участий `considering|proposed|participating` (только
    недостающие `RosterEntry`), дела регистрации (`ensure_registration_tasks`) и галочки
    (`sync_states`). Outbox: приветствие новичку (dedup `join:{invitation_id}`, кнопка
    «Открыть Дела» на `miniapp_url`) и капитану (dedup `join-cap:{invitation_id}`); у кого
    нет `tg_id` — тому не шлём. Возвращает участия по id."""
    team = await _team(s, team_id)
    rows = (
        await s.execute(
            select(Participation, Hackathon.title)
            .join(Hackathon, Hackathon.id == Participation.hackathon_id)
            .where(Participation.team_id == team_id, Participation.status.in_(ACTIVE_STATUSES))
            .order_by(Participation.id)
        )
    ).all()
    parts = [p for p, _ in rows]
    titles = [t for _, t in rows]
    already = set(
        await s.scalars(
            select(RosterEntry.participation_id).where(
                RosterEntry.user_id == user_id,
                RosterEntry.participation_id.in_([p.id for p in parts]),
            )
        )
    )
    s.add_all(
        RosterEntry(participation_id=p.id, user_id=user_id) for p in parts if p.id not in already
    )
    await s.flush()
    for p in parts:
        await ensure_registration_tasks(s, p, now, newcomer_id=user_id)
        await sync_states(s, p, now)

    user = await s.get(User, user_id)
    if user is not None and user.tg_id is not None:
        await enqueue(
            s,
            dedup_key=f"join:{invitation_id}",
            chat_id=user.tg_id,
            method="message",
            payload=msg_to_payload(team_join_welcome(team.name, titles, miniapp_url)),
            send_after=now,
        )
    captain = await s.get(User, team.captain_id)
    if user is not None and captain is not None and captain.tg_id is not None:
        msg = team_join_captain(user.display_name, team.name, titles)
        await enqueue(
            s,
            dedup_key=f"join-cap:{invitation_id}",
            chat_id=captain.tg_id,
            method="message",
            payload=msg_to_payload(msg),
            send_after=now,
        )
    return parts


async def _announce(s: AsyncSession, part: Participation, team: Team, now: datetime) -> None:
    hack = await s.get(Hackathon, part.hackathon_id)
    names = sorted(
        await s.scalars(
            select(User.display_name)
            .join(RosterEntry, RosterEntry.user_id == User.id)
            .where(RosterEntry.participation_id == part.id)
        )
    )
    cases = list(
        await s.scalars(
            select(Case.title)
            .join(ParticipationCase, ParticipationCase.case_id == Case.id)
            .where(ParticipationCase.participation_id == part.id)
            .order_by(Case.sort, Case.id)
        )
    )
    url = await s.scalar(
        select(TeamEvent.action_url)
        .join(Stage, Stage.id == TeamEvent.stage_id)
        .where(
            TeamEvent.participation_id == part.id,
            TeamEvent.kind == EventKind.personal,
            TeamEvent.action_url.is_not(None),
            TeamEvent.action_url != "",
        )
        .order_by(Stage.sort, Stage.id, TeamEvent.sort, TeamEvent.id)
        .limit(1)
    )
    msg = participating_announce(
        team.name, hack.title, names, cases, url or hack.registration_url or None
    )
    await enqueue(
        s,
        dedup_key=f"part:{part.id}",
        chat_id=team.chat_id,
        method="message",
        payload=msg_to_payload(msg),
        send_after=now,
    )


async def _taken(s: AsyncSession, team_id: int, hack_id: int) -> bool:
    """Есть ли у команды участие в этом хакатоне (любого статуса)."""
    exists = await s.scalar(
        select(Participation.id).where(
            Participation.team_id == team_id, Participation.hackathon_id == hack_id
        )
    )
    return exists is not None


async def mine_for_hacks(
    s: AsyncSession, actor: Actor, hack_ids: Sequence[int]
) -> dict[int, list[TeamParticipation]]:
    """Участия в хаках `hack_ids` команд, где человек состоит (TeamMember), любого статуса,
    одним запросом: {hack_id: [...] по id команды}; хаки без таких участий в словарь не
    попадают. Только собственные команды — суперадмин получает свои, а не все."""
    if not hack_ids:
        return {}
    stmt = (
        select(
            Participation.hackathon_id,
            Participation.id,
            Participation.team_id,
            Participation.status,
        )
        .join(
            TeamMember,
            (TeamMember.team_id == Participation.team_id) & (TeamMember.user_id == actor.user_id),
        )
        .where(Participation.hackathon_id.in_(hack_ids))
        .order_by(Participation.team_id)
    )
    out: dict[int, list[TeamParticipation]] = {}
    for hid, pid, tid, st in (await s.execute(stmt)).all():
        out.setdefault(hid, []).append(
            TeamParticipation(participation_id=pid, team_id=tid, status=st)
        )
    return out


async def mine_for_hack(s: AsyncSession, actor: Actor, hack_id: int) -> list[TeamParticipation]:
    """`mine_for_hacks` для одного хака (деталь хака)."""
    return (await mine_for_hacks(s, actor, [hack_id])).get(hack_id, [])


async def take(
    s: AsyncSession, actor: Actor, team_id: int, hack_id: int, now: datetime
) -> Participation:
    """Капитан/суперадмин. Хак должен быть в `pool` (иначе Invalid; архивный — «Регистрация
    на хак закрыта»); уже взят этой
    командой → Conflict (в т.ч. при гонке двух нажатий — по уникальности, вставка
    в savepoint). Создаёт участие `considering`, состав = все члены команды,
    по TeamEvent на каждый базовый ивент (`base_event_id`, stage_id, title, kind,
    opens_at, due_at, action_url, sort; `overridden=False`; у командных действий
    ответственный по умолчанию — R38). ActionState и сообщений нет (бот молчит).
    Строка команды — под FOR UPDATE: состав не разойдётся с параллельным вступлением."""
    team = await _team(s, team_id, lock=True)
    _can_manage(actor, team)
    # FOR SHARE: снятие с каталога (`pool.review`, FOR UPDATE) ждёт эту транзакцию и видит
    # участие, а «Берём» после снятия видит `rejected` — снятый хак не останется с участием
    hack = await s.get(Hackathon, hack_id, with_for_update={"read": True}, populate_existing=True)
    if hack is None:
        raise NotFound("Хакатон не найден")
    if hack.status == HackStatus.archived:
        raise Invalid("Регистрация на хак закрыта")
    if hack.status != HackStatus.pool:
        raise Invalid("Хакатон не в пуле")
    if await _taken(s, team_id, hack_id):
        raise Conflict("Команда уже взяла этот хакатон")
    part = Participation(team_id=team_id, hackathon_id=hack_id, status=PartStatus.considering)
    try:
        # savepoint: параллельное нажатие «Берём» упрётся в уникальность, сессия цела
        async with s.begin_nested():
            s.add(part)
            await s.flush()
    except IntegrityError as e:
        raise Conflict("Команда уже взяла этот хакатон") from e
    members = await s.scalars(select(TeamMember.user_id).where(TeamMember.team_id == team_id))
    s.add_all(RosterEntry(participation_id=part.id, user_id=uid) for uid in members)
    base_events = await s.scalars(
        select(BaseEvent)
        .join(Stage, Stage.id == BaseEvent.stage_id)
        .where(BaseEvent.hackathon_id == hack_id)
        .order_by(Stage.sort, Stage.id, BaseEvent.sort, BaseEvent.id)
    )
    s.add_all(
        TeamEvent(
            participation_id=part.id,
            base_event_id=be.id,
            stage_id=be.stage_id,
            title=be.title,
            kind=be.kind,
            opens_at=be.opens_at,
            due_at=be.due_at,
            action_url=be.action_url,
            sort=be.sort,
            overridden=False,
        )
        for be in base_events
    )
    await s.flush()
    await _fill_assignees(s, part)
    return part


async def set_status(
    s: AsyncSession, actor: Actor, part_id: int, status: PartStatus, now: datetime
) -> None:
    """Смена статуса по таблице переходов (`finished` — только через `finish`).
    В `participating`: `participating_since=now`, создаются ActionState (см. модуль);
    если у команды привязан чат — outbox в чат: dedup_key `part:{part.id}`,
    payload = `participating_announce(team.name, hack.title, <display_name состава
    по алфавиту>, <названия выбранных кейсов по (sort, id)>, <action_url первого
    (по этапу и sort) personal-ивента с action_url, иначе hack.registration_url or None>)`.
    Порядок входа в `participating`: статус → flush → `ensure_registration_tasks` →
    `sync_states` → анонс (у дела регистрации сразу есть галочки, анонс видит его ссылку)."""
    part, team = await _managed_part(s, actor, part_id, lock=True)
    if status == PartStatus.finished or status not in _TRANSITIONS.get(part.status, ()):
        raise Invalid(f"Переход {part.status} → {status} невозможен")
    part.status = status
    if status == PartStatus.participating:
        part.participating_since = now
    await s.flush()
    if status == PartStatus.participating:
        await ensure_registration_tasks(s, part, now)
    await _sync_states(s, part, now)
    if status == PartStatus.participating and team.chat_id is not None:
        await _announce(s, part, team, now)


async def set_roster(
    s: AsyncSession,
    actor: Actor,
    part_id: int,
    user_ids: list[int],
    *,
    now: datetime | None = None,
) -> None:
    """Состав = ровно эти люди; все должны быть членами команды (иначе Invalid).
    В `participating` синхронизирует ActionState (убранным — удалить незакрытые); дела
    новичка ('ask' / 'add') об убранных отменяются до синхронизации."""
    now = now or clock.now()
    part, team = await _managed_part(s, actor, part_id, lock=True)
    ids = set(user_ids)
    members = set(await s.scalars(select(TeamMember.user_id).where(TeamMember.team_id == team.id)))
    if not ids <= members:
        raise Invalid("В составе могут быть только члены команды")
    current = set(
        await s.scalars(select(RosterEntry.user_id).where(RosterEntry.participation_id == part.id))
    )
    removed = current - ids
    if removed:
        await submissions.release_assignees(s, [part.id], removed)
        await s.execute(
            delete(RosterEntry).where(
                RosterEntry.participation_id == part.id, RosterEntry.user_id.in_(removed)
            )
        )
        await s.execute(
            update(TeamEvent)
            .where(TeamEvent.participation_id == part.id, TeamEvent.assignee_id.in_(removed))
            .values(assignee_id=None)
        )
        await cancel_join_tasks(s, [part.id], sorted(removed), now)
    s.add_all(RosterEntry(participation_id=part.id, user_id=u) for u in ids - current)
    await s.flush()
    await _sync_states(s, part, now)


async def set_cases(s: AsyncSession, actor: Actor, part_id: int, case_ids: list[int]) -> None:
    """Выбранные кейсы = ровно эти; кейсы должны быть этого хака (иначе Invalid)."""
    part, _ = await _managed_part(s, actor, part_id, lock=True)
    ids = set(case_ids)
    if ids:
        found = set(
            await s.scalars(
                select(Case.id)
                .where(Case.hackathon_id == part.hackathon_id, Case.id.in_(ids))
                .order_by(Case.id)
                .with_for_update(read=True, key_share=True)
            )
        )
        if found != ids:
            raise Invalid("Кейс не относится к этому хакатону")
    belongs = ParticipationCase.participation_id == part.id
    current = set(await s.scalars(select(ParticipationCase.case_id).where(belongs)))
    if removed := current - ids:
        await submissions.deselect(s, part.id, removed)
        await s.execute(
            delete(ParticipationCase).where(belongs, ParticipationCase.case_id.in_(removed))
        )
    s.add_all(ParticipationCase(participation_id=part.id, case_id=c) for c in ids - current)
    await s.flush()


async def add_team_event(
    s: AsyncSession,
    actor: Actor,
    part_id: int,
    stage_id: int,
    title: str,
    kind: EventKind,
    opens_at: datetime | None = None,
    due_at: datetime | None = None,
    action_url: str | None = None,
    assignee_id: int | None = None,
    *,
    now: datetime | None = None,
) -> TeamEvent:
    """Свой ивент команды (`base_event_id=None`). Этап — этого хака (иначе Invalid)."""
    part, _ = await _managed_part(s, actor, part_id)
    if not title or not title.strip():
        raise Invalid("Название ивента не может быть пустым")
    check_window(opens_at, due_at)
    stage = await s.get(Stage, stage_id)
    if stage is None or stage.hackathon_id != part.hackathon_id:
        raise Invalid("Этап не относится к этому хакатону")
    await _check_assignee(s, part, assignee_id)
    te = TeamEvent(
        participation_id=part.id,
        base_event_id=None,
        stage_id=stage_id,
        title=title,
        kind=kind,
        opens_at=opens_at,
        due_at=due_at,
        action_url=action_url,
        assignee_id=assignee_id,
        overridden=False,
        sort=await _next_sort(s, part.id, stage_id),
    )
    s.add(te)
    await s.flush()
    await _sync_states(s, part, now or clock.now())
    return te


async def update_team_event(
    s: AsyncSession,
    actor: Actor,
    team_event_id: int,
    *,
    title: str = UNSET,
    opens_at: datetime | None = UNSET,
    due_at: datetime | None = UNSET,
    action_url: str | None = UNSET,
    assignee_id: int | None = UNSET,
    now: datetime | None = None,
) -> TeamEvent:
    """Меняет только переданные поля (UNSET — не трогать, None — очистить).
    Если у унаследованного ивента (`base_event_id` не None) реально изменились
    `opens_at`/`due_at` — `overridden=True`. Смена ответственного синхронизирует
    ActionState (в `participating`)."""
    te, part, _ = await _managed_event(s, actor, team_event_id)
    if title is not UNSET and (title is None or not title.strip()):
        raise Invalid("Название ивента не может быть пустым")
    check_window(
        te.opens_at if opens_at is UNSET else opens_at, te.due_at if due_at is UNSET else due_at
    )
    if assignee_id is not UNSET:
        await _check_assignee(s, part, assignee_id)
        te.assignee_id = assignee_id
    if title is not UNSET:
        te.title = title
    if action_url is not UNSET:
        te.action_url = action_url
    dates_changed = False
    if opens_at is not UNSET and opens_at != te.opens_at:
        te.opens_at = opens_at
        dates_changed = True
    if due_at is not UNSET and due_at != te.due_at:
        te.due_at = due_at
        dates_changed = True
    if dates_changed and te.base_event_id is not None:
        te.overridden = True
    await s.flush()
    await _sync_states(s, part, now or clock.now())
    return te


async def delete_team_event(s: AsyncSession, actor: Actor, team_event_id: int) -> None:
    """Удаляет ивент команды (с его ActionState). Нет ивента → NotFound;
    нет прав управлять участием → Forbidden."""
    te, _, _ = await _managed_event(s, actor, team_event_id)
    await s.execute(delete(ActionState).where(ActionState.team_event_id == te.id))
    await s.delete(te)
    await s.flush()


async def resolve_override(
    s: AsyncSession, actor: Actor, team_event_id: int, take_pool: bool
) -> None:
    """Ответ капитана на `override_question`. take_pool → даты из базового ивента,
    `overridden=False`; иначе ничего не меняется."""
    te, _, _ = await _managed_event(s, actor, team_event_id)
    if not take_pool:
        return
    base = await s.get(BaseEvent, te.base_event_id) if te.base_event_id is not None else None
    if base is None:
        raise Invalid("У ивента нет базового")
    te.opens_at = base.opens_at
    te.due_at = base.due_at
    te.overridden = False
    await s.flush()


async def finish(
    s: AsyncSession,
    actor: Actor,
    part_id: int,
    *,
    place: int | None,
    stage_id: int | None,
    now: datetime,
) -> None:
    """Только из `participating` (иначе Invalid). Ровно одно из place/stage_id
    (иначе Invalid); place ≥ 1; stage_id — этап этого хака.
    status `finished`, `finished_at=now`, `outcome_place`/`outcome_stage_id`.
    stage_id → TeamEvent этапов с `sort` больше, чем у этого этапа, и
    `is_post_results=False` получают `cancelled_at=now`.
    place in (1, 2, 3) и привязан чат → outbox в чат: dedup_key `prize:{part.id}`,
    payload = `prize_post(team.name, hack.title, place)`."""
    part, team = await _managed_part(s, actor, part_id, lock=True)
    if part.status != PartStatus.participating:
        raise Invalid("Завершить можно только участие в статусе «участвуем»")
    if (place is None) == (stage_id is None):
        raise Invalid("Нужно указать ровно одно: место или этап")
    stage = None
    if place is not None:
        if place < 1:
            raise Invalid("Место должно быть не меньше 1")
    else:
        stage = await s.get(Stage, stage_id)
        if stage is None or stage.hackathon_id != part.hackathon_id:
            raise Invalid("Этап не относится к этому хакатону")
    part.status = PartStatus.finished
    part.finished_at = now
    part.outcome_place = place
    part.outcome_stage_id = stage_id
    if stage is not None:
        later = select(Stage.id).where(
            Stage.hackathon_id == part.hackathon_id,
            Stage.sort > stage.sort,
            Stage.is_post_results.is_(False),
        )
        await s.execute(
            update(TeamEvent)
            .where(
                TeamEvent.participation_id == part.id,
                TeamEvent.stage_id.in_(later),
                TeamEvent.cancelled_at.is_(None),
            )
            .values(cancelled_at=now)
        )
    await s.flush()
    await _sync_states(s, part, now)  # снимает незакрытые галочки отменённых/не «после итогов»
    if place in (1, 2, 3) and team.chat_id is not None:
        hack = await s.get(Hackathon, part.hackathon_id)
        await enqueue(
            s,
            dedup_key=f"prize:{part.id}",
            chat_id=team.chat_id,
            method="message",
            payload=msg_to_payload(prize_post(team.name, hack.title, place)),
            send_after=now,
        )


async def get_view(s: AsyncSession, actor: Actor, part_id: int) -> ParticipationView:
    """Страница участия. Только члены команды и суперадмин (иначе Forbidden).
    Состав полей и порядок — в `ParticipationView`."""
    part = await _part(s, part_id)
    team = await _team(s, part.team_id)
    can_manage = _is_manager(actor, team)
    if not can_manage:
        is_member = await s.scalar(
            select(TeamMember.user_id).where(
                TeamMember.team_id == team.id, TeamMember.user_id == actor.user_id
            )
        )
        if is_member is None:
            raise Forbidden("Нет доступа к участию")
    hack = await s.get(Hackathon, part.hackathon_id)
    links = await s.scalars(
        select(HackLink)
        .where(HackLink.hackathon_id == hack.id)
        .order_by(HackLink.sort, HackLink.id)
    )
    dl = (await registration.deadlines(s, [hack]))[hack.id]
    hack_summary = HackSummary(
        id=hack.id,
        status=hack.status,
        title=hack.title,
        organizer=hack.organizer,
        description=hack.description,
        format=hack.format,
        location=hack.location,
        website=hack.website,
        registration_url=hack.registration_url,
        starts_on=hack.starts_on,
        ends_on=hack.ends_on,
        prize=hack.prize,
        team_size=hack.team_size,
        tags=list(hack.tags or []),
        banner_url=hack.banner_url,
        links=[LinkDraft(label=lk.label, url=lk.url) for lk in links],
        **registration.summary_fields(dl),
    )

    user_ids: set[int] = set()
    roster_users = list(
        (
            await s.execute(
                select(User)
                .join(RosterEntry, RosterEntry.user_id == User.id)
                .where(RosterEntry.participation_id == part.id)
            )
        ).scalars()
    )
    user_ids.update(u.id for u in roster_users)
    late_joiner = False
    if (
        part.status == PartStatus.participating
        and actor.user_id in user_ids
        and actor.user_id != team.captain_id  # капитан не поздний новичок (см. `_joined`)
    ):
        member = await s.get(TeamMember, (team.id, actor.user_id))
        late_joiner = _is_late(member.joined_at if member else None, dl.at if dl else None)

    events = list(
        await s.scalars(
            select(TeamEvent)
            .where(TeamEvent.participation_id == part.id)
            .order_by(TeamEvent.sort, TeamEvent.id)
        )
    )
    states = list(
        (
            await s.execute(
                select(ActionState)
                .where(ActionState.team_event_id.in_([e.id for e in events]))
                .order_by(ActionState.id)
            )
        ).scalars()
    )
    notes = list(
        await s.scalars(
            select(Note)
            .where(Note.participation_id == part.id)
            .order_by(Note.created_at.desc(), Note.id.desc())
        )
    )
    polls = list(
        await s.scalars(select(Poll).where(Poll.participation_id == part.id).order_by(Poll.id))
    )
    votes = list(
        await s.scalars(select(PollVote).where(PollVote.poll_id.in_([p.id for p in polls])))
    )
    user_ids.update(e.assignee_id for e in events if e.assignee_id is not None)
    user_ids.update(st.user_id for st in states)
    user_ids.update(n.author_id for n in notes)
    user_ids.update(v.user_id for v in votes)
    users = {u.id: u for u in await s.scalars(select(User).where(User.id.in_(user_ids)))}

    def ref(uid: int) -> UserRef:
        u = users[uid]
        return UserRef(id=u.id, display_name=u.display_name, username=u.username)

    def by_name(uids) -> list[int]:
        return sorted(uids, key=lambda i: (users[i].display_name, i))

    selected = set(
        await s.scalars(
            select(ParticipationCase.case_id).where(ParticipationCase.participation_id == part.id)
        )
    )
    cases = await s.scalars(
        select(Case).where(Case.hackathon_id == hack.id).order_by(Case.sort, Case.id)
    )
    stages = await s.scalars(
        select(Stage).where(Stage.hackathon_id == hack.id).order_by(Stage.sort, Stage.id)
    )

    states_by_event: dict[int, list[ActionState]] = {}
    for st in states:
        states_by_event.setdefault(st.team_event_id, []).append(st)

    def event_view(e: TeamEvent) -> TeamEventView:
        sts = sorted(
            states_by_event.get(e.id, []),
            key=lambda st: (users[st.user_id].display_name, st.id),
        )
        return TeamEventView(
            id=e.id,
            base_event_id=e.base_event_id,
            stage_id=e.stage_id,
            title=e.title,
            kind=e.kind,
            opens_at=e.opens_at,
            due_at=e.due_at,
            action_url=e.action_url,
            assignee=ref(e.assignee_id) if e.assignee_id is not None else None,
            overridden=e.overridden,
            cancelled_at=e.cancelled_at,
            sort=e.sort,
            statuses=[
                EventStatusItem(
                    state_id=st.id,
                    user=ref(st.user_id),
                    done_at=st.done_at,
                    has_started_bot=users[st.user_id].tg_id is not None,
                )
                for st in sts
            ],
        )

    events_by_stage: dict[int, list[TeamEventView]] = {}
    for e in events:
        events_by_stage.setdefault(e.stage_id, []).append(event_view(e))

    votes_by_poll: dict[int, list[PollVote]] = {}
    for v in votes:
        votes_by_poll.setdefault(v.poll_id, []).append(v)

    poll_views = []
    for p in polls:
        pvotes = votes_by_poll.get(p.id, [])
        poll_views.append(
            PollView(
                id=p.id,
                kind=PollKind(p.kind),
                options=[
                    PollOptionView(
                        index=i,
                        label=o["label"],
                        case_id=o.get("case_id"),
                        voters=[
                            ref(u) for u in by_name(v.user_id for v in pvotes if i in v.option_ids)
                        ],
                    )
                    for i, o in enumerate(p.options)
                ],
            )
        )

    return ParticipationView(
        id=part.id,
        status=part.status,
        participating_since=part.participating_since,
        finished_at=part.finished_at,
        outcome_place=part.outcome_place,
        outcome_stage_id=part.outcome_stage_id,
        team=TeamRef(
            id=team.id,
            name=team.name,
            captain_id=team.captain_id,
            has_chat=team.chat_id is not None,
        ),
        hackathon=hack_summary,
        can_manage=can_manage,
        next_statuses=list(_TRANSITIONS.get(part.status, ())) if can_manage else [],
        late_joiner=late_joiner,
        roster=[
            RosterItem(user=ref(i), has_started_bot=users[i].tg_id is not None)
            for i in by_name(u.id for u in roster_users)
        ],
        cases=[
            CaseItem(
                id=c.id,
                title=c.title,
                description=c.description,
                track=c.track,
                prize=c.prize,
                selected=c.id in selected,
            )
            for c in cases
        ],
        stages=[
            StageView(
                id=st.id,
                title=st.title,
                starts_on=st.starts_on,
                ends_on=st.ends_on,
                sort=st.sort,
                is_post_results=st.is_post_results,
                events=events_by_stage.get(st.id, []),
            )
            for st in stages
        ],
        notes=[
            NoteView(
                id=n.id,
                kind=n.kind,
                url=n.url,
                title=n.title,
                text=n.text,
                important=n.important,
                author=ref(n.author_id),
                created_at=n.created_at,
                updated_at=n.updated_at,
            )
            for n in notes
        ],
        polls=poll_views,
    )


async def list_open_for_user(s: AsyncSession, actor: Actor) -> list[ParticipationChoice]:
    """Участия, к которым человек может прикрепить ссылку/заметку (бот, пересланное
    сообщение): он есть в составе (RosterEntry) участия, статус участия — один из
    `considering`, `proposed`, `participating` (`declined` и `finished` не входят).
    Только собственные составы — суперадмин получает свои, а не все. Порядок:
    `hackathon.starts_on` по возрастанию (null в конце), затем `participation.id`.
    Элемент: `ParticipationChoice(participation_id, team_name, hack_title)`."""
    stmt = (
        select(Participation.id, Team.name, Hackathon.title)
        .join(RosterEntry, RosterEntry.participation_id == Participation.id)
        .join(Team, Team.id == Participation.team_id)
        .join(Hackathon, Hackathon.id == Participation.hackathon_id)
        .where(
            RosterEntry.user_id == actor.user_id,
            Participation.status.in_(
                [PartStatus.considering, PartStatus.proposed, PartStatus.participating]
            ),
        )
        .order_by(Hackathon.starts_on.asc().nulls_last(), Participation.id)
    )
    return [
        ParticipationChoice(participation_id=pid, team_name=tn, hack_title=ht)
        for pid, tn, ht in (await s.execute(stmt)).all()
    ]
