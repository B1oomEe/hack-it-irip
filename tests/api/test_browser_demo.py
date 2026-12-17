"""Реальные транзакции демо: отдельная БД, cookie посетителя, полномочия вкладки."""

import secrets
from contextlib import asynccontextmanager

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.engine import make_url

from hackit.api.app import create_app
from hackit.db.base import make_engine, make_sessionmaker

ORIGIN = "https://judge.example"
API = "/demo/api"


@pytest.fixture(scope="session")
async def demo_url(pg_url):
    password = secrets.token_hex(18)
    engine = make_engine(pg_url)
    async with engine.connect() as conn:
        conn = await conn.execution_options(isolation_level="AUTOCOMMIT")
        await conn.execute(text(f"CREATE ROLE trainee LOGIN PASSWORD '{password}'"))
        await conn.execute(text("CREATE DATABASE hackit_demo OWNER trainee"))
    await engine.dispose()
    return (
        make_url(pg_url)
        .set(database="hackit_demo", username="trainee", password=password)
        .render_as_string(hide_password=False)
    )


@pytest.fixture
async def browser_app(settings, engine, pg_url, demo_url):
    cfg = type(settings)(
        **{
            **settings.model_dump(),
            "database_url": pg_url,
            "demo_enabled": True,
            "demo_origin": ORIGIN,
            "demo_database_url": demo_url,
        }
    )
    app = create_app(cfg, make_sessionmaker(engine))
    async with app.router.lifespan_context(app):
        yield app


@asynccontextmanager
async def visitor(app):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url=ORIGIN, headers={"Origin": ORIGIN}
    ) as client:
        yield client


async def choose(client, profile):
    r = await client.post(f"{API}/session", json={"profile": profile})
    assert r.status_code == 200, r.text
    key = r.json()["key"]
    assert key and key != profile
    return {"X-Demo-Profile": key}


async def test_demo_requires_explicit_entry_and_keeps_telegram_protected(browser_app):
    async with visitor(browser_app) as c:
        assert (await c.get(f"{API}/me?role=captain")).status_code == 401
        captain = await choose(c, "vera")
        member = await choose(c, "maxim")
        for headers, name, leader in [(member, "Максим", False), (captain, "Вера", True)]:
            me = (await c.get(f"{API}/me", headers=headers)).json()
            assert me["user"]["display_name"] == name
            assert not me["is_superadmin"] and len(me["teams"]) == 1
            assert me["teams"][0]["is_captain"] is leader
            assert (await c.get("/api/me", headers=headers)).status_code == 401
            assert (await c.get(f"{API}/admin/users", headers=headers)).status_code == 404
        assert (await c.get(f"{API}/me", headers={"X-Demo-Profile": "vera"})).status_code == 401


async def test_default_off_and_configuration_fails_closed(client, settings, engine, demo_url):
    assert (await client.get(f"{API}/me")).status_code == 404
    for url, origin in [
        ("", ORIGIN),
        (settings.database_url, ORIGIN),
        (demo_url, "http://judge.example"),
        (demo_url, ORIGIN + "/demo"),
    ]:
        with pytest.raises(ValueError):
            create_app(
                settings.model_copy(
                    update={"demo_enabled": True, "demo_origin": origin, "demo_database_url": url}
                ),
                make_sessionmaker(engine),
            )


async def test_cookie_and_origin(browser_app):
    async with visitor(browser_app) as c:
        for origin in ["null", "", "https://other.example"]:
            r = await c.post(f"{API}/session", json={"profile": "vera"}, headers={"Origin": origin})
            assert r.status_code == 403 and not c.cookies
        for extra in [{"user_id": 1}, {"tg_id": 1}, {"is_superadmin": True}, {"profile": "admin"}]:
            r = await c.post(f"{API}/session", json={"profile": "vera", **extra})
            assert r.status_code == 422 and not c.cookies
        response = await c.post(f"{API}/session", json={"profile": "maxim"})
        assert response.headers["cache-control"] == "no-store"
        cookie = response.headers["set-cookie"].lower()
        for flag in ["httponly", "secure", "samesite=strict", "path=/demo/api", "expires="]:
            assert flag in cookie
        key = {"X-Demo-Profile": response.json()["key"]}
        assert (await c.get(f"{API}/me?is_superadmin=true", headers=key)).json()[
            "is_superadmin"
        ] is False
        for path in ["import-jobs", "imports", "admin/invite-links", "participations/1/post-draft"]:
            assert (await c.post(f"{API}/{path}", json={}, headers=key)).status_code == 404
        assert (await c.post(f"{API}/hackathons", json={}, headers=key)).status_code == 405
        assert (
            await c.post(f"{API}/reset", json={"confirm": False}, headers=key)
        ).status_code == 422
        assert (
            await c.post(f"{API}/reset", json={"confirm": True}, headers={**key, "Origin": "null"})
        ).status_code == 403
        assert (
            await c.post(f"{API}/teams", json={"name": "Новая"}, headers={**key, "Origin": "null"})
        ).status_code == 403
        assert (await c.get(f"{API}/session", headers=key)).json() == response.json()


async def test_workspace_isolation_reset_and_permissions(browser_app):
    async with visitor(browser_app) as one, visitor(browser_app) as two:
        k, u = await choose(one, "vera"), await choose(one, "maxim")
        other = await choose(two, "vera")
        one.headers.update(k)
        two.headers.update(other)
        for c, stolen in [(one, other), (two, k)]:
            assert (await c.get(f"{API}/me", headers=stolen)).status_code == 401
            assert (
                await c.post(f"{API}/reset", headers=stolen, json={"confirm": True})
            ).status_code == 401
        first = (await one.get(f"{API}/session")).json()
        part_id, case_id = first["part_id"], first["case_id"]
        part = f"{API}/participations/{part_id}"
        view = (await one.get(part)).json()
        assert view["status"] == "participating" and len(view["roster"]) == 2
        assert len(view["cases"]) == 2 and all(case["selected"] for case in view["cases"])
        root = f"{part}/cases/{case_id}/submission"
        me = (await one.get(f"{API}/me")).json()
        team = f"{API}/teams/{me['teams'][0]['id']}"
        assert (await one.get(team)).json()["bind_url"] is None
        assert (await one.patch(team, json={"name": "Только для первой среды"})).status_code == 200
        for path in ["hackathons", "me/actions", "users", "teams", "showcase/teams"]:
            path = f"{API}/{path}"
            a, b = (await one.get(path)).json(), (await two.get(path)).json()
            assert a and b and "Только для первой среды" not in str(b)
            if path.endswith("users"):
                assert len(a) == len(b) == 2
                assert {user["id"] for user in a}.isdisjoint(user["id"] for user in b)
        assert (await two.get(root)).status_code == 404
        assert (await two.patch(team, json={"name": "Чужая"})).status_code == 404
        body = {"title": "Видео", "assignee_id": me["user"]["id"], "revision": 0}
        assert (await two.post(root + "/items", json=body)).status_code == 404
        result = await one.post(root + "/items", json=body)
        item = result.json()["items"][0]["id"]
        assert (await one.post(root + "/items", json=body)).status_code == 409
        assert (await one.post(root + "/confirm", json={"revision": 1})).status_code == 409
        for endpoint, change in [
            ("link", {"url": "https://example.org"}),
            ("assignee", {"assignee_id": me["user"]["id"]}),
        ]:
            r = await one.put(
                f"{root}/items/{item}/{endpoint}", headers=u, json={"revision": 1, **change}
            )
            assert r.status_code == 403
        assert (
            await one.post(root + "/confirm", headers=u, json={"revision": 1})
        ).status_code == 403
        assert (await one.get(root, headers=u)).json()["total"] == 1
        assert (await one.get(root)).json() == result.json()
        assert (await one.post(f"{API}/reset", json={"confirm": True})).status_code == 204
        for key in k, u:
            assert (await one.get(root, headers=key)).status_code == 401
        fresh = await choose(one, "vera")
        assert fresh != k
        assert "Только для первой среды" not in (await one.get(f"{API}/me", headers=fresh)).text
        assert (await two.get(f"{API}/session")).json()["key"] == other["X-Demo-Profile"]


async def test_expiry_cleanup_and_capacity(browser_app, demo_url, monkeypatch):
    from datetime import timedelta

    from hackit import clock
    from hackit.domain import demo

    async with visitor(browser_app) as c, visitor(browser_app) as second:
        key = await choose(c, "vera")
        monkeypatch.setattr(demo, "MAX_ACTIVE", 1)
        r = await second.post(f"{API}/session", json={"profile": "vera"})
        assert r.status_code == 429 and "retry-after" in r.headers
        assert (await c.get(f"{API}/session", headers=key)).status_code == 200
        future = clock.now() + timedelta(days=1)
        monkeypatch.setattr(clock, "now", lambda: future)
        assert (await c.get(f"{API}/me", headers=key)).status_code == 401
        await choose(second, "maxim")
        eng = make_engine(demo_url)
        async with eng.connect() as conn:
            assert (
                await conn.scalar(
                    text("SELECT count(*) FROM pg_namespace WHERE nspname LIKE 'play_%'")
                )
                == 1
            )
        await eng.dispose()


async def test_real_actions_team_and_same_connection_isolation(browser_app, demo_url):
    import asyncio

    async with visitor(browser_app) as a, visitor(browser_app) as b:
        k, u = await choose(a, "vera"), await choose(a, "maxim")
        a.headers.update(k)
        b.headers.update(await choose(b, "vera"))
        me = (await a.get(f"{API}/me")).json()
        team = f"{API}/teams/{me['teams'][0]['id']}"
        assert (await a.patch(team, json={"name": "Только Вера"}, headers=u)).status_code == 403
        assert (await a.patch(team, json={"name": "Только Вера"})).status_code == 200
        path = f"{API}/me/actions"
        actions = (await a.get(path, headers=u)).json()
        assert actions and all(not act["action_url"] for act in actions)
        assert all(act["event_title"] != "Зарегистрироваться на хакатон" for act in actions)
        state = actions[0]["state_id"]
        act = f"{API}/actions/{state}"
        assert (await b.post(act + "/done")).status_code == 404
        assert (await a.post(act + "/done", headers=u)).status_code == 200
        assert state not in [r["state_id"] for r in (await a.get(path, headers=u)).json()]
        assert (await a.post(act + "/undo", headers=u)).status_code == 204
        assert state in [r["state_id"] for r in (await a.get(path, headers=u)).json()]

        async def verify(client, name):
            for path in ["me", "teams", "showcase/teams", "me/actions"]:
                r = await client.get(f"{API}/{path}")
                assert r.status_code == 200 and name in r.text

        await asyncio.gather(
            *(
                verify(client, name)
                for _ in range(3)
                for client, name in [(a, "Только Вера"), (b, "Северный ветер")]
            )
        )
        eng = make_engine(demo_url)
        async with eng.connect() as conn:
            schemas = await conn.scalars(
                text(
                    "SELECT 'play_' || replace(generation::text,'-','') FROM public.demo_workspace"
                )
            )
            for schema in schemas:
                assert not await conn.scalar(text(f"SELECT count(*) FROM {schema}.outbox"))
        await eng.dispose()


def test_reset_needs_boolean_true_not_number():
    from pydantic import ValidationError

    from hackit.api.demo import Confirmation

    with pytest.raises(ValidationError):
        Confirmation.model_validate({"confirm": 1})
