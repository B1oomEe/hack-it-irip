from pathlib import Path

from hackit.ai.fake import FakeLLM
from hackit.domain.types import AIDraft, EventType
from hackit.importer import extract as ex
from hackit.importer import links
from hackit.importer.fetch import Page

PAGES = Path(__file__).parent.parent / "fixtures" / "pages"


def _html(name: str) -> str:
    return (PAGES / name).read_text(encoding="utf-8")


def _draft(**kw) -> AIDraft:
    base = dict(
        title="GORKYCODE 2026",
        starts_on="2026-10-31",
        ends_on="2026-11-22",
        event_type=EventType.hackathon,
        team_participation=True,
    )
    return AIDraft(**{**base, **kw})


async def _same(url: str) -> str:
    return url


async def test_extract_uses_render_when_no_dates(monkeypatch):
    url = "https://codenrock.com/contests/hackchange-2026"
    rendered_calls: list[str] = []

    async def fake_fetch(u):
        return Page(final_url=u, html=_html("codenrock_hackchange.html"))  # дат нет

    async def fake_render(u):
        rendered_calls.append(u)
        return _html("hackathony_rus_gorkycode.html")

    monkeypatch.setattr(ex, "fetch", fake_fetch)
    monkeypatch.setattr(ex, "render", fake_render)
    monkeypatch.setattr(links, "resolve_redirects", _same)
    llm = FakeLLM(
        [
            _draft(
                registration_url="https://hackrus.ru/136601",
                website="https://invented.example.com",
            )
        ]
    )

    draft = await ex.extract(url, llm)

    assert rendered_calls == [url]
    assert len(llm.calls) == 1 and llm.calls[0].schema is AIDraft
    assert "31 октября" in llm.calls[0].user  # модель видит отрисованный текст
    assert draft.registration_url == "https://hackrus.ru/136601"
    assert draft.website == ""  # выдуманный адрес отброшен


async def test_banner_from_og_image(monkeypatch):
    url = "https://www.xn--80aa3anexr8c.xn--p1acf/tpost/egbejr4eb1-gorkycode-2026"

    async def fake_fetch(u):
        return Page(final_url=u, html=_html("hackathony_rus_gorkycode.html"))

    async def no_render(u):
        raise AssertionError("render не нужен: даты есть в статике")

    monkeypatch.setattr(ex, "fetch", fake_fetch)
    monkeypatch.setattr(ex, "render", no_render)
    monkeypatch.setattr(links, "resolve_redirects", _same)

    draft = await ex.extract(
        url, FakeLLM([_draft(banner_url="https://llm.example.com/made-up.png")])
    )

    assert (
        draft.banner_url
        == "https://static.tildacdn.com/tild6632-3036-4834-a463-333365373539/GORKYCODE_2026.jpg"
    )


async def test_llm_date_quirks_are_canonicalized(monkeypatch):
    from hackit.domain.types import EventDraft, StageDraft

    url = "https://www.xn--80aa3anexr8c.xn--p1acf/tpost/egbejr4eb1-gorkycode-2026"

    async def fake_fetch(u):
        return Page(final_url=u, html=_html("hackathony_rus_gorkycode.html"))

    monkeypatch.setattr(ex, "fetch", fake_fetch)
    monkeypatch.setattr(links, "resolve_redirects", _same)
    nb = "‑"  # неразрывный дефис — так GigaChat иногда пишет даты
    llm = FakeLLM(
        [
            _draft(
                starts_on=f"2026{nb}10{nb}31",
                ends_on="2026-11-22 18:00",
                stages=[
                    StageDraft(
                        title="Отбор",
                        starts_on=f"2026{nb}10{nb}31T00:00:00",
                        events=[
                            EventDraft(
                                title="Регистрация",
                                kind="personal",
                                due_at=f"2026{nb}11{nb}08T00:00",
                            ),
                            EventDraft(title="Ерунда", kind="milestone", due_at="скоро"),
                        ],
                    )
                ],
            )
        ]
    )

    d = await ex.extract(url, llm)

    assert (d.starts_on, d.ends_on) == ("2026-10-31", "2026-11-22")
    assert d.stages[0].starts_on == "2026-10-31"
    assert d.stages[0].events[0].due_at == "2026-11-08T00:00"
    assert (
        d.stages[0].events[1].due_at == "скоро"
    )  # неразборчивое не трогаем — поправят в редакторе


def test_canonicalize_registration_closes_at():
    nb = "‑"
    d = ex.canonicalize_dates(_draft(registration_closes_at=f"2026{nb}12{nb}01 18:00"))
    assert d.registration_closes_at == "2026-12-01T18:00"
    assert _draft(registration_closes_at="когда-нибудь").registration_closes_at is None


async def test_extract_reports_steps_in_order(monkeypatch):
    """Шаги — по факту: `render` только если статика без дат."""
    monkeypatch.setattr(links, "resolve_redirects", _same)

    async def run(page: str, *, render_html: str | None) -> list[str]:
        steps: list[str] = []

        async def fake_fetch(u):
            return Page(final_url=u, html=_html(page))

        async def fake_render(u):
            if render_html is None:
                raise AssertionError("render не нужен: даты есть в статике")
            return _html(render_html)

        async def on_step(step):
            steps.append(step)

        monkeypatch.setattr(ex, "fetch", fake_fetch)
        monkeypatch.setattr(ex, "render", fake_render)
        await ex.extract("https://h.example.org/x", FakeLLM([_draft()]), on_step=on_step)
        return steps

    static = await run("hackathony_rus_gorkycode.html", render_html=None)
    assert static == ["fetch", "ai", "check"]
    rendered = await run("codenrock_hackchange.html", render_html="hackathony_rus_gorkycode.html")
    assert rendered == ["fetch", "render", "ai", "check"]
