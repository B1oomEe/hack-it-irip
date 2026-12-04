"""Контракт hackit.domain.participation (Task 11)."""

import pytest
from sqlalchemy import event, func, select

from hackit.db.models import (
    ActionState,
    BaseEvent,
    Case,
    Note,
    Outbox,
    ParticipationCase,
    Poll,
    PollVote,
    RosterEntry,
    TeamEvent,
    TeamMember,
)
from hackit.domain import participation, pool
from hackit.domain.errors import Conflict, Forbidden, Invalid
from hackit.domain.types import (
    EventDraft,
    EventKind,
    HackathonDraft,
    HackStatus,
    NoteKind,
    ParticipationView,
    PartStatus,
    PollKind,
    StageDraft,
)
from hackit.notify.messages import participating_announce, prize_post
from tests.factories import (
    actor,
    base_events_of,
    copy_base_events,
    join_team,
    make_participation,
    make_pool_hack,
    make_state,
    make_team,
    make_team_event,
    make_user,
    stages_of,
)
from tests.helpers import msk, outbox_row, outbox_rows, row_msg

NOW = msk(2026, 11, 3, 12, 0)

STAGES = [
    {
        "title": "Отбор",
        "events": [
            {
                "title": "Регистрация",
                "kind": EventKind.personal,
                "due_at": msk(2026, 11, 10, 23, 59),
                "action_url": "https://x.ru/reg",
            },
            {"title": "Загрузить решение", "kind": EventKind.team, "due_at": msk(2026, 11, 15)},
            {
                "title": "Защита",
                "kind": EventKind.milestone,
                "opens_at": msk(2026, 11, 16, 15),
                "due_at": msk(2026, 11, 16, 15),
            },
        ],
    },
    {
        "title": "Финал",
        "events": [{"title": "Финальная защита", "kind": EventKind.milestone}],
    },
    {
        "title": "После итогов",
        "is_post_results": True,
        "events": [{"title": "Скачать сертификат", "kind": EventKind.personal}],
    },
]


async def _hack(s, **kw):
    return await make_pool_hack(
        s,
        stages=STAGES,
        title="Цифровой прорыв",
        cases=[{"title": "Кейс А"}, {"title": "Кейс Б"}],
        **kw,
    )


async def _by_title(s, part) -> dict[str, TeamEvent]:
    stmt = select(TeamEvent).where(TeamEvent.participation_id == part.id)
    return {te.title: te for te in await s.scalars(stmt)}


async def _state_pairs(s, part) -> set[tuple[str, int]]:
    stmt = (
        select(TeamEvent.title, ActionState.user_id)
        .join(TeamEvent, TeamEvent.id == ActionState.team_event_id)
        .where(TeamEvent.participation_id == part.id)
    )
    return {(t, u) for t, u in (await s.execute(stmt)).all()}


async def _roster(s, part) -> set[int]:
    stmt = select(RosterEntry.user_id).where(RosterEntry.participation_id == part.id)
    return set(await s.scalars(stmt))


async def test_take_copies_base_events_with_all_members_in_roster(session):
    cap, m1, m2 = [await make_user(session) for _ in range(3)]
    team = await make_team(session, cap, [m1, m2])
    h = await _hack(session)

    p = await participation.take(session, actor(cap), team.id, h.id, NOW)

    assert (p.team_id, p.hackathon_id, p.status) == (team.id, h.id, PartStatus.considering)
    assert p.participating_since is None
    assert await _roster(session, p) == {cap.id, m1.id, m2.id}

    bes = await base_events_of(session, h)
    tes = list(
        await session.scalars(
            select(TeamEvent)
            .where(TeamEvent.participation_id == p.id)
            .order_by(TeamEvent.base_event_id)
        )
    )

    def base_row(e: BaseEvent):
        return (e.id, e.stage_id, e.title, e.kind, e.opens_at, e.due_at, e.action_url, e.sort)

    def team_row(e: TeamEvent):
        return (
            e.base_event_id,
            e.stage_id,
            e.title,
            e.kind,
            e.opens_at,
            e.due_at,
            e.action_url,
            e.sort,
        )

    assert [team_row(e) for e in tes] == sorted(base_row(e) for e in bes)
    assert all(e.overridden is False and e.cancelled_at is None for e in tes)
    # R38: у командных действий ответственный по умолчанию — капитан
    assert [e.assignee_id for e in tes] == [
        cap.id if e.kind == EventKind.team else None for e in tes
    ]
    assert await session.scalar(select(func.count()).select_from(ActionState)) == 0
    assert await session.scalar(select(func.count()).select_from(Outbox)) == 0  # бот молчит

    with pytest.raises(Conflict):
        await participation.take(session, actor(cap), team.id, h.id, NOW)
    with pytest.raises(Forbidden):
        await participation.take(session, actor(m1), team.id, (await _hack(session)).id, NOW)


async def test_take_requires_pool_status(session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    for st in (HackStatus.review, HackStatus.rejected):
        h = await _hack(session, status=st)
        with pytest.raises(Invalid):
            await participation.take(session, actor(cap), team.id, h.id, NOW)


async def test_take_archived_refused(session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    h = await make_pool_hack(session, stages=[], status=HackStatus.archived)
    with pytest.raises(Invalid, match="^Регистрация на хак закрыта$"):
        await participation.take(session, actor(cap), team.id, h.id, NOW)


async def test_mine_for_hack_lists_own_teams_only(session):
    me, other = await make_user(session), await make_user(session)
    mine = await make_team(session, me)
    joined = await make_team(session, other, [me])
    foreign = await make_team(session, other)
    idle = await make_team(session, me)  # команда человека без участия в этом хаке
    h = await make_pool_hack(session, stages=[])
    elsewhere = await make_pool_hack(session, stages=[])
    p1 = await make_participation(session, mine, h)
    p2 = await make_participation(session, joined, h, status=PartStatus.declined)
    await make_participation(session, foreign, h)
    await make_participation(session, idle, elsewhere)

    got = await participation.mine_for_hack(session, actor(me), h.id)
    assert [(x.participation_id, x.team_id, x.status) for x in got] == [
        (p1.id, mine.id, PartStatus.considering),
        (p2.id, joined.id, PartStatus.declined),
    ]
    # суперадмин видит только свои команды
    admin = actor(other, superadmin=True)
    assert await participation.mine_for_hack(session, admin, elsewhere.id) == []


async def test_mine_for_hacks_batch(session):
    me, other = await make_user(session), await make_user(session)
    mine = await make_team(session, me)
    joined = await make_team(session, other, [me])
    foreign = await make_team(session, other)
    h1 = await make_pool_hack(session, stages=[])
    h2 = await make_pool_hack(session, stages=[])
    untouched = await make_pool_hack(session, stages=[])
    a = await make_participation(session, joined, h1, status=PartStatus.participating)
    b = await make_participation(session, mine, h1, status=PartStatus.declined)
    c = await make_participation(session, mine, h2, status=PartStatus.finished)
    await make_participation(session, foreign, h1)
    await make_participation(session, foreign, h2)

    got = await participation.mine_for_hacks(session, actor(me), [h1.id, h2.id, untouched.id])
    assert {k: [(x.participation_id, x.team_id, x.status) for x in v] for k, v in got.items()} == {
        h1.id: [(b.id, mine.id, PartStatus.declined), (a.id, joined.id, PartStatus.participating)],
        h2.id: [(c.id, mine.id, PartStatus.finished)],
    }
    assert untouched.id not in got
    assert await participation.mine_for_hacks(session, actor(me), []) == {}
    # обёртка для одного хака — то же самое
    assert await participation.mine_for_hack(session, actor(me), h1.id) == got[h1.id]


async def test_take_race_unique_violation_is_conflict(session, monkeypatch):
    cap = await make_user(session)
    team = await make_team(session, cap)
    hack = await make_pool_hack(session, stages=[])
    await make_participation(session, team, hack)

    async def not_taken(*_a):  # вторая параллельная вставка проверку уже прошла
        return False

    monkeypatch.setattr(participation, "_taken", not_taken)
    with pytest.raises(Conflict, match="уже взяла"):
        await participation.take(session, actor(cap), team.id, hack.id, NOW)


async def test_take_locks_hack_against_unpublish(session):
    # «Берём» и «Снять с каталога» (pool.review под FOR UPDATE) не должны разминуться:
    # take читает хак под FOR SHARE, иначе снятый хак остался бы с участием команды
    cap = await make_user(session)
    team = await make_team(session, cap)
    hack = await make_pool_hack(session, stages=[])
    sql: list[str] = []

    def capture(_conn, _cursor, statement, *_a):
        sql.append(statement)

    sync_engine = session.bind.sync_engine
    event.listen(sync_engine, "before_cursor_execute", capture)
    try:
        await participation.take(session, actor(cap), team.id, hack.id, NOW)
    finally:
        event.remove(sync_engine, "before_cursor_execute", capture)
    assert any("FROM hackathon" in q and q.rstrip().endswith("FOR SHARE") for q in sql)


async def test_participating_creates_states_personal_per_roster_team_per_assignee(session):
    cap, m1, m2 = [await make_user(session) for _ in range(3)]
    team = await make_team(session, cap, [m1, m2])
    h = await _hack(session)
    p = await make_participation(session, team, h, roster=[cap, m1])  # m2 не в составе
    await copy_base_events(session, p, h)
    ev = await _by_title(session, p)
    ev["Загрузить решение"].assignee_id = m1.id
    await make_team_event(
        session,
        p,
        stage_id=ev["Регистрация"].stage_id,
        title="Свой без ответств.",
        kind=EventKind.team,
    )
    await session.flush()

    await participation.set_status(session, actor(cap), p.id, PartStatus.participating, NOW)

    await session.refresh(p)
    assert p.status == PartStatus.participating
    assert p.participating_since == NOW
    assert await _state_pairs(session, p) == {
        ("Регистрация", cap.id),
        ("Регистрация", m1.id),
        ("Загрузить решение", m1.id),
        ("Свой без ответств.", cap.id),  # R38: без ответственного → капитан
        ("Скачать сертификат", cap.id),
        ("Скачать сертификат", m1.id),
    }


async def test_participating_announces_in_bound_chat_only(session):
    cap_a = await make_user(session, display_name="Рома")
    m_a = await make_user(session, display_name="Дима")
    team_a = await make_team(session, cap_a, [m_a])
    team_a.chat_id = -100777
    cap_b = await make_user(session)
    team_b = await make_team(session, cap_b)
    h = await _hack(session)
    p_a = await make_participation(session, team_a, h, roster=[cap_a, m_a])
    p_b = await make_participation(session, team_b, h, roster=[cap_b])
    for p in (p_a, p_b):
        await copy_base_events(session, p, h)
    case_a = await session.scalar(
        select(Case).where(Case.hackathon_id == h.id, Case.title == "Кейс А")
    )
    session.add(ParticipationCase(participation_id=p_a.id, case_id=case_a.id))
    await session.flush()

    await participation.set_status(session, actor(cap_a), p_a.id, PartStatus.participating, NOW)
    await participation.set_status(session, actor(cap_b), p_b.id, PartStatus.participating, NOW)

    row = await outbox_row(session, f"part:{p_a.id}")
    assert row is not None and row.chat_id == -100777
    assert row_msg(row) == participating_announce(
        team_a.name, "Цифровой прорыв", ["Дима", "Рома"], ["Кейс А"], "https://x.ru/reg"
    )
    assert await outbox_row(session, f"part:{p_b.id}") is None
    assert len(await outbox_rows(session, "part:")) == 1


async def test_declined_can_be_reproposed(session):
    cap, m = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [m])
    h = await _hack(session)
    p = await make_participation(session, team, h, roster=[cap])

    with pytest.raises(Forbidden):
        await participation.set_status(session, actor(m), p.id, PartStatus.declined, NOW)
    with pytest.raises(Invalid):  # завершить можно только через finish
        await participation.set_status(session, actor(cap), p.id, PartStatus.finished, NOW)

    for st in (PartStatus.declined, PartStatus.proposed, PartStatus.declined):
        await participation.set_status(session, actor(cap), p.id, st, NOW)
        await session.refresh(p)
        assert p.status == st
    await participation.set_status(session, actor(cap), p.id, PartStatus.participating, NOW)
    await session.refresh(p)
    assert p.status == PartStatus.participating

    for back in (PartStatus.considering, PartStatus.proposed, PartStatus.finished):
        with pytest.raises(Invalid):
            await participation.set_status(session, actor(cap), p.id, back, NOW)


async def test_withdraw_from_participating(session):
    cap, m = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [m])
    h = await _hack(session)
    p = await make_participation(session, team, h, roster=[cap, m])
    await copy_base_events(session, p, h)
    await participation.set_status(session, actor(cap), p.id, PartStatus.participating, NOW)
    assert await _state_pairs(session, p)

    await participation.set_status(session, actor(cap), p.id, PartStatus.declined, NOW)

    await session.refresh(p)
    assert p.status == PartStatus.declined
    assert await _state_pairs(session, p) == set()  # открытые галочки сняты
    await participation.set_status(session, actor(cap), p.id, PartStatus.participating, NOW)
    assert await _state_pairs(session, p)  # вернулись


async def test_finish_on_stage_cancels_later_stages_but_not_post_results(session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    team.chat_id = -100777
    h = await _hack(session)
    selection, final, _post = await stages_of(session, h)
    p = await make_participation(
        session, team, h, PartStatus.participating, roster=[cap], participating_since=NOW
    )
    await copy_base_events(session, p, h)
    ev0 = await _by_title(session, p)
    await make_state(session, ev0["Финальная защита"], cap)  # будет снята
    await make_state(session, ev0["Регистрация"], cap)  # не «после итогов» — снимается
    await make_state(session, ev0["Загрузить решение"], cap, done_at=NOW, done_by=cap)  # закрытая
    await make_state(session, ev0["Скачать сертификат"], cap)  # после итогов — остаётся
    later = msk(2026, 11, 20, 18, 0)

    await participation.finish(
        session, actor(cap), p.id, place=None, stage_id=selection.id, now=later
    )

    await session.refresh(p)
    assert p.status == PartStatus.finished
    assert (p.outcome_stage_id, p.outcome_place, p.finished_at) == (selection.id, None, later)
    ev = await _by_title(session, p)
    for te in ev.values():
        await session.refresh(te)
    assert ev["Финальная защита"].cancelled_at == later
    for title in ("Регистрация", "Загрузить решение", "Защита", "Скачать сертификат"):
        assert ev[title].cancelled_at is None, title
    assert await outbox_rows(session, "prize:") == []
    assert await _state_pairs(session, p) == {
        ("Загрузить решение", cap.id),
        ("Скачать сертификат", cap.id),
    }


async def test_post_results_event_added_after_finish_gets_states(session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    h = await _hack(session)
    selection, _final, post = await stages_of(session, h)
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap])
    await copy_base_events(session, p, h)
    await participation.finish(
        session, actor(cap), p.id, place=None, stage_id=selection.id, now=NOW
    )
    await participation.add_team_event(
        session, actor(cap), p.id, post.id, "Отчёт", EventKind.personal
    )
    await participation.add_team_event(
        session, actor(cap), p.id, selection.id, "Поздний личный", EventKind.personal
    )
    assert await _state_pairs(session, p) == {
        ("Отчёт", cap.id),
        ("Скачать сертификат", cap.id),
    }


async def test_decline_from_proposed(session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    h = await _hack(session)
    p = await make_participation(session, team, h, PartStatus.proposed, roster=[cap])
    await participation.set_status(session, actor(cap), p.id, PartStatus.declined, NOW)
    await session.refresh(p)
    assert p.status == PartStatus.declined


async def test_finish_requires_exactly_one_outcome(session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    h = await _hack(session)
    selection = (await stages_of(session, h))[0]
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap])
    with pytest.raises(Invalid):
        await participation.finish(session, actor(cap), p.id, place=None, stage_id=None, now=NOW)
    with pytest.raises(Invalid):
        await participation.finish(
            session, actor(cap), p.id, place=1, stage_id=selection.id, now=NOW
        )
    await session.refresh(p)
    assert p.status == PartStatus.participating

    p2 = await make_participation(session, team, await _hack(session), roster=[cap])
    with pytest.raises(Invalid):  # завершить можно только участие в «участвуем»
        await participation.finish(session, actor(cap), p2.id, place=1, stage_id=None, now=NOW)


async def test_finish_with_medal_place_posts_to_chat(session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    team.chat_id = -100777
    h = await _hack(session)
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap])
    await participation.finish(session, actor(cap), p.id, place=2, stage_id=None, now=NOW)
    await session.refresh(p)
    assert (p.status, p.outcome_place, p.outcome_stage_id) == (PartStatus.finished, 2, None)
    row = await outbox_row(session, f"prize:{p.id}")
    assert row is not None and row.chat_id == -100777
    assert row_msg(row) == prize_post(team.name, "Цифровой прорыв", 2)

    p4 = await make_participation(session, team, await _hack(session), PartStatus.participating)
    await participation.finish(session, actor(cap), p4.id, place=4, stage_id=None, now=NOW)
    assert await outbox_row(session, f"prize:{p4.id}") is None  # не медальное место


async def test_override_flag_set_when_captain_changes_inherited_date(session):
    cap, m = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [m])
    h = await _hack(session)
    p = await make_participation(session, team, h, roster=[cap, m])
    await copy_base_events(session, p, h)
    ev = await _by_title(session, p)
    reg, upload = ev["Регистрация"], ev["Загрузить решение"]
    base_due = reg.due_at
    own_due = msk(2026, 11, 12, 18, 0)

    with pytest.raises(Forbidden):
        await participation.update_team_event(session, actor(m), reg.id, due_at=own_due)

    await participation.update_team_event(session, actor(cap), reg.id, due_at=own_due)
    await participation.update_team_event(session, actor(cap), upload.id, title="Загрузка")
    own = await participation.add_team_event(
        session,
        actor(cap),
        p.id,
        reg.stage_id,
        "Созвон",
        EventKind.milestone,
        None,
        NOW,
        None,
        None,
    )
    assert own.base_event_id is None
    await participation.update_team_event(session, actor(cap), own.id, due_at=own_due)

    for te in (reg, upload, own):
        await session.refresh(te)
    assert (reg.due_at, reg.overridden) == (own_due, True)
    assert reg.title == "Регистрация"  # непереданные поля не меняются
    assert (upload.title, upload.overridden) == ("Загрузка", False)
    assert (own.due_at, own.overridden) == (own_due, False)

    await participation.resolve_override(session, actor(cap), reg.id, take_pool=False)
    await session.refresh(reg)
    assert (reg.due_at, reg.overridden) == (own_due, True)
    await participation.resolve_override(session, actor(cap), reg.id, take_pool=True)
    await session.refresh(reg)
    assert (reg.due_at, reg.overridden) == (base_due, False)


async def test_roster_change_in_participating_syncs_states(session):
    cap, m1, m2, outsider = [await make_user(session) for _ in range(4)]
    team = await make_team(session, cap, [m1, m2])
    h = await _hack(session)
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap, m1])
    await copy_base_events(session, p, h)
    ev = await _by_title(session, p)
    for u in (cap, m1):
        await make_state(session, ev["Регистрация"], u)
    await make_state(session, ev["Скачать сертификат"], cap)
    await make_state(session, ev["Скачать сертификат"], m1, done_at=NOW)  # закрытая — остаётся

    with pytest.raises(Invalid):
        await participation.set_roster(session, actor(cap), p.id, [cap.id, outsider.id])

    await participation.set_roster(session, actor(cap), p.id, [cap.id, m2.id])

    assert await _roster(session, p) == {cap.id, m2.id}
    assert await _state_pairs(session, p) == {
        ("Регистрация", cap.id),
        ("Регистрация", m2.id),
        ("Загрузить решение", cap.id),  # R38
        ("Скачать сертификат", cap.id),
        ("Скачать сертификат", m1.id),
        ("Скачать сертификат", m2.id),
    }


async def test_roster_removal_reassigns_assignee(session):
    cap, m1 = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [m1])
    h = await _hack(session)
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap, m1])
    await copy_base_events(session, p, h)
    upload = (await _by_title(session, p))["Загрузить решение"]
    upload.assignee_id = m1.id
    await session.flush()
    await participation.set_roster(session, actor(cap), p.id, [cap.id])
    await session.refresh(upload)
    assert upload.assignee_id == cap.id  # R38: переходит капитану
    with pytest.raises(Invalid):  # ответственный — только из состава
        await participation.update_team_event(session, actor(cap), upload.id, assignee_id=m1.id)


async def test_view_forbidden_for_other_team(session):
    cap, m = await make_user(session), await make_user(session)
    outsider = await make_user(session)
    other_team = await make_team(session, outsider)
    sa = await make_user(session)
    team = await make_team(session, cap, [m])
    h = await _hack(session)
    p = await make_participation(session, team, h, roster=[cap, m])
    await make_participation(
        session, other_team, h, roster=[outsider]
    )  # тот же хак, другая команда

    with pytest.raises(Forbidden):
        await participation.get_view(session, actor(outsider), p.id)
    v_m = await participation.get_view(session, actor(m), p.id)
    v_sa = await participation.get_view(session, actor(sa, True), p.id)
    assert isinstance(v_m, ParticipationView) and v_m.id == p.id
    assert (v_m.can_manage, v_sa.can_manage) == (False, True)


async def test_view_contains_stages_events_statuses_notes_polls(session):
    cap = await make_user(session, display_name="Рома")
    no_bot = await make_user(session, display_name="Вася", tg_id=None)
    team = await make_team(session, cap, [no_bot])
    h = await _hack(session)
    p = await make_participation(
        session, team, h, PartStatus.participating, roster=[cap, no_bot], participating_since=NOW
    )
    await copy_base_events(session, p, h)
    ev = await _by_title(session, p)
    ev["Загрузить решение"].assignee_id = cap.id
    done_at = msk(2026, 11, 4, 10, 0)
    st_cap = await make_state(session, ev["Регистрация"], cap, done_at=done_at, done_by=cap)
    st_nb = await make_state(session, ev["Регистрация"], no_bot)
    await make_state(session, ev["Загрузить решение"], cap)
    case_a, case_b = list(
        await session.scalars(select(Case).where(Case.hackathon_id == h.id).order_by(Case.sort))
    )
    session.add(ParticipationCase(participation_id=p.id, case_id=case_a.id))
    session.add(
        Note(participation_id=p.id, author_id=cap.id, kind=NoteKind.note, text="Созвон в 19:00")
    )
    poll = Poll(
        participation_id=p.id,
        tg_poll_id="poll-1",
        tg_message_id=10,
        kind="interest",
        options=[{"label": "Газ", "case_id": None}, {"label": "Не участвуем", "case_id": None}],
    )
    session.add(poll)
    await session.flush()
    session.add(PollVote(poll_id=poll.id, user_id=cap.id, option_ids=[0]))
    await session.flush()

    v = await participation.get_view(session, actor(cap), p.id)

    assert v.status == PartStatus.participating and v.participating_since == NOW
    assert (v.team.id, v.team.name, v.team.captain_id, v.team.has_chat) == (
        team.id,
        team.name,
        cap.id,
        False,
    )
    assert (v.hackathon.id, v.hackathon.title) == (h.id, "Цифровой прорыв")
    assert v.can_manage is True
    assert [(r.user.id, r.has_started_bot) for r in v.roster] == [
        (no_bot.id, False),
        (cap.id, True),
    ]
    assert [(c.id, c.selected) for c in v.cases] == [(case_a.id, True), (case_b.id, False)]
    assert [(st.title, st.is_post_results) for st in v.stages] == [
        ("Отбор", False),
        ("Финал", False),
        ("После итогов", True),
    ]
    events = {e.title: e for st in v.stages for e in st.events}
    assert [e.title for e in v.stages[0].events] == ["Регистрация", "Загрузить решение", "Защита"]
    reg = events["Регистрация"]
    assert [(x.state_id, x.user.id, x.done_at, x.has_started_bot) for x in reg.statuses] == [
        (st_nb.id, no_bot.id, None, False),
        (st_cap.id, cap.id, done_at, True),
    ]
    assert events["Загрузить решение"].assignee.id == cap.id
    assert [x.user.id for x in events["Загрузить решение"].statuses] == [cap.id]
    assert events["Защита"].statuses == []
    assert [(n.text, n.author.id) for n in v.notes] == [("Созвон в 19:00", cap.id)]
    [pv] = v.polls
    assert pv.kind == PollKind.interest
    assert [(o.index, o.label, [u.id for u in o.voters]) for o in pv.options] == [
        (0, "Газ", [cap.id]),
        (1, "Не участвуем", []),
    ]


async def test_list_open_for_user_only_own_rosters_and_open_statuses(session):
    me = await make_user(session)
    other = await make_user(session)
    team = await make_team(session, me, [other])
    late = await make_pool_hack(
        session, stages=[], title="Поздний", starts_on=msk(2026, 12, 1).date()
    )
    early = await make_pool_hack(
        session, stages=[], title="Ранний", starts_on=msk(2026, 11, 1).date()
    )
    ids = {}
    for hack, status in [
        (late, PartStatus.participating),
        (early, PartStatus.considering),
    ]:
        ids[hack.title] = (await make_participation(session, team, hack, status, roster=[me])).id
    for status in (PartStatus.declined, PartStatus.finished):
        h = await make_pool_hack(session, stages=[])
        await make_participation(session, team, h, status, roster=[me])
    not_mine = await make_pool_hack(session, stages=[])
    await make_participation(session, team, not_mine, PartStatus.participating, roster=[other])

    got = await participation.list_open_for_user(session, actor(me))

    assert [(c.participation_id, c.hack_title, c.team_name) for c in got] == [
        (ids["Ранний"], "Ранний", team.name),
        (ids["Поздний"], "Поздний", team.name),
    ]


@pytest.mark.parametrize("bad", [None, "", "   "])
async def test_update_team_event_rejects_blank_title(session, bad):
    cap = await make_user(session)
    team = await make_team(session, cap)
    h = await _hack(session)
    p = await make_participation(session, team, h, roster=[cap])
    await copy_base_events(session, p, h)
    reg = (await _by_title(session, p))["Регистрация"]
    with pytest.raises(Invalid):
        await participation.update_team_event(session, actor(cap), reg.id, title=bad)


async def test_action_states_created_at_is_domain_now(session):
    """created_at галочки — время доменного вызова, а не часы БД: от него считается
    «доступно с» у напоминаний."""
    cap, m = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [m])
    h = await _hack(session)
    selection = (await stages_of(session, h))[0]
    p = await make_participation(session, team, h, roster=[cap])
    await copy_base_events(session, p, h)
    await participation.set_status(session, actor(cap), p.id, PartStatus.participating, NOW)
    later = msk(2026, 11, 4, 10, 0)
    await participation.set_roster(session, actor(cap), p.id, [cap.id, m.id], now=later)
    own = await participation.add_team_event(
        session, actor(cap), p.id, selection.id, "Своё", EventKind.team, now=msk(2026, 11, 5)
    )
    await participation.update_team_event(
        session, actor(cap), own.id, assignee_id=m.id, now=msk(2026, 11, 6)
    )
    rows = (
        await session.execute(
            select(TeamEvent.title, ActionState.user_id, ActionState.created_at)
            .join(TeamEvent, TeamEvent.id == ActionState.team_event_id)
            .where(TeamEvent.participation_id == p.id)
        )
    ).all()
    got = {(title, uid): at for title, uid, at in rows}
    assert got[("Регистрация", cap.id)] == NOW
    assert got[("Регистрация", m.id)] == later
    assert got[("Своё", m.id)] == msk(2026, 11, 6)


# --- I4 / R38: командное действие без ответственного → капитан / первый по имени ---


async def test_take_assigns_captain_to_team_actions(session):
    cap, m1 = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [m1])
    h = await _hack(session)
    p = await participation.take(session, actor(cap), team.id, h.id, NOW)
    ev = await _by_title(session, p)
    assert ev["Загрузить решение"].assignee_id == cap.id
    assert ev["Регистрация"].assignee_id is None  # личные и вехи — без ответственного
    assert ev["Защита"].assignee_id is None


async def test_add_team_event_defaults_to_first_by_name_without_captain(session):
    cap = await make_user(session, display_name="Яна")
    b = await make_user(session, display_name="Борис")
    a = await make_user(session, display_name="Алла")
    team = await make_team(session, cap, [a, b])
    h = await _hack(session)
    p = await make_participation(session, team, h, PartStatus.participating, roster=[a, b])
    stage = (await stages_of(session, h))[0]
    te = await participation.add_team_event(
        session, actor(cap), p.id, stage.id, "Создать команду на площадке", EventKind.team, now=NOW
    )
    assert te.assignee_id == a.id
    assert ("Создать команду на площадке", a.id) in await _state_pairs(session, p)


async def test_roster_removal_reassigns_by_rule_and_empty_roster_leaves_none(session):
    cap, m1 = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [m1])
    h = await _hack(session)
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap, m1])
    await copy_base_events(session, p, h)
    upload = (await _by_title(session, p))["Загрузить решение"]
    upload.assignee_id = m1.id
    await session.flush()

    await participation.set_roster(session, actor(cap), p.id, [cap.id], now=NOW)
    await session.refresh(upload)
    assert upload.assignee_id == cap.id
    assert ("Загрузить решение", cap.id) in await _state_pairs(session, p)

    await participation.set_roster(session, actor(cap), p.id, [], now=NOW)
    await session.refresh(upload)
    assert upload.assignee_id is None


async def test_leave_reassigns_team_action_to_captain(session):
    from hackit.domain import teams

    cap, m = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [m])
    h = await _hack(session)
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap, m])
    await copy_base_events(session, p, h)
    upload = (await _by_title(session, p))["Загрузить решение"]
    upload.assignee_id = m.id
    await session.flush()
    await teams.leave(session, actor(m), team.id)
    await session.refresh(upload)
    assert upload.assignee_id == cap.id
    assert ("Загрузить решение", cap.id) in await _state_pairs(session, p)


async def test_event_window_opens_not_after_due(session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    h = await _hack(session)
    p = await make_participation(session, team, h, roster=[cap])
    stage = (await stages_of(session, h))[0]
    with pytest.raises(Invalid):
        await participation.add_team_event(
            session,
            actor(cap),
            p.id,
            stage.id,
            "Своё",
            EventKind.personal,
            opens_at=msk(2026, 11, 12),
            due_at=msk(2026, 11, 11),
        )
    te = await participation.add_team_event(
        session, actor(cap), p.id, stage.id, "Своё", EventKind.personal, due_at=msk(2026, 11, 11)
    )
    with pytest.raises(Invalid):
        await participation.update_team_event(
            session, actor(cap), te.id, opens_at=msk(2026, 11, 12)
        )
    # точечная веха: начало = конец — можно
    await participation.update_team_event(session, actor(cap), te.id, opens_at=msk(2026, 11, 11))


async def test_participation_view_has_registration_deadline(session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    h = await _hack(session)  # событие «Регистрация» до 10.11 23:59
    p = await make_participation(session, team, h, roster=[cap])

    v = await participation.get_view(session, actor(cap), p.id)

    assert v.hackathon.registration_deadline == msk(2026, 11, 10, 23, 59)
    assert v.hackathon.registration_deadline.utcoffset().total_seconds() == 3 * 3600
    assert v.hackathon.registration_source == "event"


_C, _P, _PT, _D, _F = (
    PartStatus.considering,
    PartStatus.proposed,
    PartStatus.participating,
    PartStatus.declined,
    PartStatus.finished,
)


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (_C, [_P, _PT, _D]),
        (_P, [_PT, _D]),
        (_PT, [_D]),
        (_D, [_P, _PT]),
        (_F, []),  # «завершено» — через finish, не через смену статуса
    ],
)
async def test_next_statuses_follow_transitions(session, status, expected):
    cap, sa = await make_user(session), await make_user(session)
    team = await make_team(session, cap)
    h = await _hack(session)
    p = await make_participation(session, team, h, status=status, roster=[cap])

    v_cap = await participation.get_view(session, actor(cap), p.id)
    v_sa = await participation.get_view(session, actor(sa, True), p.id)

    assert v_cap.next_statuses == expected
    assert v_sa.next_statuses == expected
    assert PartStatus.finished not in v_cap.next_statuses
    # всё, чего нет в списке, set_status отвергает — фронт не предложит лишнего
    for other in set(PartStatus) - set(expected):
        with pytest.raises(Invalid):
            await participation.set_status(session, actor(cap), p.id, other, NOW)


async def test_next_statuses_empty_for_member(session):
    cap, m = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [m])
    h = await _hack(session)
    p = await make_participation(session, team, h, roster=[cap, m])

    v = await participation.get_view(session, actor(m), p.id)

    assert v.can_manage is False
    assert v.next_statuses == []


# --- Task 39a: новичок, дело регистрации, поздний новичок ---

LATE = msk(2026, 11, 12, 12)  # после «Регистрации» STAGES (10.11 23:59)
REG_DUE = msk(2026, 11, 10, 23, 59)
REG_TASK = "Зарегистрироваться на хакатон"
ASK_TASK = "Попроси капитана добавить тебя в команду на платформе хакатона"
# хак без ивента регистрации: дедлайн — своё поле хака
NO_REG_STAGES = [
    {
        "title": "Отбор",
        "events": [
            {"title": "Загрузить решение", "kind": EventKind.team, "due_at": msk(2026, 11, 15)}
        ],
    },
    {"title": "Финал"},
]


async def _no_reg_hack(s, **kw):
    return await make_pool_hack(s, stages=NO_REG_STAGES, registration_closes_at=REG_DUE, **kw)


async def _system(s, part, system: str) -> list[TeamEvent]:
    stmt = (
        select(TeamEvent)
        .where(TeamEvent.participation_id == part.id, TeamEvent.system == system)
        .order_by(TeamEvent.id)
    )
    return list(await s.scalars(stmt))


async def _live(s, part, system: str) -> list[TeamEvent]:
    return [e for e in await _system(s, part, system) if e.cancelled_at is None]


async def test_newcomer_gets_registration_task_when_hack_has_none(session):
    cap, new = await make_user(session), await make_user(session)
    team = await make_team(session, cap)
    h = await _no_reg_hack(session)
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap])
    await copy_base_events(session, p, h)

    await join_team(session, cap, team, new, NOW)

    [te] = await _system(session, p, "reg")
    first = (await stages_of(session, h))[0]
    assert (te.title, te.kind, te.base_event_id, te.stage_id) == (
        REG_TASK,
        EventKind.personal,
        None,
        first.id,
    )
    assert te.action_url == h.registration_url
    assert te.due_at == REG_DUE
    assert {(REG_TASK, cap.id), (REG_TASK, new.id)} <= await _state_pairs(session, p)


async def test_existing_personal_registration_event_reused(session):
    cap, a, b = [await make_user(session) for _ in range(3)]
    team = await make_team(session, cap)
    h = await _hack(session)  # личный «Регистрация» до 10.11
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap])
    await copy_base_events(session, p, h)

    await join_team(session, cap, team, a, NOW)

    assert await _system(session, p, "reg") == []
    assert ("Регистрация", a.id) in await _state_pairs(session, p)

    # команда отменила унаследованный — признак смотрится по ивентам участия, не хака
    (await _by_title(session, p))["Регистрация"].cancelled_at = NOW
    await session.flush()
    await join_team(session, cap, team, b, NOW)
    [own] = await _system(session, p, "reg")
    assert (REG_TASK, b.id) in await _state_pairs(session, p)
    assert own.due_at == REG_DUE  # эффективный дедлайн — из ивента хака


async def test_hack_without_stages_skips_registration_task(session):
    cap, new = await make_user(session), await make_user(session)
    team = await make_team(session, cap)
    h = await make_pool_hack(session, stages=[], registration_closes_at=REG_DUE)
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap])
    other = await make_participation(
        session, team, await make_pool_hack(session, stages=[]), roster=[cap]
    )

    await join_team(session, cap, team, new, LATE)  # и поздний — без ask/add
    await participation.set_status(session, actor(cap), other.id, PartStatus.participating, NOW)

    assert await _roster(session, p) == {cap.id, new.id}
    for part in (p, other):
        events = select(TeamEvent).where(TeamEvent.participation_id == part.id)
        assert list(await session.scalars(events)) == []


async def test_late_newcomer_gets_ask_captain_and_captain_gets_add_task(session):
    cap = await make_user(session, display_name="Капитан")
    old = await make_user(session, display_name="Боря")
    new = await make_user(session, display_name="Алла")  # по имени первая — но не себе
    team = await make_team(session, cap, [old])
    h = await _hack(session)
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap, old])
    await copy_base_events(session, p, h)
    h2 = await _hack(session)  # капитан не в составе — «добавь» первому из состава
    p2 = await make_participation(session, team, h2, PartStatus.participating, roster=[old])
    await copy_base_events(session, p2, h2)

    await join_team(session, cap, team, new, LATE)

    [ask] = await _system(session, p, "ask")
    [add] = await _system(session, p, "add")
    first = (await stages_of(session, h))[0]
    assert (ask.title, ask.kind, ask.assignee_id, ask.subject_user_id) == (
        ASK_TASK,
        EventKind.team,
        new.id,
        new.id,
    )
    assert ask.due_at is None and ask.action_url == h.registration_url
    assert ask.stage_id == first.id
    assert add.title == "Добавить Алла в команду на платформе хакатона"
    assert (add.kind, add.assignee_id, add.subject_user_id, add.due_at) == (
        EventKind.team,
        cap.id,
        new.id,
        None,
    )
    pairs = await _state_pairs(session, p)
    assert {(ASK_TASK, new.id), (add.title, cap.id)} <= pairs
    [add2] = await _system(session, p2, "add")
    assert add2.assignee_id == old.id
    # синхронизация (R38) их не переназначает
    await participation.sync_states(session, p, LATE)
    await session.refresh(ask)
    await session.refresh(add)
    assert (ask.assignee_id, add.assignee_id) == (new.id, cap.id)


async def test_late_newcomer_has_no_registration_state(session):
    cap, ontime, late = [await make_user(session) for _ in range(3)]
    team = await make_team(session, cap)
    h = await _hack(session)
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap])
    await copy_base_events(session, p, h)

    await join_team(session, cap, team, ontime, NOW)
    await join_team(session, cap, team, late, LATE)
    await participation.sync_states(session, p, LATE)  # повторная синхронизация — то же

    pairs = await _state_pairs(session, p)
    assert {("Регистрация", cap.id), ("Регистрация", ontime.id)} <= pairs
    assert ("Регистрация", late.id) not in pairs
    assert (await participation.get_view(session, actor(late), p.id)).late_joiner is True
    assert (await participation.get_view(session, actor(ontime), p.id)).late_joiner is False
    assert (await participation.get_view(session, actor(cap), p.id)).late_joiner is False


async def test_late_newcomer_skips_undated_registration_task(session):
    # «участвуем» уже после дедлайна: своё дело регистрации без срока; поздний новичок его не
    # получает (порог — эффективный дедлайн хака), только «попроси капитана»
    cap, late = [await make_user(session) for _ in range(2)]
    team = await make_team(session, cap)
    h = await _no_reg_hack(session)
    p = await make_participation(session, team, h, roster=[cap])
    await copy_base_events(session, p, h)
    await participation.set_status(session, actor(cap), p.id, PartStatus.participating, LATE)
    [own] = await _system(session, p, "reg")
    assert own.due_at is None

    await join_team(session, cap, team, late, LATE)

    pairs = await _state_pairs(session, p)
    assert (REG_TASK, cap.id) in pairs
    assert (REG_TASK, late.id) not in pairs
    assert (ASK_TASK, late.id) in pairs


async def test_registration_tasks_idempotent(session):
    cap, a, b, c, d = [await make_user(session) for _ in range(5)]
    team = await make_team(session, cap)
    h = await _no_reg_hack(session)
    p = await make_participation(session, team, h, roster=[cap])
    await copy_base_events(session, p, h)
    for st in (PartStatus.participating, PartStatus.declined, PartStatus.participating):
        await participation.set_status(session, actor(cap), p.id, st, NOW)
    assert len(await _system(session, p, "reg")) == 1

    await join_team(session, cap, team, a, NOW)
    await join_team(session, cap, team, b, NOW)
    await join_team(session, cap, team, c, LATE)
    await join_team(session, cap, team, d, LATE)
    for st in (PartStatus.declined, PartStatus.participating):
        await participation.set_status(session, actor(cap), p.id, st, LATE)
    await participation.ensure_registration_tasks(session, p, LATE)
    await participation.ensure_registration_tasks(session, p, LATE, newcomer_id=c.id)

    assert len(await _system(session, p, "reg")) == 1
    pairs = await _state_pairs(session, p)
    assert {(REG_TASK, u.id) for u in (cap, a, b)} <= pairs
    for system in ("ask", "add"):
        tasks = await _system(session, p, system)
        assert sorted(e.subject_user_id for e in tasks) == sorted([c.id, d.id]), system


async def test_inherited_registration_cancels_own_task(session):
    sa = actor(await make_user(session), True)
    cap = await make_user(session)
    team = await make_team(session, cap)
    h = await _no_reg_hack(session)
    p = await make_participation(session, team, h, roster=[cap])
    await copy_base_events(session, p, h)
    await participation.set_status(session, actor(cap), p.id, PartStatus.participating, NOW)
    [own] = await _system(session, p, "reg")
    st1, st2 = await stages_of(session, h)
    [be] = await base_events_of(session, h)
    draft = HackathonDraft(
        title=h.title,
        registration_url=h.registration_url,
        starts_on="2026-11-01",
        ends_on="2026-11-20",
        stages=[
            StageDraft(
                id=st1.id,
                title="Отбор",
                events=[
                    EventDraft(id=be.id, title=be.title, kind=be.kind, due_at="2026-11-15"),
                    EventDraft(title="Регистрация участников", kind=EventKind.personal),
                ],
            ),
            StageDraft(id=st2.id, title="Финал"),
        ],
    )

    await pool.update(session, sa, h.id, draft, NOW)

    await session.refresh(own)
    assert own.cancelled_at == NOW
    pairs = await _state_pairs(session, p)
    assert ("Регистрация участников", cap.id) in pairs
    assert (REG_TASK, cap.id) not in pairs


async def test_roster_removal_does_not_reassign_ask_task(session):
    cap, new = await make_user(session), await make_user(session)
    team = await make_team(session, cap)
    h = await _hack(session)
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap])
    await copy_base_events(session, p, h)
    await join_team(session, cap, team, new, LATE)
    [ask] = await _system(session, p, "ask")
    [add] = await _system(session, p, "add")

    await participation.set_roster(session, actor(cap), p.id, [cap.id], now=LATE)

    await session.refresh(ask)
    await session.refresh(add)
    assert ask.cancelled_at == LATE and add.cancelled_at == LATE
    assert ask.assignee_id != cap.id  # R38 не отдал «попроси капитана» капитану
    pairs = await _state_pairs(session, p)
    assert (ASK_TASK, cap.id) not in pairs and (add.title, cap.id) not in pairs


async def test_participating_transition_ensures_registration_tasks(session):
    cap, m, late = [await make_user(session) for _ in range(3)]
    team = await make_team(session, cap, [m])
    h = await _no_reg_hack(session)
    p = await make_participation(session, team, h, roster=[cap, m])
    await copy_base_events(session, p, h)
    await join_team(session, cap, team, late, LATE)  # вступил, пока «рассматриваем»
    assert await _system(session, p, "reg") == [] and await _system(session, p, "ask") == []

    await participation.set_status(session, actor(cap), p.id, PartStatus.participating, NOW)

    [te] = await _system(session, p, "reg")
    assert te.due_at == REG_DUE
    pairs = await _state_pairs(session, p)
    assert {(REG_TASK, cap.id), (REG_TASK, m.id)} <= pairs
    [ask] = await _system(session, p, "ask")
    assert ask.subject_user_id == late.id and (ASK_TASK, late.id) in pairs

    # дедлайн уже прошёл — дело заводится без срока
    p2 = await make_participation(session, team, await _no_reg_hack(session), roster=[cap])
    await participation.set_status(session, actor(cap), p2.id, PartStatus.participating, LATE)
    [te2] = await _system(session, p2, "reg")
    assert te2.due_at is None


async def test_captain_is_never_a_late_newcomer(session):
    """Команда собрана уже после срока регистрации: капитан не «просит капитана» и не
    «добавляет себя», личное дело регистрации у него есть; поздний — только участник."""
    cap = await make_user(session, display_name="Капитан")
    m = await make_user(session, display_name="Боря")
    team = await make_team(session, cap, [m])
    for tm in await session.scalars(select(TeamMember).where(TeamMember.team_id == team.id)):
        tm.joined_at = LATE
    await session.flush()
    h = await _no_reg_hack(session)
    p = await make_participation(session, team, h, roster=[cap, m])
    await copy_base_events(session, p, h)

    await participation.set_status(session, actor(cap), p.id, PartStatus.participating, NOW)

    [ask] = await _system(session, p, "ask")
    [add] = await _system(session, p, "add")
    assert (ask.subject_user_id, ask.assignee_id) == (m.id, m.id)
    assert (add.subject_user_id, add.assignee_id) == (m.id, cap.id)
    pairs = await _state_pairs(session, p)
    assert (REG_TASK, cap.id) in pairs and (REG_TASK, m.id) not in pairs
    assert (await participation.get_view(session, actor(cap), p.id)).late_joiner is False
    assert (await participation.get_view(session, actor(m), p.id)).late_joiner is True
