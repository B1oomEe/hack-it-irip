"""Контракт hackit.domain.calendar (Task 6): хаки и дела пользователя по его командам."""

from datetime import UTC, date, datetime

import pytest

from hackit.domain import calendar
from hackit.domain.errors import Invalid
from hackit.domain.types import (
    CalendarEvent,
    CalendarHack,
    CalendarStage,
    CalendarTeam,
    EventKind,
    PartStatus,
)
from tests.factories import (
    actor,
    make_participation,
    make_pool_hack,
    make_team,
    make_team_event,
    make_user,
    stages_of,
)
from tests.helpers import msk

NOV_START, NOV_END = date(2026, 11, 1), date(2026, 11, 30)


async def _hack(s, title, starts_on, ends_on, stages=None):
    return await make_pool_hack(
        s,
        title=title,
        starts_on=starts_on,
        ends_on=ends_on,
        stages=stages or [{"title": "Основной этап"}],
    )


async def test_calendar_returns_team_hacks_and_events(session):
    me, mate = await make_user(session), await make_user(session)
    team = await make_team(session, me, [mate])
    team.color = 4
    h = await _hack(
        session,
        "Цифровой прорыв",
        date(2026, 11, 5),
        date(2026, 11, 7),
        stages=[
            {"title": "Отбор", "starts_on": date(2026, 11, 5), "ends_on": date(2026, 11, 6)},
            {"title": "Финал", "starts_on": date(2026, 11, 7), "ends_on": date(2026, 11, 7)},
        ],
    )
    p = await make_participation(session, team, h, PartStatus.participating)
    otbor, _ = await stages_of(session, h)
    ev = await make_team_event(
        session,
        p,
        stage=otbor,
        title="Загрузить решение",
        kind=EventKind.team,
        opens_at=msk(2026, 11, 5, 10),
        due_at=msk(2026, 11, 6, 18),
        action_url="https://example.com/upload",
    )
    # срок вне диапазона и событие без срока — не попадают
    await make_team_event(session, p, stage=otbor, title="Потом", due_at=msk(2026, 12, 2, 12))
    await make_team_event(session, p, stage=otbor, title="Без срока")
    # хак вне диапазона без событий в нём — не попадает
    later = await _hack(session, "Декабрь", date(2026, 12, 10), date(2026, 12, 12))
    await make_participation(session, team, later, PartStatus.participating)

    view = await calendar.my_calendar(session, actor(me), NOV_START, NOV_END)

    assert view.teams == [CalendarTeam(id=team.id, name=team.name, color=4)]
    assert view.hacks == [
        CalendarHack(
            participation_id=p.id,
            team_id=team.id,
            hack_id=h.id,
            title="Цифровой прорыв",
            status=PartStatus.participating,
            starts_on=date(2026, 11, 5),
            ends_on=date(2026, 11, 7),
            stages=[
                CalendarStage(
                    title="Отбор", starts_on=date(2026, 11, 5), ends_on=date(2026, 11, 6)
                ),
                CalendarStage(
                    title="Финал", starts_on=date(2026, 11, 7), ends_on=date(2026, 11, 7)
                ),
            ],
        )
    ]
    assert view.events == [
        CalendarEvent(
            team_event_id=ev.id,
            participation_id=p.id,
            team_id=team.id,
            title="Загрузить решение",
            kind=EventKind.team,
            opens_at=msk(2026, 11, 5, 10),
            due_at=msk(2026, 11, 6, 18),
            action_url="https://example.com/upload",
        )
    ]


async def test_calendar_excludes_declined_and_foreign_teams(session):
    me, other = await make_user(session), await make_user(session)
    mine = await make_team(session, me)
    foreign = await make_team(session, other)
    h1 = await _hack(session, "Рассматриваем", date(2026, 11, 10), date(2026, 11, 11))
    h2 = await _hack(session, "Отказались", date(2026, 11, 12), date(2026, 11, 13))
    h3 = await _hack(session, "Чужой", date(2026, 11, 14), date(2026, 11, 15))
    considering = await make_participation(session, mine, h1, PartStatus.considering)
    declined = await make_participation(session, mine, h2, PartStatus.declined)
    alien = await make_participation(session, foreign, h3, PartStatus.participating)
    for p, hack in ((declined, h2), (alien, h3)):
        (st,) = await stages_of(session, hack)
        await make_team_event(session, p, stage=st, due_at=msk(2026, 11, 12, 12))

    view = await calendar.my_calendar(session, actor(me), NOV_START, NOV_END)

    assert [t.id for t in view.teams] == [mine.id]
    assert [x.participation_id for x in view.hacks] == [considering.id]
    assert view.events == []


async def test_calendar_all_taken_statuses_and_superadmin_only_own(session):
    me, other = await make_user(session), await make_user(session)
    mine = await make_team(session, me)
    foreign = await make_team(session, other)
    parts = []
    for i, status in enumerate(
        (PartStatus.considering, PartStatus.proposed, PartStatus.participating, PartStatus.finished)
    ):
        h = await _hack(session, f"Хак {i}", date(2026, 11, 2 + i), date(2026, 11, 2 + i))
        parts.append(await make_participation(session, mine, h, status))
    alien_hack = await _hack(session, "Чужой", date(2026, 11, 3), date(2026, 11, 3))
    await make_participation(session, foreign, alien_hack, PartStatus.participating)

    # суперадмин видит только свои команды
    view = await calendar.my_calendar(session, actor(me, superadmin=True), NOV_START, NOV_END)

    assert [x.participation_id for x in view.hacks] == [p.id for p in parts]
    assert [x.status for x in view.hacks] == [p.status for p in parts]


async def test_calendar_hack_without_end_is_one_day(session):
    me = await make_user(session)
    team = await make_team(session, me)
    on_start = await _hack(session, "Однодневный", date(2026, 11, 30), None)
    before = await _hack(session, "Вчерашний", date(2026, 10, 31), None)
    p = await make_participation(session, team, on_start)
    await make_participation(session, team, before)

    view = await calendar.my_calendar(session, actor(me), NOV_START, NOV_END)

    assert [(x.participation_id, x.ends_on) for x in view.hacks] == [(p.id, None)]


async def test_calendar_long_hack_overlapping_range(session):
    me = await make_user(session)
    team = await make_team(session, me)
    h = await _hack(session, "Длинный", date(2026, 10, 20), date(2026, 11, 1))
    p = await make_participation(session, team, h)

    view = await calendar.my_calendar(session, actor(me), NOV_START, NOV_END)

    assert [x.participation_id for x in view.hacks] == [p.id]


async def test_calendar_includes_hack_of_event_outside_hack_dates(session):
    me = await make_user(session)
    team = await make_team(session, me)
    dec = await _hack(session, "Декабрьский", date(2026, 12, 10), date(2026, 12, 12))
    undated = await _hack(session, "Без дат", None, None)
    p_dec = await make_participation(session, team, dec, PartStatus.participating)
    p_undated = await make_participation(session, team, undated)
    (st_dec,) = await stages_of(session, dec)
    (st_und,) = await stages_of(session, undated)
    reg = await make_team_event(
        session, p_dec, stage=st_dec, title="Регистрация", due_at=msk(2026, 11, 20, 23, 59)
    )
    other = await make_team_event(session, p_undated, stage=st_und, due_at=msk(2026, 11, 3, 9))

    view = await calendar.my_calendar(session, actor(me), NOV_START, NOV_END)

    by_part = {x.participation_id: x for x in view.hacks}
    assert set(by_part) == {p_dec.id, p_undated.id}
    # даты хака настоящие — сетка рисует его по ним (или не рисует вовсе)
    assert (by_part[p_dec.id].starts_on, by_part[p_dec.id].ends_on) == (
        date(2026, 12, 10),
        date(2026, 12, 12),
    )
    assert (by_part[p_undated.id].starts_on, by_part[p_undated.id].ends_on) == (None, None)
    assert [e.team_event_id for e in view.events] == [other.id, reg.id]


async def test_calendar_event_range_bounds_are_msk_days(session):
    me = await make_user(session)
    team = await make_team(session, me)
    h = await _hack(session, "Хак", date(2026, 11, 10), date(2026, 11, 11))
    p = await make_participation(session, team, h)
    (st,) = await stages_of(session, h)
    first = await make_team_event(session, p, stage=st, due_at=msk(2026, 11, 1, 0, 0))
    last = await make_team_event(session, p, stage=st, due_at=msk(2026, 11, 30, 23, 59))
    # 31 октября 23:59 МСК и 1 декабря 00:00 МСК — мимо; 30 ноября 21:30 UTC = 1 декабря МСК
    await make_team_event(session, p, stage=st, due_at=msk(2026, 10, 31, 23, 59))
    await make_team_event(session, p, stage=st, due_at=msk(2026, 12, 1, 0, 0))
    await make_team_event(session, p, stage=st, due_at=datetime(2026, 11, 30, 21, 30, tzinfo=UTC))

    view = await calendar.my_calendar(session, actor(me), NOV_START, NOV_END)

    assert [e.team_event_id for e in view.events] == [first.id, last.id]


async def test_calendar_skips_cancelled_events(session):
    me = await make_user(session)
    team = await make_team(session, me)
    h = await _hack(session, "Хак", date(2026, 11, 10), date(2026, 11, 11))
    p = await make_participation(session, team, h, PartStatus.participating)
    (st,) = await stages_of(session, h)
    alive = await make_team_event(session, p, stage=st, due_at=msk(2026, 11, 9, 18))
    await make_team_event(
        session, p, stage=st, due_at=msk(2026, 11, 9, 19), cancelled_at=msk(2026, 11, 1)
    )

    view = await calendar.my_calendar(session, actor(me), NOV_START, NOV_END)

    assert [e.team_event_id for e in view.events] == [alive.id]


async def test_calendar_without_teams_is_empty(session):
    me = await make_user(session)

    view = await calendar.my_calendar(session, actor(me), NOV_START, NOV_END)

    assert (view.teams, view.hacks, view.events) == ([], [], [])


async def test_calendar_range_too_long_invalid(session):
    me = await make_user(session)
    # 62 дня — можно, 63 — уже нет; конец раньше начала — нельзя
    await calendar.my_calendar(session, actor(me), date(2026, 11, 1), date(2027, 1, 2))
    with pytest.raises(Invalid):
        await calendar.my_calendar(session, actor(me), date(2026, 11, 1), date(2027, 1, 3))
    with pytest.raises(Invalid):
        await calendar.my_calendar(session, actor(me), date(2026, 11, 2), date(2026, 11, 1))
