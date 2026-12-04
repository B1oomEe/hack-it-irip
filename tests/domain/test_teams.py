"""Контракт hackit.domain.teams (Task 9)."""

import pytest
from sqlalchemy import event, func, select

from hackit.db.models import (
    ActionState,
    RosterEntry,
    Team,
    TeamEvent,
    TeamInvitation,
    TeamMember,
)
from hackit.domain import participation, teams
from hackit.domain.errors import Conflict, Forbidden, Invalid, NotFound
from hackit.domain.types import EventKind, InviteStatus, PartStatus
from hackit.notify.messages import team_invite, team_join_captain, team_join_welcome
from tests.factories import (
    actor,
    copy_base_events,
    join_team,
    make_participation,
    make_pool_hack,
    make_state,
    make_team,
    make_team_event,
    make_user,
)
from tests.helpers import msk, outbox_row, outbox_rows, row_msg

NOW = msk(2026, 11, 3, 12)
LATE = msk(2026, 11, 12, 12)  # после конца регистрации REG_DUE
REG_DUE = msk(2026, 11, 10, 23, 59)
APP = "https://app.example/my"
REG_STAGES = [
    {
        "title": "Отбор",
        "events": [{"title": "Регистрация", "kind": EventKind.personal, "due_at": REG_DUE}],
    }
]
ACTIVE = (PartStatus.considering, PartStatus.proposed, PartStatus.participating)


async def _member_ids(s, team_id):
    return set(await s.scalars(select(TeamMember.user_id).where(TeamMember.team_id == team_id)))


async def _roster_ids(s, part_id):
    stmt = select(RosterEntry.user_id).where(RosterEntry.participation_id == part_id)
    return set(await s.scalars(stmt))


async def test_creator_is_captain_and_member(session):
    u = await make_user(session)
    t = await teams.create_team(session, actor(u), "Ночные совы")
    assert isinstance(t, Team)
    assert t.name == "Ночные совы" and t.captain_id == u.id
    assert await _member_ids(session, t.id) == {u.id}
    assert [x.id for x in await teams.teams_of(session, u.id)] == [t.id]
    assert [x.id for x in await teams.captain_teams(session, u.id)] == [t.id]

    other = await make_user(session)
    with pytest.raises(Conflict):
        await teams.create_team(session, actor(other), "Ночные совы")


async def test_create_team_takes_least_used_color(session):
    u = await make_user(session)
    a = await teams.create_team(session, actor(u), "A")
    b = await teams.create_team(session, actor(u), "B")
    assert {a.color, b.color} <= set(range(teams.TEAM_COLORS))
    assert a.color != b.color


async def test_create_team_color_least_used_then_lowest_index(session):
    u = await make_user(session)
    for c in (0, 0, 1, 2, 3, 4, 5, 6, 7, 7):  # реже всех — 1..6, из них меньший — 1
        t = await make_team(session, u)
        t.color = c
    await session.flush()
    t = await teams.create_team(session, actor(u), "Новая")
    assert t.color == 1


async def test_invite_requires_captain(session):
    cap, member, outsider, target = [await make_user(session) for _ in range(4)]
    sa = await make_user(session)
    t = await make_team(session, cap, [member])
    with pytest.raises(Forbidden):
        await teams.invite(session, actor(member), t.id, target.id)
    with pytest.raises(Forbidden):
        await teams.invite(session, actor(outsider), t.id, target.id)
    assert await outbox_rows(session, "inv:") == []

    # суперадмин может управлять любой командой
    inv = await teams.invite(session, actor(sa, True), t.id, target.id)
    assert inv.status == InviteStatus.pending


async def test_invite_enqueues_message_with_accept_buttons(session):
    cap = await make_user(session, display_name="Рома")
    target = await make_user(session)
    t = await make_team(session, cap)
    inv = await teams.invite(session, actor(cap), t.id, target.id)
    assert isinstance(inv, TeamInvitation)
    assert (inv.team_id, inv.user_id, inv.invited_by) == (t.id, target.id, cap.id)

    row = await outbox_row(session, f"inv:{inv.id}")
    assert row is not None
    assert row.chat_id == target.tg_id and row.method == "message"
    msg = row_msg(row)
    assert msg == team_invite(inv.id, t.name, "Рома")
    callbacks = [b.callback_data for b in msg.buttons[0]]
    assert callbacks == [f"inv:acc:{inv.id}", f"inv:dec:{inv.id}"]


async def test_invite_without_tg_id_enqueues_nothing(session):
    cap = await make_user(session)
    pending = await make_user(session, tg_id=None)
    t = await make_team(session, cap)
    inv = await teams.invite(session, actor(cap), t.id, pending.id)
    assert await outbox_row(session, f"inv:{inv.id}") is None


async def test_accept_adds_member(session):
    cap, a, b = [await make_user(session) for _ in range(3)]
    t = await make_team(session, cap)
    inv_a = await teams.invite(session, actor(cap), t.id, a.id)
    inv_b = await teams.invite(session, actor(cap), t.id, b.id)

    with pytest.raises(Forbidden):  # отвечает только приглашённый
        await teams.answer_invitation(session, actor(b), inv_a.id, True, now=NOW)

    await teams.answer_invitation(session, actor(a), inv_a.id, True, now=NOW)
    await teams.answer_invitation(session, actor(b), inv_b.id, False, now=NOW)
    await session.refresh(inv_a)
    await session.refresh(inv_b)
    assert inv_a.status == InviteStatus.accepted
    assert inv_b.status == InviteStatus.declined
    assert await _member_ids(session, t.id) == {cap.id, a.id}

    with pytest.raises(Conflict):  # уже отвечено
        await teams.answer_invitation(session, actor(a), inv_a.id, True, now=NOW)


async def test_captain_cannot_leave_before_transfer(session):
    cap, m = await make_user(session), await make_user(session)
    t = await make_team(session, cap, [m])
    with pytest.raises(Conflict):
        await teams.leave(session, actor(cap), t.id)
    with pytest.raises(Forbidden):  # передать капитанство может только капитан
        await teams.transfer_captain(session, actor(m), t.id, m.id)

    await teams.transfer_captain(session, actor(cap), t.id, m.id)
    await session.refresh(t)
    assert t.captain_id == m.id
    await teams.leave(session, actor(cap), t.id)
    assert await _member_ids(session, t.id) == {m.id}
    assert await teams.teams_of(session, cap.id) == []
    assert [x.id for x in await teams.captain_teams(session, m.id)] == [t.id]


async def test_leave_removes_from_open_rosters_and_pending_states(session):
    cap, m = await make_user(session), await make_user(session)
    t = await make_team(session, cap, [m])
    stages = [{"title": "Отбор", "events": [{"title": "Регистрация", "kind": EventKind.personal}]}]
    open_hack = await make_pool_hack(session, stages=stages)
    done_hack = await make_pool_hack(session, stages=stages)
    p_open = await make_participation(
        session, t, open_hack, PartStatus.participating, roster=[cap, m]
    )
    p_done = await make_participation(session, t, done_hack, PartStatus.finished, roster=[cap, m])
    [te_open] = await copy_base_events(session, p_open, open_hack)
    [te_done] = await copy_base_events(session, p_done, done_hack)
    te_open2 = await make_team_event(session, p_open, stage_id=te_open.stage_id, title="Ещё одно")
    st_pending = await make_state(session, te_open, m)
    st_closed = await make_state(session, te_open2, m, done_at=msk(2026, 11, 1, 12))
    st_cap = await make_state(session, te_open, cap)
    st_done_part = await make_state(session, te_done, m)

    await teams.leave(session, actor(m), t.id)

    assert await _member_ids(session, t.id) == {cap.id}
    assert await _roster_ids(session, p_open.id) == {cap.id}
    assert await _roster_ids(session, p_done.id) == {cap.id, m.id}  # история сохраняется
    left = set(await session.scalars(select(ActionState.id)))
    assert st_pending.id not in left
    assert {st_closed.id, st_cap.id, st_done_part.id} <= left


async def test_remove_member_by_captain_only(session):
    cap, m, n = [await make_user(session) for _ in range(3)]
    t = await make_team(session, cap, [m, n])
    with pytest.raises(Forbidden):
        await teams.remove_member(session, actor(m), t.id, n.id)
    with pytest.raises(Conflict):
        await teams.remove_member(session, actor(cap), t.id, cap.id)
    await teams.remove_member(session, actor(cap), t.id, n.id)
    assert await _member_ids(session, t.id) == {cap.id, m.id}


async def test_bind_chat_by_captain(session):
    cap, m = await make_user(session), await make_user(session)
    t = await make_team(session, cap, [m])
    with pytest.raises(Forbidden):
        await teams.bind_chat(session, actor(m), t.id, -100500)
    await teams.bind_chat(session, actor(cap), t.id, -100500)
    await session.refresh(t)
    assert t.chat_id == -100500


async def test_get_detail_member_sees_no_invitations_captain_does(session):
    cap, member, invitee = [await make_user(session) for _ in range(3)]
    team = await make_team(session, cap, [member])
    session.add(TeamInvitation(team_id=team.id, user_id=invitee.id, invited_by=cap.id))
    await session.flush()

    as_member = await teams.get_detail(session, actor(member), team.id)
    assert {m.id for m in as_member.members} == {cap.id, member.id}
    assert as_member.invitations == []
    as_cap = await teams.get_detail(session, actor(cap), team.id)
    assert [i.user.id for i in as_cap.invitations] == [invitee.id]
    as_admin = await teams.get_detail(session, actor(await make_user(session), True), team.id)
    assert len(as_admin.invitations) == 1


async def test_detail_bind_url_for_captain_only(session):
    cap, member = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [member])
    url = f"https://t.me/hackit_bot?startgroup=bind-{team.id}"
    assert teams.bind_link("hackit_bot", team.id) == url

    as_cap = await teams.get_detail(session, actor(cap), team.id, bot_username="hackit_bot")
    assert as_cap.bind_url == url
    admin = actor(await make_user(session), True)
    as_admin = await teams.get_detail(session, admin, team.id, bot_username="hackit_bot")
    assert as_admin.bind_url == url
    as_member = await teams.get_detail(session, actor(member), team.id, bot_username="hackit_bot")
    assert as_member.bind_url is None
    # без имени бота ссылку не собрать — поля нет и у капитана
    assert (await teams.get_detail(session, actor(cap), team.id)).bind_url is None


async def test_get_detail_outsider_forbidden(session):
    cap, outsider = await make_user(session), await make_user(session)
    team = await make_team(session, cap)
    with pytest.raises(Forbidden):
        await teams.get_detail(session, actor(outsider), team.id)
    with pytest.raises(NotFound):
        await teams.get_detail(session, actor(cap), 999_999)


async def test_leave_reassigns_assignee(session):
    cap, m = await make_user(session), await make_user(session)
    t = await make_team(session, cap, [m])
    stages = [{"title": "Отбор", "events": [{"title": "Регистрация", "kind": EventKind.team}]}]
    open_hack = await make_pool_hack(session, stages=stages)
    done_hack = await make_pool_hack(session, stages=stages)
    p_open = await make_participation(
        session, t, open_hack, PartStatus.participating, roster=[cap, m]
    )
    p_done = await make_participation(session, t, done_hack, PartStatus.finished, roster=[cap, m])
    [te_open] = await copy_base_events(session, p_open, open_hack)
    [te_done] = await copy_base_events(session, p_done, done_hack)
    te_cap = await make_team_event(session, p_open, stage_id=te_open.stage_id, assignee=cap)
    te_open.assignee_id = m.id
    te_done.assignee_id = m.id
    await session.flush()

    await teams.leave(session, actor(m), t.id)

    for e in (te_open, te_done, te_cap):
        await session.refresh(e)
    assert te_open.assignee_id == cap.id  # R38: переходит капитану
    assert te_cap.assignee_id == cap.id  # чужие назначения не трогаем
    assert te_done.assignee_id == m.id  # завершённое участие — история


# --- I3 / R42: приглашение до /start, список своих приглашений, отмена ---


async def test_pending_invitation_delivered_on_first_start(session):
    from hackit.domain import people

    cap = await make_user(session, display_name="Рома")
    sa = await make_user(session)
    target = await make_user(session, tg_id=None, username="newbie")
    t = await make_team(session, cap)
    inv = await teams.invite(session, actor(cap), t.id, target.id)
    assert await outbox_row(session, f"inv:{inv.id}") is None

    now = msk(2026, 11, 10, 12)
    user = await people.start(
        session,
        tg_id=555_001,
        username="Newbie",
        first_name="Новичок",
        token=None,
        superadmin_tg_id=sa.tg_id,
        now=now,
    )
    assert user is not None and user.id == target.id
    row = await outbox_row(session, f"inv:{inv.id}")
    assert row is not None and row.chat_id == 555_001
    assert row_msg(row) == team_invite(inv.id, t.name, "Рома")

    # повторный /start дублей не создаёт
    await people.start(
        session,
        tg_id=555_001,
        username="Newbie",
        first_name="Новичок",
        token=None,
        superadmin_tg_id=sa.tg_id,
        now=now,
    )
    assert len(await outbox_rows(session, f"inv:{inv.id}")) == 1


async def test_my_invitations_lists_pending_with_team_and_captain(session):
    cap = await make_user(session, display_name="Рома")
    other_cap = await make_user(session)
    me = await make_user(session)
    t1 = await make_team(session, cap)
    t2 = await make_team(session, other_cap)
    inv1 = await teams.invite(session, actor(cap), t1.id, me.id)
    inv2 = await teams.invite(session, actor(other_cap), t2.id, me.id)
    await teams.answer_invitation(session, actor(me), inv2.id, False, now=NOW)

    items = await teams.my_invitations(session, actor(me))
    assert [(i.id, i.team_id, i.team_name, i.captain.display_name) for i in items] == [
        (inv1.id, t1.id, t1.name, "Рома")
    ]
    assert await teams.my_invitations(session, actor(cap)) == []


async def test_cancel_invitation_allows_reinvite_and_skips_stale_dm(session):
    from hackit.reminders.staleness import is_stale

    cap, member, target = [await make_user(session) for _ in range(3)]
    sa = await make_user(session)
    t = await make_team(session, cap, [member])
    inv = await teams.invite(session, actor(cap), t.id, target.id)
    with pytest.raises(Conflict):
        await teams.invite(session, actor(cap), t.id, target.id)
    with pytest.raises(Forbidden):
        await teams.cancel_invitation(session, actor(member), inv.id)
    with pytest.raises(Forbidden):
        await teams.cancel_invitation(session, actor(target), inv.id)

    await teams.cancel_invitation(session, actor(cap), inv.id)
    assert await session.get(TeamInvitation, inv.id) is None
    row = await outbox_row(session, f"inv:{inv.id}")
    assert await is_stale(session, row, msk(2026, 11, 10, 12)) == "invitation_gone"
    with pytest.raises(NotFound):
        await teams.cancel_invitation(session, actor(cap), inv.id)

    again = await teams.invite(session, actor(cap), t.id, target.id)
    assert again.id != inv.id
    assert (
        await is_stale(session, await outbox_row(session, f"inv:{again.id}"), msk(2026, 11, 10, 12))
        is None
    )

    # суперадмин тоже может отменить; на отвеченное — Conflict
    await teams.answer_invitation(session, actor(target), again.id, False, now=NOW)
    with pytest.raises(Conflict):
        await teams.cancel_invitation(session, actor(sa, True), again.id)


async def test_migrate_chat_moves_team_chat(session):
    cap = await make_user(session)
    t1, t2 = await make_team(session, cap), await make_team(session, cap)
    t1.chat_id = -5
    t2.chat_id = -6
    await session.flush()
    assert await teams.migrate_chat(session, -5, -1005) == 1
    await session.refresh(t1)
    await session.refresh(t2)
    assert (t1.chat_id, t2.chat_id) == (-1005, -6)
    assert await teams.migrate_chat(session, -5, -1005) == 0


async def test_rename_by_captain(session):
    cap, member = await make_user(session), await make_user(session)
    sa = await make_user(session)
    t = await make_team(session, cap, [member])
    renamed = await teams.rename(session, actor(cap), t.id, "  Ночные совы  ")
    assert renamed.id == t.id and renamed.name == "Ночные совы"
    await session.refresh(t)
    assert t.name == "Ночные совы"
    # суперадмин тоже может, даже не будучи в команде
    await teams.rename(session, actor(sa, True), t.id, "Совы")
    await session.refresh(t)
    assert t.name == "Совы"


async def test_rename_by_member_forbidden(session):
    cap, member, outsider = [await make_user(session) for _ in range(3)]
    t = await make_team(session, cap, [member])
    for who in (member, outsider):
        with pytest.raises(Forbidden, match="^Переименовать команду может только капитан$"):
            await teams.rename(session, actor(who), t.id, "Захват")
    with pytest.raises(NotFound):
        await teams.rename(session, actor(cap), t.id + 10_000, "Нет такой")
    await session.refresh(t)
    assert t.name != "Захват"


async def test_rename_empty_invalid(session):
    cap = await make_user(session)
    t = await make_team(session, cap)
    old = t.name
    for blank in ("", "   "):
        with pytest.raises(Invalid, match="^Название команды не может быть пустым$"):
            await teams.rename(session, actor(cap), t.id, blank)
    await session.refresh(t)
    assert t.name == old


async def test_rename_taken_conflict(session):
    cap = await make_user(session)
    t = await make_team(session, cap)
    other = await make_team(session, cap)
    old = t.name
    for taken in (other.name, f"  {other.name} "):  # с пробелами вокруг — то же имя
        with pytest.raises(Conflict, match="^Команда с таким названием уже есть$"):
            await teams.rename(session, actor(cap), t.id, taken)
    await session.refresh(t)
    assert t.name == old


async def test_rename_same_name_ok(session):
    cap = await make_user(session)
    t = await make_team(session, cap)
    old = t.name
    assert (await teams.rename(session, actor(cap), t.id, old)).name == old
    assert (await teams.rename(session, actor(cap), t.id, f" {old}  ")).name == old


async def test_rename_integrity_error_is_conflict(session, monkeypatch):
    # параллельное переименование: проверку прошли обе, вторая упирается в уникальность
    cap = await make_user(session)
    t = await make_team(session, cap)
    other = await make_team(session, cap)
    old = t.name

    async def not_taken(*_a, **_kw):
        return False

    monkeypatch.setattr(teams, "_name_taken", not_taken)
    with pytest.raises(Conflict, match="^Команда с таким названием уже есть$"):
        await teams.rename(session, actor(cap), t.id, other.name)
    # savepoint откатился — сессия рабочая, имя прежнее
    await session.refresh(t)
    assert t.name == old
    assert (await teams.rename(session, actor(cap), t.id, "Свободное")).name == "Свободное"


async def test_team_counts_members_and_active(session):
    cap, m1, m2, solo = [await make_user(session) for _ in range(4)]
    busy = await make_team(session, cap, [m1, m2])
    quiet = await make_team(session, solo)
    other = await make_team(session, solo)
    for st in PartStatus:  # активны considering/proposed/participating
        await make_participation(session, busy, await make_pool_hack(session, stages=[]), st)
    await make_participation(
        session, other, await make_pool_hack(session, stages=[]), PartStatus.participating
    )

    got = await teams.counts(session, [busy.id, quiet.id])
    assert got == {busy.id: (3, 3), quiet.id: (1, 0)}
    assert await teams.counts(session, []) == {}


# --- Task 39a: новичок попадает в составы активных хаков ---


async def _join_tasks(s, part) -> list[TeamEvent]:
    """Дела «попроси капитана» / «добавь новичка» участия, по id."""
    stmt = (
        select(TeamEvent)
        .where(TeamEvent.participation_id == part.id, TeamEvent.system.in_(("ask", "add")))
        .order_by(TeamEvent.id)
    )
    return list(await s.scalars(stmt))


async def _states_of(s, events) -> set[tuple[int, int]]:
    stmt = select(ActionState.team_event_id, ActionState.user_id).where(
        ActionState.team_event_id.in_([e.id for e in events])
    )
    return {(ev, u) for ev, u in (await s.execute(stmt)).all()}


async def test_accept_invite_adds_to_active_rosters_only(session):
    cap, old = await make_user(session), await make_user(session)
    t = await make_team(session, cap, [old])
    parts = {}
    for st in PartStatus:
        h = await make_pool_hack(session, stages=REG_STAGES)
        parts[st] = await make_participation(session, t, h, st, roster=[cap, old])
        await copy_base_events(session, parts[st], h)
    new = await make_user(session)

    await join_team(session, cap, t, new, NOW)

    for st, p in parts.items():
        assert (new.id in await _roster_ids(session, p.id)) == (st in ACTIVE), st
    # галочки — по общим правилам: только у «участвуем»
    mine = await session.execute(
        select(TeamEvent.participation_id)
        .join(ActionState, ActionState.team_event_id == TeamEvent.id)
        .where(ActionState.user_id == new.id)
    )
    assert [pid for (pid,) in mine.all()] == [parts[PartStatus.participating].id]
    member = await session.get(TeamMember, (t.id, new.id))
    assert member.joined_at == NOW


async def test_join_messages_two_keys(session):
    cap = await make_user(session, display_name="Рома")
    t = await make_team(session, cap)
    for title, st in (
        ("Хак А", PartStatus.participating),
        ("Хак Б", PartStatus.considering),
        ("Хак В", PartStatus.declined),
    ):
        await make_participation(
            session, t, await make_pool_hack(session, stages=[], title=title), st, roster=[cap]
        )
    new = await make_user(session, display_name="Лена")

    inv = await join_team(session, cap, t, new, NOW, miniapp_url=APP)

    row = await outbox_row(session, f"join:{inv.id}")
    assert row.chat_id == new.tg_id and row.method == "message" and row.send_after == NOW
    assert row_msg(row) == team_join_welcome(t.name, ["Хак А", "Хак Б"], APP)
    assert row_msg(row).buttons[0][0].web_app_url == APP
    cap_row = await outbox_row(session, f"join-cap:{inv.id}")
    assert cap_row.chat_id == cap.tg_id
    assert row_msg(cap_row) == team_join_captain("Лена", t.name, ["Хак А", "Хак Б"])

    # команда без хаков в работе — другой текст, хвоста у капитана нет
    quiet = await make_team(session, cap)
    inv2 = await join_team(session, cap, quiet, await make_user(session, display_name="Ия"), NOW)
    assert row_msg(await outbox_row(session, f"join:{inv2.id}")) == team_join_welcome(
        quiet.name, [], None
    )
    assert row_msg(await outbox_row(session, f"join-cap:{inv2.id}")) == team_join_captain(
        "Ия", quiet.name, []
    )


async def test_join_without_tg_id_skips(session):
    cap = await make_user(session)
    t = await make_team(session, cap)
    inv = await join_team(session, cap, t, await make_user(session, tg_id=None), NOW)
    assert await outbox_row(session, f"join:{inv.id}") is None
    assert await outbox_row(session, f"join-cap:{inv.id}") is not None

    cap2 = await make_user(session, tg_id=None)
    t2 = await make_team(session, cap2)
    inv2 = await join_team(session, cap2, t2, await make_user(session), NOW)
    assert await outbox_row(session, f"join:{inv2.id}") is not None
    assert await outbox_row(session, f"join-cap:{inv2.id}") is None


async def test_double_accept_conflict_no_duplicates(session):
    cap = await make_user(session)
    t = await make_team(session, cap)
    h = await make_pool_hack(session, stages=REG_STAGES)
    p = await make_participation(session, t, h, PartStatus.participating, roster=[cap])
    await copy_base_events(session, p, h)
    new = await make_user(session)
    inv = await join_team(session, cap, t, new, NOW)

    with pytest.raises(Conflict):
        await teams.answer_invitation(session, actor(new), inv.id, True, now=NOW)

    count = select(func.count()).select_from(TeamMember).where(TeamMember.user_id == new.id)
    assert await session.scalar(count) == 1
    assert await _roster_ids(session, p.id) == {cap.id, new.id}
    states = select(func.count()).select_from(ActionState).where(ActionState.user_id == new.id)
    assert await session.scalar(states) == 1
    assert len(await outbox_rows(session, f"join:{inv.id}")) == 1
    assert len(await outbox_rows(session, f"join-cap:{inv.id}")) == 1


async def test_accept_and_take_lock_team_row(session):
    # вступление и «Берём» идут друг за другом: обе операции держат строку команды
    cap, new = await make_user(session), await make_user(session)
    t = await make_team(session, cap)
    hack = await make_pool_hack(session, stages=[])
    inv = await teams.invite(session, actor(cap), t.id, new.id)
    sql: list[str] = []

    def capture(_conn, _cursor, statement, *_a):
        sql.append(statement)

    sync_engine = session.bind.sync_engine
    event.listen(sync_engine, "before_cursor_execute", capture)
    try:
        await teams.answer_invitation(session, actor(new), inv.id, True, now=NOW)
        accept_sql, sql[:] = list(sql), []
        await participation.take(session, actor(cap), t.id, hack.id, NOW)
    finally:
        event.remove(sync_engine, "before_cursor_execute", capture)

    def locked(qs, table):
        return any(f"FROM {table} " in q and q.rstrip().endswith("FOR UPDATE") for q in qs)

    assert locked(accept_sql, "team_invitation") and locked(accept_sql, "team")
    assert locked(sql, "team")


async def test_newcomer_leave_cancels_join_tasks(session):
    cap = await make_user(session)
    t = await make_team(session, cap)
    h = await make_pool_hack(session, stages=REG_STAGES)
    p = await make_participation(session, t, h, PartStatus.participating, roster=[cap])
    await copy_base_events(session, p, h)
    new = await make_user(session)
    await join_team(session, cap, t, new, LATE)
    tasks = await _join_tasks(session, p)
    assert [e.system for e in tasks] == ["ask", "add"]
    assert await _states_of(session, tasks) == {(tasks[0].id, new.id), (tasks[1].id, cap.id)}

    await teams.leave(session, actor(new), t.id)

    for e in tasks:
        await session.refresh(e)
        assert e.cancelled_at is not None
    assert await _states_of(session, tasks) == set()  # и у капитана «добавь» снято


async def test_rejoin_recreates_join_tasks_once(session):
    cap = await make_user(session)
    t = await make_team(session, cap)
    h = await make_pool_hack(session, stages=REG_STAGES)
    p = await make_participation(session, t, h, PartStatus.participating, roster=[cap])
    await copy_base_events(session, p, h)
    new = await make_user(session)
    await join_team(session, cap, t, new, LATE)
    await teams.leave(session, actor(new), t.id)

    await join_team(session, cap, t, new, LATE)
    await participation.ensure_registration_tasks(session, p, LATE, newcomer_id=new.id)

    tasks = await _join_tasks(session, p)
    assert len(tasks) == 4
    live = [e for e in tasks if e.cancelled_at is None]
    assert sorted(e.system for e in live) == ["add", "ask"]
    assert all(e.subject_user_id == new.id for e in tasks)
