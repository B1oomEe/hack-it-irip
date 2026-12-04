"""I1: commit сессии запроса — до отправки ответа; сбой commit → не-2xx."""

import httpx

from hackit.api.app import create_app
from hackit.api.deps import SessionDep


class _BrokenSession:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def commit(self):
        raise RuntimeError("commit failed")

    async def rollback(self):
        pass


async def test_commit_failure_is_not_2xx(settings):
    app = create_app(settings, lambda: _BrokenSession())

    @app.get("/api/_probe")
    async def probe(s: SessionDep):
        return {"ok": True}

    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.get("/api/_probe")
    assert r.status_code >= 500
