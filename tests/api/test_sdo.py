"""Публичный каталог: ни акторов, ни приватных полей, ни записи."""

from datetime import date, timedelta

import pytest
from sqlalchemy import func, select

from hackit.api.deps import get_now
from hackit.db.models import HackLink, Outbox, ReviewBrief, User
from hackit.domain import pool
from hackit.domain.types import BriefStatus, HackFormat, HackStatus
from tests.factories import actor, make_pool_hack, make_user
from tests.helpers import msk

URL = "/api/integration/v1/hackathons"
NOW = msk(2030, 3, 10, 12, 0)
SOON = NOW + timedelta(hours=1)
PAST = NOW - timedelta(seconds=1)


@pytest.fixture(autouse=True)
def fixed_clock(app):
    app.dependency_overrides[get_now] = lambda: NOW


async def test_sdo_visibility(session, client):
    author = await make_user(session, tg_id=None)
    hacks = [
        await make_pool_hack(session, stages=[], status=status, submitter=author)
        for status in HackStatus
    ]
    public = next(h for h in hacks if h.status == HackStatus.pool)
    response = await client.get(URL)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    payload = response.json()
    assert {x["id"] for x in payload["items"]} == {public.id}
    assert payload["total"] == 1
    assert (payload["limit"], payload["offset"]) == (20, 0)
    assert (await client.get(f"{URL}/{public.id}")).status_code == 200
    for id_ in [h.id for h in hacks if h != public] + [2147483647]:
        hidden = await client.get(f"{URL}/{id_}")
        assert hidden.status_code == 404
        assert hidden.json() == {"detail": "Хакатон не найден"}
    for path in ("/api/me", "/api/hackathons"):
        assert (await client.get(path)).status_code == 401
    for path in (URL, f"{URL}/{public.id}"):
        assert (await client.post(path)).status_code == 405
        assert (await client.delete(path)).status_code == 405
        cors = await client.get(path, headers={"Origin": "https://example.org"})
        assert "access-control-allow-origin" not in cors.headers
    assert await session.scalar(select(func.count()).select_from(User)) == 1
    assert await session.scalar(select(func.count()).select_from(Outbox)) == 0


async def test_publish_then_withdraw(session, client):
    author = await make_user(session, tg_id=None)
    h = await make_pool_hack(session, submitter=author, stages=[], status=HackStatus.review)
    assert (await client.get(URL)).json()["total"] == 0
    assert await pool.publish(session, h.id, NOW)
    assert (await client.get(f"{URL}/{h.id}")).json()["title"] == h.title
    assert (await client.get(URL)).json()["total"] == 1
    await pool.review(session, actor(author, True), h.id, False, NOW)
    assert (await client.get(f"{URL}/{h.id}")).status_code == 404
    assert (await client.get(URL)).json() == {"items": [], "total": 0, "limit": 20, "offset": 0}


def stage(*dates):
    events = [
        {"title": "РЕГИСТРАЦИЯ", "due_at": d, "action_url": "https://example.org/private"}
        for d in dates
    ]
    return [{"title": "Отбор", "events": events}]


async def test_whitelist_and_dates(session, client):
    h = await make_pool_hack(
        session,
        stages=stage(SOON),
        cases=[{"title": "Тема"}],
        starts_on=date(2030, 4, 1),
        format=HackFormat.online,
        source_url="https://hidden.org",
        website="https://учёба.рф/фестиваль",
        description="<b>Текст</b>",
        registration_url="https://example.org/register",
        banner_url="private",
        tags=["private"],
    )
    session.add(HackLink(hackathon_id=h.id, label="private", url="https://private.org"))
    await session.flush()
    summary = {
        "id": h.id,
        "title": h.title,
        "organizer": "",
        "location": "",
        "format": "online",
        "starts_on": "2030-04-01",
        "ends_on": None,
        "registration_deadline": SOON.isoformat(),
    }
    assert (await client.get(URL)).json()["items"] == [summary]
    assert (await client.get(f"{URL}/{h.id}")).json() == {
        **summary,
        "description": h.description,
        "website": h.website,
        "registration_url": h.registration_url,
        "prize": "",
        "team_size": "",
        "stages": [{"title": "Отбор", "starts_on": None, "ends_on": None}],
        "cases": [{"title": "Тема", "track": "", "description": "", "prize": ""}],
    }


async def test_only_confirmed_deadlines_filter_sort_and_total(session, client):
    expired = await make_pool_hack(session, stages=stage(SOON), registration_closes_at=PAST)
    early = await make_pool_hack(session, stages=stage(SOON, PAST))
    unknown = await make_pool_hack(session, stages=[], starts_on=date(2030, 3, 11))
    session.add(
        ReviewBrief(
            hackathon_id=unknown.id,
            status=BriefStatus.ready,
            data={"registration_closes_at": PAST.isoformat()},
        )
    )
    later = await make_pool_hack(session, stages=stage(PAST), registration_closes_at=SOON)
    first = await make_pool_hack(session, stages=stage(NOW))
    result = (await client.get(URL)).json()
    assert result["total"] == 3
    assert [(h["id"], h["registration_deadline"]) for h in result["items"]] == [
        (first.id, NOW.isoformat()),
        (later.id, SOON.isoformat()),
        (unknown.id, None),
    ]
    for h in (early, expired):
        assert (await client.get(f"{URL}/{h.id}")).status_code == 404
    assert (await client.get(f"{URL}/{unknown.id}")).json()["registration_deadline"] is None


async def test_search_and_paging(session, client):
    a, b, c = [
        await make_pool_hack(session, stages=[], title=t, organizer=o, format=f)
        for t, o, f in [
            ("ЁЛКА", "", HackFormat.hybrid),
            ("А_%", "ёлка", HackFormat.online),
            ("А_%", "ЁлКА", HackFormat.hybrid),
        ]
    ]
    data = (await client.get(URL, params={"q": "Ёлка", "format": "hybrid"})).json()
    assert [i["id"] for i in data["items"]] == [a.id, c.id]
    assert data["total"] == 2
    for offset, h in enumerate((b, c, a)):
        data = (
            await client.get(URL, params={"sort": "title", "offset": offset, "limit": 1, "q": ""})
        ).json()
        assert (data["total"], data["offset"], data["limit"]) == (3, offset, 1)
        assert [x["id"] for x in data["items"]] == [h.id]
    page = (await client.get(URL, params={"q": "_%", "offset": 5})).json()
    assert page == {"items": [], "total": 2, "limit": 20, "offset": 5}


@pytest.mark.parametrize(
    "suffix",
    [
        "/0",
        "/-1",
        "/abc",
        "/2147483648",
        "/1.2",
        "/1.0",
        "/+1",
        "/1_0",
        "?sort=id",
        "?format=other",
        "?limit=0",
        "?limit=101",
        "?offset=-1",
        "?q=" + "я" * 121,
        "?q=%00",
    ],
)
async def test_invalid_requests(client, suffix):
    assert (await client.get(URL + suffix)).status_code == 422


@pytest.mark.parametrize(
    "url",
    [
        "javascript:alert(1)",
        "data:text/html,test",
        "https://user:pass@example.org/",
        "https://example.org/?access_token=secret",
        "https://example.org/#key=secret",
        "https://example.org/%3Fapi_key=abc",
        "https://example.org/invite/abc",
        "https:example.org",
        "https://example.org/invite/../x",
        "https://t.me/joinchat/abc",
        "https://example.org/apiKey/abc",
        "https://site.org/authToken/sensitive",
        "https://site.org/a/eyJ123.sensitive.text",
        "https://site.org/registration/31415926535897932384626433832795",
        "https://example.org:bad/form",
        "http://localhost/",
        "http://127.0.0.1/",
        "http://[::1]/",
        "http://[",
        r"https://example.org\@site.ru/",
        "",
    ],
)
async def test_unsafe_links(session, client, url):
    h = await make_pool_hack(session, stages=[], website=url, registration_url=url)
    detail = (await client.get(f"{URL}/{h.id}")).json()
    assert detail["registration_url"] is None and detail["website"] is None


async def test_aggregator_is_not_a_form(session, client):
    h = await make_pool_hack(session, stages=[], registration_url="https://www.hackrus.ru/1")
    assert (await client.get(f"{URL}/{h.id}")).json()["registration_url"] is None
