"""Команды, приглашения, капитан, чат (§5, §8).

«Управлять командой» может её капитан или суперадмин.
Удаление/выход человека: он убирается из составов (RosterEntry) незавершённых
участий команды (status != finished), его незакрытые (`done_at IS NULL`) ActionState
по ивентам этих участий удаляются, его командные действия переходят ответственному по
умолчанию (R38), а дела новичка о нём ('ask' / 'add') отменяются. Закрытые галочки и
составы завершённых участий остаются (история и медали).
Принятый в команду попадает в составы её активных участий (`participation.enroll_newcomer`).
"""

from datetime import datetime

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.db.models import (
    ActionState,
    Hackathon,
    Participation,
    RosterEntry,
    Team,
    TeamEvent,
    TeamInvitation,
    TeamMember,
    User,
)
from hackit.domain import participation, submissions
from hackit.domain.errors import Conflict, Forbidden, Invalid, NotFound
from hackit.domain.types import (
    Actor,
    InvitationOut,
    InviteStatus,
    MyInvitation,
    ParticipationBrief,
    PartStatus,
    TeamDetail,
    UserOut,
    UserRef,
)
from hackit.notify import messages, outbox


async def _team(s: AsyncSession, team_id: int, *, lock: bool = False) -> Team:
    team = await s.get(Team, team_id, with_for_update=lock, populate_existing=lock)
    if team is None:
        raise NotFound("Команда не найдена")
    return team


BIND_PREFIX = "bind-"  # аргумент /start в группе: «bind-<team_id>» (бот, handlers/bindchat)


def bind_link(bot_username: str, team_id: int) -> str:
    """Ссылка «добавить бота в группу»: Telegram предложит выбрать чат, добавит бота и
    пришлёт там `/start bind-<team_id>`."""
    return f"https://t.me/{bot_username}?startgroup={BIND_PREFIX}{team_id}"


def deeds_url(public_base_url: str) -> str:
    """Адрес «Дел» в мини-аппе — кнопка «Открыть Дела» в приветствии новичка."""
    return public_base_url.rstrip("/") + "/my"


def _can_manage(actor: Actor, team: Team) -> bool:
    return actor.is_superadmin or actor.user_id == team.captain_id


async def _is_member(s: AsyncSession, team_id: int, user_id: int) -> bool:
    return await s.get(TeamMember, (team_id, user_id)) is not None


def _user_out(u: User) -> UserOut:
    return UserOut(
        id=u.id,
        display_name=u.display_name,
        username=u.username,
        has_started_bot=u.tg_id is not None,
    )


async def _drop_member(s: AsyncSession, team: Team, user_id: int) -> None:
    """Убирает человека из команды и из незавершённых участий (см. докстринг модуля)."""
    await submissions.release_assignees(
        s, select(Participation.id).where(Participation.team_id == team.id), [user_id]
    )
    open_parts = select(Participation.id).where(
        Participation.team_id == team.id, Participation.status != PartStatus.finished
    )
    open_events = select(TeamEvent.id).where(TeamEvent.participation_id.in_(open_parts))
    now = clock.now()
    await s.execute(
        delete(RosterEntry).where(
            RosterEntry.participation_id.in_(open_parts), RosterEntry.user_id == user_id
        )
    )
    # дела «попроси капитана» / «добавь его» больше не нужны — до sync_states (снимет галочки)
    await participation.cancel_join_tasks(s, open_parts, [user_id], now)
    await s.execute(
        delete(ActionState).where(
            ActionState.team_event_id.in_(open_events),
            ActionState.user_id == user_id,
            ActionState.done_at.is_(None),
        )
    )
    await s.execute(
        update(TeamEvent)
        .where(TeamEvent.participation_id.in_(open_parts), TeamEvent.assignee_id == user_id)
        .values(assignee_id=None)
    )
    await s.execute(
        delete(TeamMember).where(TeamMember.team_id == team.id, TeamMember.user_id == user_id)
    )
    await s.flush()
    # R38: осиротевшие командные действия получают ответственного по умолчанию
    for part in await s.scalars(select(Participation).where(Participation.id.in_(open_parts))):
        await participation.sync_states(s, part, now)


TEAM_COLORS = 8  # размер палитры команд (токены --color-team-N во фронте)


async def _least_used_color(s: AsyncSession) -> int:
    """Индекс палитры, которым покрашено меньше всего команд; при равенстве — меньший."""
    rows = await s.execute(select(Team.color, func.count()).group_by(Team.color))
    used: dict[int, int] = {c: n for c, n in rows.all()}
    return min(range(TEAM_COLORS), key=lambda c: (used.get(c, 0), c))


async def _name_taken(s: AsyncSession, name: str, exclude_id: int | None = None) -> bool:
    """Имя уже у другой команды (`exclude_id` — сама переименовываемая)."""
    stmt = select(Team.id).where(Team.name == name)
    if exclude_id is not None:
        stmt = stmt.where(Team.id != exclude_id)
    return await s.scalar(stmt) is not None


async def create_team(s: AsyncSession, actor: Actor, name: str) -> Team:
    """Любой из вайтлиста. Создатель — капитан и член. Имя занято → Conflict.
    Цвет — наименее используемый индекс палитры (`_least_used_color`)."""
    name = name.strip()
    if not name:
        raise Invalid("Название команды не может быть пустым")
    if await _name_taken(s, name):
        raise Conflict("Команда с таким названием уже есть")
    team = Team(name=name, captain_id=actor.user_id, color=await _least_used_color(s))
    s.add(team)
    await s.flush()
    s.add(TeamMember(team_id=team.id, user_id=actor.user_id))
    await s.flush()
    return team


async def rename(s: AsyncSession, actor: Actor, team_id: int, name: str) -> Team:
    """Капитан или суперадмин (иначе Forbidden). Имя `strip`; пусто → Invalid; занято
    другой командой → Conflict; то же имя — без ошибки. Параллельное переименование в одно
    имя упирается в уникальность `Team.name` под savepoint → тоже Conflict, не 500."""
    team = await _team(s, team_id)
    if not _can_manage(actor, team):
        raise Forbidden("Переименовать команду может только капитан")
    name = name.strip()
    if not name:
        raise Invalid("Название команды не может быть пустым")
    if name == team.name:
        return team
    if await _name_taken(s, name, exclude_id=team.id):
        raise Conflict("Команда с таким названием уже есть")
    try:
        async with s.begin_nested():  # savepoint: сессия остаётся рабочей
            team.name = name
            await s.flush()
    except IntegrityError as e:
        raise Conflict("Команда с таким названием уже есть") from e
    return team


async def invite(s: AsyncSession, actor: Actor, team_id: int, user_id: int) -> TeamInvitation:
    """Капитан или суперадмин (иначе Forbidden). Уже член/есть pending-приглашение → Conflict.
    Если у приглашённого есть tg_id — outbox: dedup_key `inv:{invitation.id}`,
    chat_id = его tg_id, method `message`,
    payload = `team_invite(invitation.id, team.name, <display_name капитана команды>)`."""
    team = await _team(s, team_id)
    if not _can_manage(actor, team):
        raise Forbidden("Приглашать может только капитан")
    user = await s.get(User, user_id)
    if user is None:
        raise NotFound("Пользователь не найден")
    if await _is_member(s, team_id, user_id):
        raise Conflict("Уже в команде")
    pending = await s.scalar(
        select(TeamInvitation.id).where(
            TeamInvitation.team_id == team_id,
            TeamInvitation.user_id == user_id,
            TeamInvitation.status == InviteStatus.pending,
        )
    )
    if pending is not None:
        raise Conflict("Приглашение уже отправлено")
    invitation = TeamInvitation(team_id=team_id, user_id=user_id, invited_by=actor.user_id)
    s.add(invitation)
    await s.flush()
    await _send_invite(s, invitation, team, user, clock.now())
    return invitation


async def _send_invite(
    s: AsyncSession, invitation: TeamInvitation, team: Team, user: User, now: datetime
) -> None:
    """DM с кнопками «Принять/Отклонить» (если у приглашённого есть tg_id).
    dedup_key `inv:{invitation.id}` — повтор не дублирует."""
    if user.tg_id is None:
        return
    captain = await s.get(User, team.captain_id)
    msg = messages.team_invite(invitation.id, team.name, captain.display_name)
    await outbox.enqueue(
        s,
        dedup_key=f"inv:{invitation.id}",
        chat_id=user.tg_id,
        method="message",
        payload=messages.msg_to_payload(msg),
        send_after=now,
    )


async def deliver_pending_invitations(s: AsyncSession, user: User, now: datetime) -> None:
    """R42: человек впервые нажал /start — шлём все его ждущие приглашения
    (тот же dedup_key `inv:{id}`, поэтому без дублей)."""
    rows = await s.execute(
        select(TeamInvitation, Team)
        .join(Team, Team.id == TeamInvitation.team_id)
        .where(TeamInvitation.user_id == user.id, TeamInvitation.status == InviteStatus.pending)
        .order_by(TeamInvitation.id)
    )
    for invitation, team in rows.all():
        await _send_invite(s, invitation, team, user, now)


async def my_invitations(s: AsyncSession, actor: Actor) -> list[MyInvitation]:
    """Ждущие ответа приглашения смотрящего, по id: команда и её капитан."""
    rows = await s.execute(
        select(TeamInvitation, Team, User)
        .join(Team, Team.id == TeamInvitation.team_id)
        .join(User, User.id == Team.captain_id)
        .where(
            TeamInvitation.user_id == actor.user_id,
            TeamInvitation.status == InviteStatus.pending,
        )
        .order_by(TeamInvitation.id)
    )
    return [
        MyInvitation(
            id=inv.id,
            team_id=team.id,
            team_name=team.name,
            captain=UserRef(id=cap.id, display_name=cap.display_name, username=cap.username),
            created_at=inv.created_at,
        )
        for inv, team, cap in rows.all()
    ]


async def cancel_invitation(s: AsyncSession, actor: Actor, invitation_id: int) -> None:
    """R42: капитан команды или суперадмин отзывает ждущее приглашение (строка удаляется,
    повторное приглашение снова возможно; неотправленный DM пропускается проверкой
    перед отправкой). Нет приглашения → NotFound; уже отвечено → Conflict."""
    invitation = await s.get(TeamInvitation, invitation_id)
    if invitation is None:
        raise NotFound("Приглашение не найдено")
    team = await _team(s, invitation.team_id)
    if not _can_manage(actor, team):
        raise Forbidden("Отменить приглашение может только капитан")
    if invitation.status != InviteStatus.pending:
        raise Conflict("На приглашение уже ответили")
    await s.delete(invitation)
    await s.flush()


async def answer_invitation(
    s: AsyncSession,
    actor: Actor,
    invitation_id: int,
    accept: bool,
    *,
    now: datetime,
    miniapp_url: str | None = None,
) -> None:
    """Только приглашённый (иначе Forbidden); приглашение не pending → Conflict.
    accept → status accepted + TeamMember (`joined_at=now`) и, если членство появилось в этом
    вызове, `participation.enroll_newcomer` (составы, дела, приветствие с кнопкой на
    `miniapp_url`); иначе status declined. Приглашение и строка команды — под FOR UPDATE:
    двойное нажатие видит `accepted` (Conflict, без дублей), «Берём» ждёт вступления."""
    invitation = await s.get(
        TeamInvitation, invitation_id, with_for_update=True, populate_existing=True
    )
    if invitation is None:
        raise NotFound("Приглашение не найдено")
    if invitation.user_id != actor.user_id:
        raise Forbidden("Это приглашение адресовано не вам")
    if invitation.status != InviteStatus.pending:
        raise Conflict("На приглашение уже ответили")
    if not accept:
        invitation.status = InviteStatus.declined
        await s.flush()
        return
    team = await s.get(Team, invitation.team_id, with_for_update=True, populate_existing=True)
    if team is None:
        raise NotFound("Команда не найдена")
    invitation.status = InviteStatus.accepted
    joined = not await _is_member(s, team.id, actor.user_id)
    if joined:
        s.add(TeamMember(team_id=team.id, user_id=actor.user_id, joined_at=now))
    await s.flush()
    if joined:
        await participation.enroll_newcomer(
            s, team.id, actor.user_id, now, invitation_id=invitation.id, miniapp_url=miniapp_url
        )


async def leave(s: AsyncSession, actor: Actor, team_id: int) -> None:
    """Выйти самому. Капитану — Conflict, пока не передал капитанство. Не член → NotFound."""
    team = await _team(s, team_id, lock=True)
    if not await _is_member(s, team_id, actor.user_id):
        raise NotFound("Вы не состоите в команде")
    if team.captain_id == actor.user_id:
        raise Conflict("Капитан не может выйти: сначала передайте капитанство")
    await _drop_member(s, team, actor.user_id)


async def remove_member(s: AsyncSession, actor: Actor, team_id: int, user_id: int) -> None:
    """Капитан или суперадмин. Удалить капитана нельзя → Conflict.
    Если `user_id == actor.user_id` — то же, что leave."""
    if user_id == actor.user_id:
        return await leave(s, actor, team_id)
    team = await _team(s, team_id, lock=True)
    if not _can_manage(actor, team):
        raise Forbidden("Удалять участников может только капитан")
    if not await _is_member(s, team_id, user_id):
        raise NotFound("Человек не состоит в команде")
    if user_id == team.captain_id:
        raise Conflict("Капитана удалить нельзя")
    await _drop_member(s, team, user_id)


async def transfer_captain(s: AsyncSession, actor: Actor, team_id: int, user_id: int) -> None:
    """Капитан или суперадмин. Новый капитан должен быть членом команды → Invalid."""
    team = await _team(s, team_id, lock=True)
    if not _can_manage(actor, team):
        raise Forbidden("Передать капитанство может только капитан")
    if not await _is_member(s, team_id, user_id):
        raise Invalid("Новый капитан должен быть членом команды")
    team.captain_id = user_id
    await s.flush()


async def bind_chat(s: AsyncSession, actor: Actor, team_id: int, chat_id: int) -> None:
    """Капитан или суперадмин. `team.chat_id = chat_id`."""
    team = await _team(s, team_id)
    if not _can_manage(actor, team):
        raise Forbidden("Привязать чат может только капитан")
    team.chat_id = chat_id
    await s.flush()


async def migrate_chat(s: AsyncSession, old_chat_id: int, new_chat_id: int) -> int:
    """Группа стала супергруппой (у чата новый id): привязанные команды переезжают.
    Системное событие Telegram, без актора. Возвращает число команд."""
    result = await s.execute(
        update(Team).where(Team.chat_id == old_chat_id).values(chat_id=new_chat_id)
    )
    await s.flush()
    return result.rowcount or 0


async def teams_of(s: AsyncSession, user_id: int) -> list[Team]:
    """Команды, где человек — член, по имени."""
    stmt = (
        select(Team)
        .join(TeamMember, TeamMember.team_id == Team.id)
        .where(TeamMember.user_id == user_id)
        .order_by(Team.name, Team.id)
    )
    return list((await s.scalars(stmt)).all())


async def visible_teams(s: AsyncSession, actor: Actor) -> list[Team]:
    """R41: суперадмину — все команды, остальным — свои; по имени."""
    if not actor.is_superadmin:
        return await teams_of(s, actor.user_id)
    return list((await s.scalars(select(Team).order_by(Team.name, Team.id))).all())


async def captain_teams(s: AsyncSession, user_id: int) -> list[Team]:
    """Команды, где человек — капитан, по имени."""
    stmt = select(Team).where(Team.captain_id == user_id).order_by(Team.name, Team.id)
    return list((await s.scalars(stmt)).all())


_ACTIVE = (PartStatus.considering, PartStatus.proposed, PartStatus.participating)


async def counts(s: AsyncSession, team_ids: list[int]) -> dict[int, tuple[int, int]]:
    """(участников, активных участий considering/proposed/participating) у каждой из
    команд `team_ids` — по одному запросу на каждое число; команде без строк — 0."""
    if not team_ids:
        return {}
    by_team = TeamMember.team_id.in_(team_ids)
    rows = await s.execute(
        select(TeamMember.team_id, func.count()).where(by_team).group_by(TeamMember.team_id)
    )
    members: dict[int, int] = {tid: n for tid, n in rows}
    rows = await s.execute(
        select(Participation.team_id, func.count())
        .where(Participation.team_id.in_(team_ids), Participation.status.in_(_ACTIVE))
        .group_by(Participation.team_id)
    )
    active: dict[int, int] = {tid: n for tid, n in rows}
    return {tid: (members.get(tid, 0), active.get(tid, 0)) for tid in team_ids}


async def get_detail(
    s: AsyncSession, actor: Actor, team_id: int, bot_username: str | None = None
) -> TeamDetail:
    """Страница команды. Команды нет → NotFound; не член и не суперадмин → Forbidden.
    `invitations` (pending) видят только капитан и суперадмин, остальным — `[]`.
    `bind_url` — тоже только им и только при известном `bot_username`."""
    team = await _team(s, team_id)
    if not actor.is_superadmin and not await _is_member(s, team_id, actor.user_id):
        raise Forbidden("Команда видна только её членам")
    members = await s.scalars(
        select(User)
        .join(TeamMember, TeamMember.user_id == User.id)
        .where(TeamMember.team_id == team_id)
        .order_by(User.display_name, User.id)
    )
    parts = await s.execute(
        select(Participation, Hackathon.title)
        .join(Hackathon, Hackathon.id == Participation.hackathon_id)
        .where(Participation.team_id == team_id)
        .order_by(Participation.id)
    )
    invitations: list[InvitationOut] = []
    bind_url: str | None = None
    if _can_manage(actor, team):
        bind_url = bind_link(bot_username, team.id) if bot_username else None
        rows = await s.execute(
            select(TeamInvitation, User)
            .join(User, User.id == TeamInvitation.user_id)
            .where(TeamInvitation.team_id == team_id, TeamInvitation.status == InviteStatus.pending)
            .order_by(TeamInvitation.id)
        )
        invitations = [
            InvitationOut(id=inv.id, user=_user_out(u), status=inv.status) for inv, u in rows
        ]
    return TeamDetail(
        id=team.id,
        name=team.name,
        captain_id=team.captain_id,
        has_chat=team.chat_id is not None,
        members=[_user_out(u) for u in members],
        participations=[
            ParticipationBrief(
                id=p.id, hackathon_id=p.hackathon_id, hack_title=title, status=p.status
            )
            for p, title in parts
        ],
        invitations=invitations,
        bind_url=bind_url,
    )
