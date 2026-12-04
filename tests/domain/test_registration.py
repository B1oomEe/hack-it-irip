"""Эффективный дедлайн регистрации (`domain.registration`)."""

from datetime import UTC, date, datetime, timedelta

import pytest

from hackit.db.models import BaseEvent, Hackathon, ReviewBrief
from hackit.domain import registration
from hackit.domain.types import BriefStatus, EventKind, HackathonDraft
from tests.factories import make_pool_hack
from tests.helpers import msk


async def _brief(session, hack: Hackathon, reg: str | None, status=BriefStatus.ready) -> None:
    session.add(
        ReviewBrief(hackathon_id=hack.id, status=status, data={"registration_closes_at": reg})
    )
    await session.flush()


def _reg_stage(due_at: datetime | None) -> list[dict]:
    return [{"title": "Отбор", "events": [{"title": "Регистрация", "due_at": due_at}]}]


async def test_hack_field_beats_event_and_brief(session):
    h = await make_pool_hack(
        session,
        registration_closes_at=msk(2026, 12, 3, 12),
        stages=_reg_stage(msk(2026, 12, 1, 23, 59)),
    )
    await _brief(session, h, "2026-11-30")
    dl = (await registration.deadlines(session, [h]))[h.id]
    assert dl == registration.Deadline(msk(2026, 12, 3, 12), "hack")


async def test_event_beats_brief(session):
    h = await make_pool_hack(
        session,
        starts_on=date(2026, 12, 10),
        stages=[
            {
                "title": "Отбор",
                "events": [
                    {"title": "Закрытие РЕГИСТРАЦИИ", "due_at": msk(2026, 12, 4, 18)},
                    {"title": "Регистрация команд", "due_at": msk(2026, 12, 1, 23, 59)},
                    {"title": "Регистрация без срока", "due_at": None},
                    {"title": "Подать заявку", "due_at": msk(2026, 11, 20)},
                ],
            }
        ],
    )
    await _brief(session, h, "2026-12-05")
    dl = (await registration.deadlines(session, [h]))[h.id]
    assert dl == registration.Deadline(msk(2026, 12, 1, 23, 59), "event")


async def test_brief_beats_start(session):
    h = await make_pool_hack(session, starts_on=date(2026, 12, 5), stages=_reg_stage(None))
    await _brief(session, h, "2026-12-02")
    dl = (await registration.deadlines(session, [h]))[h.id]
    assert dl == registration.Deadline(msk(2026, 12, 2, 23, 59), "brief")


async def test_brief_not_ready_ignored(session):
    h = await make_pool_hack(session, starts_on=date(2026, 12, 5), stages=[{"title": "Э"}])
    await _brief(session, h, "2026-12-02", status=BriefStatus.pending)
    dl = (await registration.deadlines(session, [h]))[h.id]
    assert dl == registration.Deadline(msk(2026, 12, 5, 23, 59), "start")


async def test_start_fallback_is_end_of_day(session):
    h = await make_pool_hack(session, starts_on=date(2026, 12, 5), stages=[{"title": "Э"}])
    assert (await registration.deadlines(session, [h]))[h.id] == registration.Deadline(
        msk(2026, 12, 5, 23, 59), "start"
    )


async def test_deadline_none_without_any_date(session):
    h = await make_pool_hack(session, stages=[{"title": "Э"}])
    await _brief(session, h, None)
    assert (await registration.deadlines(session, [h]))[h.id] is None


async def test_deadlines_batch_keeps_each_hack_apart(session):
    a = await make_pool_hack(session, stages=_reg_stage(msk(2026, 12, 1, 23, 59)))
    b = await make_pool_hack(session, starts_on=date(2026, 12, 5), stages=[{"title": "Э"}])
    c = await make_pool_hack(session, stages=[{"title": "Э"}])
    await _brief(session, c, "2026-12-02")
    got = await registration.deadlines(session, [a, b, c])
    assert got == {
        a.id: registration.Deadline(msk(2026, 12, 1, 23, 59), "event"),
        b.id: registration.Deadline(msk(2026, 12, 5, 23, 59), "start"),
        c.id: registration.Deadline(msk(2026, 12, 2, 23, 59), "brief"),
    }
    assert await registration.deadlines(session, []) == {}


async def test_deadline_from_db_is_msk(session):
    h = await make_pool_hack(
        session, registration_closes_at=datetime(2026, 12, 3, 9, tzinfo=UTC), stages=[]
    )
    await session.refresh(h)
    assert h.registration_closes_at.utcoffset() == timedelta(0)  # asyncpg отдаёт UTC
    dl = (await registration.deadlines(session, [h]))[h.id]
    assert dl == registration.Deadline(msk(2026, 12, 3, 12), "hack")
    assert dl.at.utcoffset() == timedelta(hours=3)


def test_effective_deadline_event_in_msk():
    h = Hackathon(title="Х")
    due = datetime(2026, 12, 1, tzinfo=UTC)
    ev = BaseEvent(title="Регистрация", kind=EventKind.team, due_at=due)
    dl = registration.effective_deadline(h, [ev], None)
    assert dl == registration.Deadline(msk(2026, 12, 1, 3), "event")
    assert dl.at.utcoffset() == timedelta(hours=3)


def test_unparseable_brief_date_skipped():
    h = Hackathon(title="Х", starts_on=date(2026, 12, 5))
    assert registration.effective_deadline(h, [], "скоро") == registration.Deadline(
        msk(2026, 12, 5, 23, 59), "start"
    )
    assert registration.effective_deadline(Hackathon(title="Х"), [], "скоро") is None


def _draft(**kw) -> HackathonDraft:
    kw.setdefault("title", "Хак")
    kw.setdefault("starts_on", "2026-12-05")
    kw.setdefault("ends_on", "2026-12-06")
    return HackathonDraft(**kw)


def _draft_stages(due_at: str | None) -> list[dict]:
    return [
        {
            "title": "Отбор",
            "events": [
                {"title": "Подать заявку", "kind": "team", "due_at": "2026-11-20"},
                {"title": "Регистрация команд", "kind": "team", "due_at": due_at},
            ],
        }
    ]


def test_draft_deadline_order():
    d = _draft(registration_closes_at="2026-12-03T12:00", stages=_draft_stages("2026-12-01"))
    assert registration.draft_deadline(d) == msk(2026, 12, 3, 12)
    d = _draft(stages=_draft_stages("2026-12-01T18:00"))
    assert registration.draft_deadline(d) == msk(2026, 12, 1, 18)
    d = _draft(stages=_draft_stages(None))
    assert registration.draft_deadline(d) == msk(2026, 12, 5, 23, 59)
    at = registration.draft_deadline(d)
    assert at is not None and at.utcoffset() == timedelta(hours=3)
    assert registration.draft_deadline(_draft(starts_on="", ends_on="")) is None


def test_draft_deadline_skips_unparseable_event_date():
    d = _draft(stages=_draft_stages("скоро"))
    assert registration.draft_deadline(d) == msk(2026, 12, 5, 23, 59)


def test_draft_deadline_never_raises():
    d = _draft(starts_on="на днях", ends_on="", stages=_draft_stages("скоро"))
    d.registration_closes_at = "когда-нибудь"  # присвоено после валидации
    assert registration.draft_deadline(d) is None


def test_is_closed():
    now = msk(2026, 12, 1, 12)
    assert registration.is_closed(msk(2026, 12, 1, 11, 59), now)
    assert not registration.is_closed(now, now)
    assert not registration.is_closed(msk(2026, 12, 2), now)
    assert not registration.is_closed(None, now)


# --- ссылка на регистрацию ---


@pytest.mark.parametrize(
    ("url", "ok"),
    [
        ("https://challenge.mgimo.ai/", True),
        ("https://forms.yandex.ru/u/6ad8536bc45c07439f3c7b7b/", True),
        ("https://xn----7sbomcaxjidfroak6e.xn--p1ai/robot/", True),
        ("https://иикузница.рф/", True),
        ("", False),
        (None, False),
        ("challenge.mgimo.ai", False),  # без схемы — не ссылка
        ("mailto:org@example.org", False),
        ("https://hackrus.ru/137401", False),  # нераскрытый редирект
        ("https://www.hackrus.ru/137401", False),
        ("https://hacklist.ru/itevents/hack-and-change-2026/", False),
        ("https://www.xn--80aa3anexr8c.xn--p1acf/tpost/x", False),
        ("https://хакатоны.рус/tpost/x", False),  # тот же хост кириллицей
        ("https://хакрус.рус/x", False),
        ("https://t.me/hackathons/939", False),
        ("https://clck.ru/3WPjPu", False),
        ("https://nothacklist.ru/", True),  # не поддомен
    ],
)
def test_has_registration(url, ok):
    assert registration.has_registration(url) is ok
