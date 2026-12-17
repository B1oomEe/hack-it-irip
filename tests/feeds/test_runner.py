from datetime import date
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from gigachat.exceptions import RateLimitError
from sqlalchemy import delete, func, select

from hackit.ai.fake import FakeLLM
from hackit.ai.gigachat import GigaChatLLM
from hackit.db.models import FeedFailure, Hackathon
from hackit.db.models import FeedItem as FeedRow
from hackit.domain.pool import normalize_url
from hackit.domain.types import AIDraft, EventType, HackStatus
from hackit.feeds import runner
from hackit.feeds.base import FeedItem
from hackit.feeds.runner import run_feeds
from hackit.importer import extract
from hackit.importer.extract import Checked, NotActionable
from hackit.importer.fetch import ImportFailed, Page
from tests.ai.test_providers import _giga_resp, _s
from tests.factories import make_pool_hack, make_user
from tests.helpers import SessionMakerSpy, msk


class StubFeed:
    def __init__(self, name, items=None, error=None):
        self.name = name
        self._items = items or []
        self._error = error

    async def fetch(self):
        if self._error:
            raise self._error
        return self._items


def _item(n: int, source="stub") -> FeedItem:
    return FeedItem(source, f"https://hack.example.org/e{n}", f"Хак {n}", date(2026, 12, n))


@pytest.fixture
def sm(session) -> SessionMakerSpy:
    return SessionMakerSpy(session)


@pytest.fixture
def fake_extract(monkeypatch, sm):
    calls: list[str] = []

    async def _extract(url, llm, *, strict):
        assert sm.open == 0, "extract внутри открытой сессии/транзакции"
        assert strict, "ленты разбирают строго"
        calls.append(url)
        if url.endswith("/bad"):
            raise RuntimeError("страница не открылась")
        return Checked(_ai(title=f"Draft {url[-2:]}"))

    monkeypatch.setattr(runner, "extract_checked", _extract)
    return calls


def _ai(**kw) -> AIDraft:
    base = dict(
        title="Хак",
        starts_on="2026-12-05",
        ends_on="2026-12-06",
        event_type=EventType.hackathon,
        team_participation=True,
    )
    return AIDraft(**{**base, **kw})


async def test_new_items_submitted_to_review(session, sm, fake_extract):
    su = await make_user(session)
    await session.commit()
    n = await run_feeds(
        sm, [StubFeed("a", [_item(1), _item(2)])], FakeLLM([]), msk(2026, 10, 29, 12), su.id
    )
    assert n == 2
    hacks = list(await session.scalars(select(Hackathon).order_by(Hackathon.id)))
    assert [h.status for h in hacks] == [HackStatus.review] * 2
    assert {h.submitted_by for h in hacks} == {su.id}
    rows = list(await session.scalars(select(FeedRow)))
    assert {r.url for r in rows} == {_item(1).url, _item(2).url}
    assert {r.hackathon_id for r in rows} == {h.id for h in hacks}
    assert {normalize_url(h.source_url) for h in hacks} == {_item(1).url, _item(2).url}


async def test_seen_items_skipped(session, sm, fake_extract):
    su = await make_user(session)
    session.add(FeedRow(source="stub", url=_item(1).url, title="Хак 1"))
    await session.commit()
    n = await run_feeds(
        sm, [StubFeed("a", [_item(1), _item(2)])], FakeLLM([]), msk(2026, 10, 29, 12), su.id
    )
    assert n == 1
    assert fake_extract == [_item(2).url]


async def test_one_feed_error_does_not_stop_others(session, sm, fake_extract):
    su = await make_user(session)
    await session.commit()
    bad = FeedItem("b", "https://hack.example.org/bad", "Плохой", None)
    feeds = [
        StubFeed("broken", error=RuntimeError("лента лежит")),
        StubFeed("b", [bad, _item(3, "b")]),
    ]
    n = await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 10, 29, 12), su.id)
    assert n == 1
    rows = list(await session.scalars(select(FeedRow)))
    assert [r.url for r in rows] == [_item(3).url]  # упавшая запись повторится в след. проход


async def test_conflict_recorded_without_rerun(session, sm, fake_extract):
    su_id = (await make_user(session)).id  # rollback в Conflict-ветке экспайрит объекты
    await session.commit()
    feeds = [StubFeed("a", [_item(1)])]
    assert await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 10, 29, 12), su_id) == 1
    hack_id = await session.scalar(select(Hackathon.id))
    await session.execute(delete(FeedRow))  # лента "забыла" запись, хак остался в ревью
    await session.commit()
    n = await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 10, 29, 13), su_id)
    assert n == 0
    row = await session.scalar(select(FeedRow))
    assert row.url == _item(1).url and row.hackathon_id == hack_id
    assert await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 10, 29, 14), su_id) == 0
    assert fake_extract == [_item(1).url, _item(1).url]  # третий проход extract не зовёт


async def test_each_item_committed_separately(session, sm, fake_extract, monkeypatch):
    """Сбой записи (например, в submit) не откатывает уже поданные: коммит на запись."""
    su = await make_user(session)
    await session.commit()
    real_submit = runner.submit

    async def flaky_submit(s, actor, draft, url, now, **kw):
        if url.endswith("e2"):
            await real_submit(s, actor, draft, url, now, **kw)  # частично записал…
            raise RuntimeError("БД отвалилась")  # …и упал до коммита
        return await real_submit(s, actor, draft, url, now, **kw)

    monkeypatch.setattr(runner, "submit", flaky_submit)
    feeds = [StubFeed("a", [_item(1), _item(2), _item(3)])]
    assert await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 10, 29, 12), su.id) == 2
    rows = list(await session.scalars(select(FeedRow).order_by(FeedRow.id)))
    assert [r.url for r in rows] == [_item(1).url, _item(3).url]
    hacks = list(await session.scalars(select(Hackathon)))
    assert {normalize_url(h.source_url) for h in hacks} == {_item(1).url, _item(3).url}
    assert sm.open == 0


# --- ленты: прошедшие, лимит за проход, упорно падающие записи ---


async def test_past_items_dropped(session, sm, fake_extract):
    su = await make_user(session)
    await session.commit()
    old = FeedItem("a", "https://hack.example.org/old", "Старый", date(2026, 10, 28))
    today = FeedItem("a", "https://hack.example.org/today", "Сегодня", date(2026, 10, 29))
    n = await run_feeds(
        sm, [StubFeed("a", [old, today])], FakeLLM([]), msk(2026, 10, 29, 12), su.id
    )
    assert n == 1
    assert fake_extract == [today.url]
    assert await session.scalar(select(FeedRow).where(FeedRow.url == old.url)) is None


async def test_new_items_capped_per_run(session, sm, fake_extract):
    su = await make_user(session)
    await session.commit()
    items = [_item(n) for n in range(1, 13)]
    feeds = [StubFeed("a", items)]
    assert await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 10, 29, 12), su.id) == 10
    assert len(fake_extract) == runner.MAX_NEW_PER_RUN == 10
    assert await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 10, 29, 18), su.id) == 2
    assert len(fake_extract) == 12


async def test_item_failing_three_times_stops_retrying(session, sm, fake_extract):
    su = await make_user(session)
    await session.commit()
    bad = FeedItem("b", "https://hack.example.org/bad", "Плохой", None)
    feeds = [StubFeed("b", [bad])]
    for hour in (12, 13):
        assert await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 10, 29, hour), su.id) == 0
        assert await session.scalar(select(FeedRow).where(FeedRow.url == bad.url)) is None
    assert await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 10, 29, 14), su.id) == 0
    row = await session.scalar(select(FeedRow).where(FeedRow.url == bad.url))
    assert row is not None and row.hackathon_id is None
    await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 10, 29, 15), su.id)
    assert fake_extract == [bad.url] * 3


async def test_feed_skips_draft_with_closed_registration(session, sm, monkeypatch):
    """Регистрация по черновику уже закрыта → в каталог не подаём, запись запоминаем."""
    su = await make_user(session)
    await session.commit()
    calls: list[str] = []

    async def _extract(url, llm, *, strict):
        calls.append(url)
        return Checked(_ai(title="Поздно", registration_closes_at="2026-11-01T10:00"))

    async def no_submit(*_a, **_kw):
        raise AssertionError("submit не должен вызываться")

    monkeypatch.setattr(runner, "extract_checked", _extract)
    monkeypatch.setattr(runner, "submit", no_submit)
    feeds = [StubFeed("a", [_item(1)])]
    assert await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 11, 2), su.id) == 0
    assert await session.scalar(select(func.count(Hackathon.id))) == 0
    row = await session.scalar(select(FeedRow))
    assert row.url == _item(1).url and row.hackathon_id is None
    assert await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 11, 2, 6), su.id) == 0
    assert calls == [_item(1).url]  # второй проход extract не зовёт


# --- качество анонсов: строгий разбор, дедлайн ленты, перепроверка источников ---


async def test_not_actionable_item_remembered_without_hack(session, sm, monkeypatch):
    """Анонс не для каталога (завершился, не хакатон…) → не подаём, запись запоминаем,
    неудачей не считаем, повторно не разбираем."""
    su = await make_user(session)
    await session.commit()
    calls: list[str] = []

    async def _extract(url, llm, *, strict):
        calls.append(url)
        raise NotActionable(["Страница сообщает, что событие уже завершилось"])

    monkeypatch.setattr(runner, "extract_checked", _extract)
    feeds = [StubFeed("a", [_item(1)])]
    assert await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 11, 1), su.id) == 0
    row = await session.scalar(select(FeedRow))
    assert row.url == _item(1).url and row.hackathon_id is None
    assert await session.scalar(select(func.count(Hackathon.id))) == 0
    assert await session.scalar(select(func.count(FeedFailure.url))) == 0
    assert await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 11, 1, 6), su.id) == 0
    assert calls == [_item(1).url]


def _rus(n: int, closes: date) -> FeedItem:
    return FeedItem("хакатоны.рус", f"https://hack.example.org/r{n}", f"Рус {n}", closes, closes)


@pytest.mark.parametrize(
    ("ai_reg", "closes", "expected"),
    [
        (None, date(2026, 11, 8), "2026-11-08"),  # ИИ дедлайна не дал — берём ленты
        ("2026-11-22T23:59", date(2026, 11, 4), "2026-11-22T23:59"),  # дата со страницы
        (None, date(2027, 11, 15), None),  # закреплённый пост: условная дата — не дедлайн
    ],
)
def test_feed_deadline_fills_only_missing(ai_reg, closes, expected):
    draft = _ai(registration_closes_at=ai_reg)
    out = runner.with_feed_deadline(draft, _rus(1, closes), date(2026, 11, 1))
    assert out.registration_closes_at == expected
    assert draft.registration_closes_at == ai_reg  # вход не тронут


async def test_feed_deadline_reaches_hack(session, sm, monkeypatch):
    su = await make_user(session)
    await session.commit()

    async def _extract(url, llm, *, strict):
        return Checked(_ai())

    monkeypatch.setattr(runner, "extract_checked", _extract)
    feeds = [StubFeed("хакатоны.рус", [_rus(1, date(2026, 11, 8))])]
    assert await run_feeds(sm, feeds, FakeLLM([]), msk(2026, 11, 1), su.id) == 1
    h = await session.scalar(select(Hackathon))
    assert h.registration_closes_at == msk(2026, 11, 8, 23, 59)


async def test_feed_deadline_passed_not_submitted(session, sm, monkeypatch):
    """OmCTF: регистрация по ленте — сегодня утром, проход вечером → не подаём."""
    su = await make_user(session)
    await session.commit()

    async def _extract(url, llm, *, strict):
        return Checked(_ai(starts_on="2026-11-07", ends_on="2026-11-07"))

    monkeypatch.setattr(runner, "extract_checked", _extract)
    item = FeedItem(
        "хакатоны.рус", "https://hack.example.org/om", "OmCTF", date(2026, 11, 1), date(2026, 11, 1)
    )
    n = await run_feeds(sm, [StubFeed("r", [item])], FakeLLM([]), msk(2026, 11, 2, 0, 30), su.id)
    assert n == 0
    assert await session.scalar(select(func.count(Hackathon.id))) == 0


HACKLIST_PAGES = Path(__file__).parent.parent / "fixtures" / "pages"


async def test_recheck_archives_finished_hacklist_pages(session, sm, monkeypatch):
    su = await make_user(session)
    finished = await make_pool_hack(
        session, stages=[], source_url="https://hacklist.ru/itevents/kriptonit-tembr"
    )
    alive = await make_pool_hack(
        session, stages=[], source_url="https://hacklist.ru/itevents/hack-and-change-2026"
    )
    broken = await make_pool_hack(
        session, stages=[], source_url="https://hacklist.ru/itevents/broken"
    )
    other = await make_pool_hack(session, stages=[], source_url="https://other.example.org/x")
    redesign = await make_pool_hack(
        session, stages=[], source_url="https://hacklist.ru/itevents/redesign"
    )
    review = await make_pool_hack(
        session,
        stages=[],
        status=HackStatus.review,
        source_url="https://hacklist.ru/itevents/review-one",
    )
    ids = {h.id: h for h in (finished, alive, broken, other, review, redesign)}
    await session.commit()
    fetched: list[str] = []

    async def fake_fetch(url):
        fetched.append(url)
        if url.endswith("broken"):
            raise ImportFailed("Страница не открылась: сайт ответил 503")
        name = "hacklist_finished.html" if "kriptonit" in url else "hacklist_hack_change.html"
        html = (HACKLIST_PAGES / name).read_text()
        if url.endswith("redesign"):  # кнопку переименовали, дата на месте — не трогаем
            html = html.replace(">Участвовать<", ">Зарегистрироваться<")
        return Page(final_url=url + "/", html=html)

    monkeypatch.setattr(runner, "fetch", fake_fetch)
    assert await runner.recheck_sources(sm, su.id) == [finished.id]
    assert set(fetched) == {
        finished.source_url,
        alive.source_url,
        broken.source_url,
        redesign.source_url,
    }
    statuses = {
        i: await session.scalar(select(Hackathon.status).where(Hackathon.id == i)) for i in ids
    }
    assert statuses == {
        finished.id: HackStatus.archived,
        alive.id: HackStatus.pool,
        broken.id: HackStatus.pool,
        other.id: HackStatus.pool,
        review.id: HackStatus.review,
        redesign.id: HackStatus.pool,
    }


async def test_recheck_does_not_mass_archive_when_most_pages_look_dead(session, sm, monkeypatch):
    """Заглушка/антибот hacklist (нет ни кнопки, ни даты) на большинстве страниц — не
    повод вычистить каталог; плашка «уже завершился» по-прежнему архивирует."""
    su = await make_user(session)
    stubs = [
        await make_pool_hack(
            session, stages=[], source_url=f"https://hacklist.ru/itevents/stub-{i}"
        )
        for i in range(3)
    ]
    finished = await make_pool_hack(
        session, stages=[], source_url="https://hacklist.ru/itevents/kriptonit-tembr"
    )
    await session.commit()

    async def fake_fetch(url):
        if "kriptonit" in url:
            return Page(final_url=url, html=(HACKLIST_PAGES / "hacklist_finished.html").read_text())
        return Page(final_url=url, html="<html><body>Проверка браузера…</body></html>")

    monkeypatch.setattr(runner, "fetch", fake_fetch)
    assert await runner.recheck_sources(sm, su.id) == [finished.id]
    for h in stubs:
        st = await session.scalar(select(Hackathon.status).where(Hackathon.id == h.id))
        assert st == HackStatus.pool


@pytest.fixture
def announcement_page(monkeypatch):
    async def page(url):
        return Page(url, "<main>Командный хакатон 05.12.2026 — 06.12.2026</main>")

    monkeypatch.setattr(extract, "fetch", page)


async def test_rate_limit_recovery_is_per_url_and_redacted(session, sm, announcement_page, caplog):
    uid = (await make_user(session)).id
    await session.commit()
    marker = "PRIVATE_FIXTURE"
    failure = RateLimitError("https://example.org", 429, marker.encode(), httpx.Headers())
    client = SimpleNamespace(
        achat=AsyncMock(
            side_effect=[
                failure,
                _giga_resp(_ai(title="Второй").model_dump_json()),
                _giga_resp(_ai(title="Первый").model_dump_json()),
            ]
        )
    )
    llm = GigaChatLLM(_s(), client)
    feeds = [StubFeed("a", [_item(1), _item(2)])]
    assert await run_feeds(sm, feeds, llm, msk(2026, 11, 1, 6), uid) == 1
    assert list(await session.scalars(select(Hackathon.title))) == ["Второй"]
    failure_row = await session.scalar(select(FeedFailure))
    assert failure_row.attempts == 1 and failure_row.url == _item(1).url
    assert marker not in failure_row.last_error and marker not in caplog.text
    assert "429" in failure_row.last_error and "429" in caplog.text
    assert await run_feeds(sm, feeds, llm, msk(2026, 11, 1, 12), uid) == 1
    assert await run_feeds(sm, feeds, llm, msk(2026, 11, 1, 18), uid) == 0
    assert sorted(await session.scalars(select(Hackathon.title))) == ["Второй", "Первый"]
    assert client.achat.await_count == 3


async def test_failed_url_once_per_pass_then_stops_after_three(session, sm, announcement_page):
    uid = (await make_user(session)).id
    await session.commit()
    item = _item(1)
    alias = FeedItem("b", item.url + "/?utm_source=b", item.title, None)
    feeds = [StubFeed("a", [item]), StubFeed("b", [alias])]
    client = SimpleNamespace(achat=AsyncMock(side_effect=httpx.ConnectError("offline")))
    llm = GigaChatLLM(_s(), client)
    for attempt in range(1, 4):
        assert await run_feeds(sm, feeds, llm, msk(2026, 11, 1, attempt * 6), uid) == 0
        assert await session.scalar(select(FeedFailure.attempts)) == attempt
    row = await session.scalar(select(FeedRow))
    assert row.url == item.url and row.hackathon_id is None
    client.achat = AsyncMock(return_value=_giga_resp(_ai().model_dump_json()))
    assert await run_feeds(sm, feeds, llm, msk(2026, 11, 2), uid) == 0
    assert client.achat.await_count == 0
    assert await session.scalar(select(Hackathon.id)) is None
