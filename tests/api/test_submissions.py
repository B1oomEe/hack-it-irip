"""И1 → И2 → И3: разные подписанные профили, отдельная ORM-сессия на каждый запрос."""

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from hackit.api.deps import get_session
from hackit.db.models import Outbox
from tests.api.conftest import tma_headers
from tests.factories import make_submission_case, make_user

A = "https://example.org/slides?v=A#top"
B = "https://example.org/slides?v=B"
PROTO = "http://example.org/demo"


def root(part, case_id):
    return f"/api/participations/{part.id}/cases/{case_id}/submission"


@pytest.fixture
async def case(app, session):
    # Сохраняем откат внешней транзакции фикстуры, но используем настоящий get_session.
    data = await make_submission_case(session)
    app.state.sessionmaker = async_sessionmaker(
        bind=session.bind, expire_on_commit=False, join_transaction_mode="create_savepoint"
    )
    del app.dependency_overrides[get_session]
    return data


async def test_two_profiles_from_empty_to_reconfirmation(client, session, case):
    k, u, p, a, _ = case
    url = root(p, a)
    captain, member = tma_headers(k.tg_id), tma_headers(u.tg_id)

    async def read(headers, ready, total, confirmed=False):
        r = await client.get(url, headers=headers)
        assert r.status_code == 200 and "tg_id" not in r.text
        view = r.json()
        assert (view["ready_count"], view["total"]) == (ready, total)
        assert bool(view["confirmed_at"]) is confirmed
        assert view["confirmed_by"] == (k.id if confirmed else None)
        return view

    async def confirm(rev, expected):
        r = await client.post(f"{url}/confirm", headers=captain, json={"revision": rev})
        assert r.status_code == expected

    async def save(headers, item, value, revision):
        r = await client.put(
            f"{url}/items/{item}/link", headers=headers, json={"url": value, "revision": revision}
        )
        assert r.status_code == 200
        return r.json()

    empty = await read(captain, 0, 0)
    assert empty["revision"] == 0 and not empty["can_confirm"]
    await confirm(0, 409)
    for i, (title, who) in enumerate([("Ссылка на прототип", k), ("Презентация", u)]):
        body = {"title": title, "assignee_id": who.id, "revision": i}
        r = await client.post(f"{url}/items", headers=captain, json=body)
        assert r.status_code == 200 and r.json() == await read(captain, 0, i + 1)
        assert (await client.post(f"{url}/items", headers=captain, json=body)).status_code == 409
    view = await read(member, 0, 2)
    prototype, slides = view["items"]
    assert [i["assignee"]["display_name"] for i in view["items"]] == ["Вера", "Максим"]
    assert not prototype["can_edit_link"] and slides["can_edit_link"]
    slide_id = slides["id"]
    bad = await client.put(
        f"{url}/items/{slide_id}/link", headers=member, json={"url": "   ", "revision": 2}
    )
    assert bad.status_code == 422 and bad.json()["detail"] == "Добавьте ссылку"
    assert await read(member, 0, 2) == view
    await save(member, slide_id, A, 2)
    assert (await read(member, 1, 2))["items"][1]["url"] == A
    await save(member, slide_id, B, 3)
    v = await read(captain, 1, 2)
    assert v["items"][1]["url"] == B and not v["can_confirm"]
    assert [i["title"] for i in v["items"] if not i["url"]] == ["Ссылка на прототип"]
    await confirm(4, 409)
    await save(captain, prototype["id"], PROTO, 4)
    v = await read(captain, 2, 2)
    assert v["can_confirm"] and [i["url"] for i in v["items"]] == [PROTO, B]
    await confirm(5, 200)
    for headers in captain, member:
        await read(headers, 2, 2, True)
    await save(member, slide_id, A, 5)
    await confirm(5, 409)
    v = await read(captain, 2, 2)
    assert v["items"][1]["url"] == A
    await confirm(6, 200)
    await read(member, 2, 2, True)
    assert await session.scalar(select(Outbox.id)) is None


async def test_refusals_do_not_change_either_case(client, session, case):
    k, u, p, a, b = case
    outsider = tma_headers((await make_user(session)).tg_id)
    captain, member = tma_headers(k.tg_id), tma_headers(u.tg_id)
    url, other = root(p, a), root(p, b)
    assert (await client.get(url)).status_code == 401
    assert (await client.get(url, headers=outsider)).status_code == 403
    body = {"title": "Видео", "assignee_id": k.id, "revision": 0}
    r = await client.post(f"{url}/items", headers=captain, json=body)
    assert r.status_code == 200
    item = r.json()["items"][0]["id"]
    assigned = await client.put(
        f"{url}/items/{item}/assignee", headers=captain, json={"assignee_id": u.id, "revision": 1}
    )
    assert assigned.status_code == 200 and assigned.json()["items"][0]["assignee"]["id"] == u.id
    link = f"/items/{item}/link"
    change = {"url": A, "revision": 2}
    for method, path, headers, data, status in [
        ("POST", url + "/items", member, {**body, "revision": 2}, 403),
        ("POST", url + "/confirm", member, {"revision": 2}, 403),
        ("PUT", f"{url}/items/{item}/assignee", member, {"assignee_id": k.id, "revision": 2}, 403),
        ("PUT", url + link, captain, change, 403),
        ("PUT", url + link, outsider, change, 403),
        ("PUT", other + link, member, {**change, "revision": 0}, 404),
        ("PUT", url + link, member, {**change, "assignee_id": k.id}, 422),
        ("PUT", url + link, member, {**change, "revision": True}, 422),
        ("PUT", url + link, member, {**change, "revision": 1}, 409),
        ("POST", url + "/confirm", captain, {"revision": 2, "confirmed_by": u.id}, 422),
    ]:
        reply = await client.request(method, path, headers=headers, json=data)
        assert reply.status_code == status, reply.text
    assert (await client.get(url, headers=captain)).json() == assigned.json()
    assert (await client.get(other, headers=captain)).json()["items"] == []
