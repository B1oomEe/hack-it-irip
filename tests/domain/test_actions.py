"""Контракт hackit.domain.actions (Task 12)."""

from datetime import UTC, datetime

import pytest

from hackit.domain import actions
from hackit.domain.errors import Forbidden
from hackit.domain.types import EventKind, MyAction, PartStatus
from tests.factories import (
    actor,
    copy_base_events,
    make_participation,
    make_pool_hack,
    make_state,
    make_team,
    make_user,
)
from tests.helpers import msk

NOW = msk(2026, 11, 5, 14, 0)


async def _setup(s):
    """Команда (капитан + m1 + m2) участвует; ивенты: личная регистрация, командная загрузка
    с ответственным m1."""
    cap, m1, m2 = [await make_user(s) for _ in range(3)]
    team = await make_team(s, cap, [m1, m2])
    h = await make_pool_hack(
        s,
        title="Цифровой прорыв",
        stages=[
            {
                "title": "Отбор",
                "events": [
                    {
                        "title": "Регистрация",
                        "kind": EventKind.personal,
                        "due_at": msk(2026, 11, 12),
                    },
                    {"title": "Загрузить решение", "kind": EventKind.team},
                ],
            }
        ],
    )
    p = await make_participation(
        s, team, h, PartStatus.participating, roster=[cap, m1, m2], participating_since=NOW
    )
    reg, upload = await copy_base_events(s, p, h)
    upload.assignee_id = m1.id
    await s.flush()
    return cap, m1, m2, reg, upload


async def test_snooze_before_20_until_20_same_day(session):
    _, m1, m2, reg, _ = await _setup(session)
    st = await make_state(session, reg, m1)
    with pytest.raises(Forbidden):
        await actions.snooze(session, actor(m2), st.id, NOW)

    until = await actions.snooze(session, actor(m1), st.id, msk(2026, 11, 5, 14, 0))
    assert until == msk(2026, 11, 5, 20, 0)
    await session.refresh(st)
    assert st.snoozed_until == until

    # время приходит в UTC: 11:00 UTC = 14:00 МСК
    until = await actions.snooze(
        session, actor(m1), st.id, datetime(2026, 11, 5, 11, 0, tzinfo=UTC)
    )
    assert until == msk(2026, 11, 5, 20, 0)


async def test_snooze_after_20_until_9_next_day(session):
    _, m1, _, reg, _ = await _setup(session)
    st = await make_state(session, reg, m1)
    assert await actions.snooze(session, actor(m1), st.id, msk(2026, 11, 5, 21, 0)) == msk(
        2026, 11, 6, 9, 0
    )
    assert await actions.snooze(session, actor(m1), st.id, msk(2026, 11, 5, 20, 0)) == msk(
        2026, 11, 6, 9, 0
    )
    # 21:00 МСК = 18:00 UTC (дата по МСК, не по UTC)
    utc = datetime(2026, 11, 30, 18, 0, tzinfo=UTC)
    assert await actions.snooze(session, actor(m1), st.id, utc) == msk(2026, 12, 1, 9, 0)
    await session.refresh(st)
    assert st.snoozed_until == msk(2026, 12, 1, 9, 0)


async def test_personal_done_only_by_owner(session):
    cap, m1, m2, reg, _ = await _setup(session)
    st = await make_state(session, reg, m1)
    for other in (m2, cap):
        with pytest.raises(Forbidden):
            await actions.mark_done(session, actor(other), st.id, NOW)

    res = await actions.mark_done(session, actor(m1), st.id, NOW)
    assert res.id == st.id
    await session.refresh(st)
    assert (st.done_at, st.done_by) == (NOW, m1.id)

    with pytest.raises(Forbidden):
        await actions.undo(session, actor(m2), st.id)
    await actions.undo(session, actor(m1), st.id)
    await session.refresh(st)
    assert (st.done_at, st.done_by) == (None, None)


async def test_team_done_by_assignee_or_captain(session):
    cap, m1, m2, _, upload = await _setup(session)
    st = await make_state(session, upload, m1)
    with pytest.raises(Forbidden):
        await actions.mark_done(session, actor(m2), st.id, NOW)

    await actions.mark_done(session, actor(m1), st.id, NOW)
    await session.refresh(st)
    assert (st.done_at, st.done_by) == (NOW, m1.id)

    await actions.undo(session, actor(cap), st.id)
    await session.refresh(st)
    assert st.done_at is None

    later = msk(2026, 11, 5, 15, 0)
    await actions.mark_done(session, actor(cap), st.id, later)
    await session.refresh(st)
    assert (st.done_at, st.done_by) == (later, cap.id)


async def test_my_actions_hides_not_yet_open_and_cancelled(session):
    me, other = await make_user(session), await make_user(session)
    team_a = await make_team(session, me, [other])
    team_b = await make_team(session, await make_user(session), [me])
    personal = EventKind.personal
    h1 = await make_pool_hack(
        session,
        title="Цифровой прорыв",
        stages=[
            {
                "title": "Отбор",
                "events": [
                    {
                        "title": "Регистрация",
                        "kind": personal,
                        "due_at": msk(2026, 11, 12, 23, 59),
                        "action_url": "https://x.ru/reg",
                    },
                    {"title": "Без дедлайна", "kind": personal},
                    {
                        "title": "Ещё не открыто",
                        "kind": personal,
                        "opens_at": msk(2026, 11, 20),
                        "due_at": msk(2026, 11, 25),
                    },
                    {
                        "title": "Уже открыто",
                        "kind": personal,
                        "opens_at": msk(2026, 11, 1),
                        "due_at": msk(2026, 11, 9),
                    },
                    {"title": "Отменено", "kind": personal, "due_at": msk(2026, 11, 7)},
                    {"title": "Сделано", "kind": personal, "due_at": msk(2026, 11, 6)},
                ],
            }
        ],
    )
    h2 = await make_pool_hack(
        session,
        title="Лидеры цифры",
        stages=[
            {
                "title": "Отбор",
                "events": [{"title": "Анкета", "kind": personal, "due_at": msk(2026, 11, 8)}],
            }
        ],
    )
    h3 = await make_pool_hack(
        session,
        title="Хак прошлый",
        stages=[
            {
                "title": "После итогов",
                "is_post_results": True,
                "events": [{"title": "Скачать сертификат", "kind": personal}],
            }
        ],
    )
    p1 = await make_participation(session, team_a, h1, PartStatus.participating, roster=[me, other])
    p2 = await make_participation(session, team_b, h2, PartStatus.participating, roster=[me])
    p3 = await make_participation(session, team_a, h3, PartStatus.finished, roster=[me])
    ev1 = {te.title: te for te in await copy_base_events(session, p1, h1)}
    [anketa] = await copy_base_events(session, p2, h2)
    [cert] = await copy_base_events(session, p3, h3)
    ev1["Отменено"].cancelled_at = msk(2026, 11, 2)
    await session.flush()

    s_reg = await make_state(session, ev1["Регистрация"], me)
    s_nodue = await make_state(session, ev1["Без дедлайна"], me)
    await make_state(session, ev1["Ещё не открыто"], me)
    s_open = await make_state(session, ev1["Уже открыто"], me)
    await make_state(session, ev1["Отменено"], me)
    await make_state(session, ev1["Сделано"], me, done_at=msk(2026, 11, 4), done_by=me)
    await make_state(session, ev1["Регистрация"], other)
    s_anketa = await make_state(session, anketa, me)
    s_cert = await make_state(session, cert, me)

    res = await actions.my_actions(session, actor(me), NOW)

    assert [a.state_id for a in res] == [
        s_anketa.id,  # 8 ноя
        s_open.id,  # 9 ноя
        s_reg.id,  # 12 ноя
        s_nodue.id,  # без дедлайна — в конце, по state_id
        s_cert.id,
    ]
    assert res[2] == MyAction(
        state_id=s_reg.id,
        participation_id=p1.id,
        team_name=team_a.name,
        hack_title="Цифровой прорыв",
        event_title="Регистрация",
        kind=EventKind.personal,
        due_at=msk(2026, 11, 12, 23, 59),
        action_url="https://x.ru/reg",
        snoozed_until=None,
    )
    assert res[0].team_name == team_b.name


async def test_my_actions_finished_only_post_results_events(session):
    me = await make_user(session)
    team = await make_team(session, me)
    personal = EventKind.personal
    h = await make_pool_hack(
        session,
        title="Хак прошлый",
        stages=[
            {"title": "Отбор", "events": [{"title": "Старая задача", "kind": personal}]},
            {
                "title": "После итогов",
                "is_post_results": True,
                "events": [{"title": "Скачать сертификат", "kind": personal}],
            },
        ],
    )
    p = await make_participation(session, team, h, PartStatus.finished, roster=[me])
    events = {te.title: te for te in await copy_base_events(session, p, h)}
    await make_state(session, events["Старая задача"], me)
    cert = await make_state(session, events["Скачать сертификат"], me)

    res = await actions.my_actions(session, actor(me), NOW)
    assert [a.state_id for a in res] == [cert.id]
