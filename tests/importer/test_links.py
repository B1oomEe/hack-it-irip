import httpx
import respx

from hackit.domain.types import EventDraft, EventKind, HackathonDraft, LinkDraft, StageDraft
from hackit.importer import links
from hackit.importer.links import keep_real_links


def _draft(**kw) -> HackathonDraft:
    base = dict(title="Хак", starts_on="2026-11-19", ends_on="2026-11-20")
    return HackathonDraft(**{**base, **kw})


async def test_invented_urls_are_dropped(monkeypatch):
    async def same(url: str) -> str:
        return url

    monkeypatch.setattr(links, "resolve_redirects", same)
    draft = _draft(
        website="https://hack.example.org/",
        registration_url="https://invented.example.com/register",
        links=[
            LinkDraft(label="Положение", url="https://hack.example.org/rules.pdf"),
            LinkDraft(label="Выдумка", url="https://nowhere.example.com/x"),
        ],
        stages=[
            StageDraft(
                title="Регистрация",
                events=[
                    EventDraft(
                        title="Подать заявку",
                        kind=EventKind.team,
                        action_url="https://invented.example.com/apply",
                    ),
                    EventDraft(
                        title="Анкета",
                        kind=EventKind.personal,
                        action_url="https://hack.example.org/form?utm_source=tg",
                    ),
                ],
            )
        ],
    )
    page_links = {
        "https://hack.example.org",
        "https://hack.example.org/rules.pdf",
        "https://hack.example.org/form",
    }
    out = await keep_real_links(draft, page_links)
    assert out.registration_url == ""
    assert out.website  # реальный адрес сохранён (сравнение по normalize_url)
    assert [x.url for x in out.links] == ["https://hack.example.org/rules.pdf"]
    evs = out.stages[0].events
    assert evs[0].action_url is None
    assert evs[1].action_url is not None
    assert draft.registration_url == "https://invented.example.com/register"  # вход не тронут


@respx.mock
async def test_real_urls_resolved():
    respx.get("https://hackrus.ru/130301").mock(
        return_value=httpx.Response(301, headers={"location": "https://reg.example.org/form"})
    )
    respx.get("https://reg.example.org/form").mock(return_value=httpx.Response(200, text="ok"))
    draft = _draft(registration_url="https://hackrus.ru/130301")
    out = await keep_real_links(draft, {"https://hackrus.ru/130301"})
    assert out.registration_url == "https://reg.example.org/form"
