from datetime import date
from pathlib import Path

import httpx
import pytest

from hackit.feeds import changellenge, hackathons_rus, hacklist
from hackit.feeds.base import FeedItem

FIX = Path(__file__).parent.parent / "fixtures" / "feeds"


def test_parse_hackathons_rus():
    import json

    items = hackathons_rus.parse(json.loads((FIX / "hackathons_rus.json").read_text()))
    assert len(items) == 5  # пост без даты отброшен
    first = items[0]
    assert first.source == "хакатоны.рус"
    assert first.title == "Changellenge >> Hack&Change 2026"  # html-сущности разобраны
    assert first.url.startswith("https://")
    assert first.until == date(2026, 11, 8)
    assert first.registration_closes == date(2026, 11, 8)  # дата поста — конец регистрации
    assert all(i.until and i.registration_closes == i.until for i in items)


def test_parse_changellenge():
    # Один хакатон и одна карточка, которую фильтр должен пропустить.
    items = changellenge.parse((FIX / "changellenge.html").read_text())
    assert items == [
        FeedItem(
            "changellenge",
            "https://changellenge.com/event/hack-demo/",
            "Хакатон «Демо» от Changellenge",
            None,
        )
    ]


def test_parse_hacklist():
    items = hacklist.parse((FIX / "hacklist.html").read_text())
    assert len(items) == 5  # рекламная карточка канала (не /itevents/) отброшена
    assert items[0] == FeedItem(
        "hacklist",
        "https://hacklist.ru/itevents/hack-and-change-2026/",
        "Hack&Change 2026",
        date(2026, 11, 8),
    )
    assert len({i.url for i in items}) == 5


def test_parse_hacklist_skips_undated_tail():
    """Каталог с датированными и недатированными карточками."""
    page = (FIX / "hacklist_home.html").read_text()
    assert page.count("<article") == 40
    items = hacklist.parse(page)
    assert len(items) == 13  # 12 датированных анонсов + 1 прошлый (его отсеет runner по дате)
    assert all(i.until is not None for i in items)
    urls = {i.url for i in items}
    for slug in (
        "kriptonit-tembr-speaker-recognition-dataton",
        "ekspeditsiya-ds-skanirovanie",
        "issledovanie-kiberustoychivosti-ot-infosistemy-jet",
        "postcode-challenge",
        "robozon-ozon-tech",
        "true-tech-champ-2026",
        "uoll-strit-kod-chempionat-po-sozdaniyu-torgovyh-strategiy",
        "onlayn-geymdzhem-motrika-skolkovo-bionicheskaya-ruka",
    ):
        assert f"https://hacklist.ru/itevents/{slug}/" not in urls
    assert "https://hacklist.ru/itevents/hack-and-change-2026/" in urls
    assert "https://hacklist.ru/itevents/kod-goroda-mgts-keys-chempionat/" in urls


async def test_changellenge_fetch_caches_six_hours(monkeypatch):
    calls = []

    async def fake_render(url):
        calls.append(url)
        return (FIX / "changellenge.html").read_text()

    monkeypatch.setattr(changellenge.render_mod, "render", fake_render)
    monkeypatch.setattr(changellenge, "_cache", None)
    f = changellenge.ChangellengeFeed()
    assert len(await f.fetch()) == 1
    assert len(await f.fetch()) == 1
    assert len(calls) == 1
    t = changellenge._cache[0]
    monkeypatch.setattr(changellenge, "_cache", (t - changellenge.CACHE_TTL - 1, []))
    await f.fetch()
    assert len(calls) == 2


async def test_fetch_http_errors_raise():
    import respx

    with respx.mock:
        respx.get(url__startswith=hackathons_rus.FEED_URL).mock(return_value=httpx.Response(500))
        respx.get(hacklist.BASE).mock(return_value=httpx.Response(503))
        for feed in (hackathons_rus.HackathonsRusFeed(), hacklist.HacklistFeed()):
            with pytest.raises(httpx.HTTPStatusError):
                await feed.fetch()
