"""Годность анонса для каталога (R1, R3, R5) на страницах из аудита Пула 2026-11-01."""

from datetime import date
from pathlib import Path

import pytest

from hackit.ai.fake import FakeLLM
from hackit.domain.types import AIDraft, EventType
from hackit.importer import extract as ex
from hackit.importer import links, quality
from hackit.importer.clean import clean
from hackit.importer.fetch import Page

PAGES = Path(__file__).parent.parent / "fixtures" / "pages"
FINISHED_URL = "https://hacklist.ru/itevents/kriptonit-tembr-speaker-recognition-dataton/"
ALIVE_URL = "https://hacklist.ru/itevents/hack-and-change-2026/"
MGIMO_URL = "https://xn--80aa3anexr8c.xn--p1acf/tpost/tl31g96rt1-mgimo-ai-challenge"


def _html(name: str) -> str:
    return (PAGES / name).read_text(encoding="utf-8")


def _ai(**kw) -> AIDraft:
    base = dict(
        title="Хак",
        starts_on="2026-11-04",
        ends_on="2026-11-22",
        event_type=EventType.hackathon,
        team_participation=True,
    )
    return AIDraft(**{**base, **kw})


# --- R1: страница hacklist ---


def test_finished_hacklist_page_has_all_problems():
    """Апрельский «Криптонит.Тембр»: плашка «завершился», ни кнопки, ни startDate."""
    assert quality.page_problems(FINISHED_URL, _html("hacklist_finished.html")) == [
        quality.FINISHED,
        quality.NO_TAKE_PART,
        quality.NO_START,
    ]


def test_alive_hacklist_page_has_no_problems():
    assert quality.page_problems(ALIVE_URL, _html("hacklist_hack_change.html")) == []


def test_page_check_only_for_hacklist():
    html = _html("hacklist_finished.html")
    assert quality.page_problems("https://other.example.org/x", html) == []


# --- R3: соседние карточки и даты не со страницы ---


def test_clean_cuts_related_cards():
    c = clean(_html("hacklist_finished.html"), FINISHED_URL)
    assert "Speaker Recognition" in c.text
    for foreign in ("Актуальные хакатоны по теме", "Avito ML Cup", "8 декабря", "5 октября"):
        assert foreign not in c.text
    assert not [u for u, _ in c.links if "/itevents/" in u]
    alive = clean(_html("hacklist_hack_change.html"), ALIVE_URL)
    assert "Похожие хакатоны" not in alive.text and "Код города" not in alive.text
    assert "8 ноября 2026" in alive.text
    assert ("https://clck.ru/3WPjPu", "Участвовать") in alive.links


def test_clean_keeps_page_when_related_heading_is_a_menu_item():
    """«Другие хакатоны» в меню шапки, до анонса, — не блок соседних карточек."""
    body = "Описание хакатона: команды до 5 человек решают кейсы. " * 20
    html = (
        '<html><body><nav><a href="/all">Другие хакатоны</a></nav>'
        f"<main><h1>Хак</h1><p>{body}</p><p>Даты: 4–22 ноября</p>"
        '<a href="https://org.example.org/reg">Регистрация</a></main>'
        "<h2>Похожие хакатоны</h2><p>Чужой хак 8 декабря</p></body></html>"
    )
    c = clean(html, "https://org.example.org/")
    assert "4–22 ноября" in c.text and "8 декабря" not in c.text
    assert ("https://org.example.org/reg", "Регистрация") in c.links


@pytest.mark.parametrize("kind", ["Event", ["Event"], "EducationEvent", ["Thing", "SocialEvent"]])
def test_ld_json_event_subtypes_count_as_start(kind):
    import json

    ld = json.dumps({"@context": "https://schema.org", "@type": kind, "startDate": "2026-11-04"})
    html = f'<script type="application/ld+json">{ld}</script><a href="/r">Участвовать</a>'
    assert quality.page_problems(ALIVE_URL, html) == []


@pytest.mark.parametrize(
    ("d", "text", "found"),
    [
        (date(2026, 11, 4), "Даты проведения: 4—22 ноября", True),
        (date(2026, 11, 22), "Даты проведения: 4—22 ноября", True),
        (date(2026, 11, 4), "с 4 по 22 ноября", True),
        (date(2026, 11, 8), "Онлайн 8 ноября 2026 г.", True),
        (date(2026, 11, 8), "до 08.11.2026", True),
        (date(2026, 11, 8), "старт 2026-11-08", True),
        (date(2026, 12, 9), "December 9, 2026", True),
        (date(2026, 11, 1), "11 ноября", False),
        (date(2026, 11, 2), "12 ноября и 22.11", False),
        (date(2026, 1, 4), "4.12", False),
        (date(2026, 11, 4), "4 декабря", False),
        (date(2026, 11, 4), "Старт: 4 ноя, финал 22 ноя", True),
        (date(2026, 10, 9), "до 9 окт.", True),
        (date(2026, 11, 4), "14 ноя", False),
    ],
)
def test_date_in_text(d, text, found):
    assert quality.date_in_text(d, text) is found


def test_dates_from_neighbour_cards_are_ungrounded():
    """Прод: «Криптонит.Тембр» получил даты соседней карточки (Avito ML Cup, 8 декабря).
    После вырезания блока соседей этих дат в тексте нет."""
    c = clean(_html("hacklist_finished.html"), FINISHED_URL)
    borrowed = _ai(starts_on="2026-12-08", ends_on="2026-12-09")
    assert quality.ungrounded_dates(borrowed, c.text) == [quality.UNGROUNDED]


def test_page_dates_are_grounded():
    c = clean(_html("hackathony_rus_mgimo.html"), MGIMO_URL)
    assert quality.ungrounded_dates(_ai(), c.text) == []
    # конец выведен («за 7 дней»), начало со страницы — достаточно
    hc = clean(_html("hacklist_hack_change.html"), ALIVE_URL)
    assert (
        quality.ungrounded_dates(_ai(starts_on="2026-11-08", ends_on="2026-11-15"), hc.text) == []
    )


# --- R5: тип события и команды ---


@pytest.mark.parametrize(
    ("event_type", "teams", "ok"),
    [
        (EventType.hackathon, True, True),
        (EventType.competition, True, True),
        (EventType.competition, False, False),  # «Уолл-стрит код»: одиночный конкурс
        (EventType.conference, True, False),  # «Импульс Т1»
        (EventType.report, False, False),  # «Исследование киберустойчивости»
        (EventType.course, True, False),
        (EventType.other, True, False),
    ],
)
def test_kind_problems(event_type, teams, ok):
    problems = quality.kind_problems(_ai(event_type=event_type, team_participation=teams))
    assert (problems == []) is ok


# --- extract_checked: строго (ленты) и с предупреждениями (ручной импорт) ---


def _pages(monkeypatch, html: str, resolve: dict[str, str] | None = None):
    async def fake_fetch(u):
        return Page(final_url=u, html=html)

    async def no_render(u):
        raise AssertionError("render не нужен")

    async def fake_resolve(u):
        return (resolve or {}).get(u, u)

    monkeypatch.setattr(ex, "fetch", fake_fetch)
    monkeypatch.setattr(ex, "render", no_render)
    monkeypatch.setattr(links, "resolve_redirects", fake_resolve)


async def test_strict_rejects_finished_page_without_ai(monkeypatch):
    _pages(monkeypatch, _html("hacklist_finished.html"))
    llm = FakeLLM([])
    with pytest.raises(ex.NotActionable) as e:
        await ex.extract_checked(FINISHED_URL, llm, strict=True)
    assert quality.FINISHED in e.value.reasons
    assert llm.calls == []  # ни рендера, ни ИИ


async def test_strict_rejects_conference(monkeypatch):
    _pages(monkeypatch, _html("hackathony_rus_mgimo.html"))
    llm = FakeLLM([_ai(event_type=EventType.conference)])
    with pytest.raises(ex.NotActionable, match="конференция"):
        await ex.extract_checked(MGIMO_URL, llm, strict=True)


async def test_strict_rejects_borrowed_dates(monkeypatch):
    _pages(monkeypatch, _html("hackathony_rus_mgimo.html"))
    llm = FakeLLM([_ai(starts_on="2026-12-08", ends_on="2026-12-09")])
    with pytest.raises(ex.NotActionable) as e:
        await ex.extract_checked(MGIMO_URL, llm, strict=True)
    assert e.value.reasons == [quality.UNGROUNDED]


async def test_strict_accepts_live_hack_with_resolved_registration(monkeypatch):
    _pages(
        monkeypatch,
        _html("hackathony_rus_mgimo.html"),
        {"https://hackrus.ru/137401": "https://challenge.mgimo.ai/?utm_source=hackathonsrus"},
    )
    llm = FakeLLM([_ai(registration_url="https://hackrus.ru/137401")])
    checked = await ex.extract_checked(MGIMO_URL, llm, strict=True)
    assert checked.warnings == []
    assert checked.draft.registration_url == "https://challenge.mgimo.ai/?utm_source=hackathonsrus"
    assert llm.calls[0].schema is AIDraft


async def test_manual_import_warns_instead_of_failing(monkeypatch):
    """Ручной импорт: та же страница без раскрытого редиректа и с чужими датами —
    черновик есть, замечания — предупреждениями."""
    _pages(monkeypatch, _html("hackathony_rus_mgimo.html"))  # hackrus.ru не раскрылся
    llm = FakeLLM(
        [
            _ai(
                starts_on="2026-12-08",
                ends_on="2026-12-09",
                registration_url="https://hackrus.ru/137401",
            )
        ]
    )
    checked = await ex.extract_checked(MGIMO_URL, llm)
    assert checked.draft.title == "Хак"
    assert checked.warnings == [
        quality.UNGROUNDED,
        "Ссылка на регистрацию ведёт на агрегатор, а не к организатору",
    ]


async def test_manual_import_of_finished_page_warns(monkeypatch):
    async def fake_render(u):
        return _html("hacklist_finished.html")

    _pages(monkeypatch, _html("hacklist_finished.html"))
    monkeypatch.setattr(ex, "render", fake_render)  # дат после вырезки нет — будет рендер
    llm = FakeLLM([_ai(starts_on="2026-04-10", ends_on="2026-04-10")])
    checked = await ex.extract_checked(FINISHED_URL, llm)
    assert checked.warnings[:3] == [quality.FINISHED, quality.NO_TAKE_PART, quality.NO_START]
