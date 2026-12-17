"""Изолированный mount. Ни Telegram-зависимости, ни фабрика рабочих сессий сюда не попадают."""

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from hackit import clock
from hackit.api.deps import SessionDep, get_actor, get_session
from hackit.api.routes import me, notes, participations, pool, showcase, submissions, teams
from hackit.config import Settings
from hackit.db.base import make_sessionmaker
from hackit.domain import demo
from hackit.domain.types import Actor

log = logging.getLogger(__name__)
COOKIE = "hackit_demo"
PREFIX = "/demo/api"


class Choice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    profile: demo.Profile


class Confirmation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    confirm: bool


@dataclass(frozen=True)
class _LocalSettings:
    # Роуты команд и предложений: нет ссылок на бота и адресата уведомлений.
    public_base_url: str
    bot_username: None = None
    superadmin_tg_id: None = None


def _credentials(request: Request) -> tuple[str, str]:
    return request.cookies.get(COOKIE, ""), request.headers.get("X-Demo-Profile", "")


def _entry(w: demo.Workspace, profile: demo.Profile, key: str) -> dict:
    return dict(
        profile=profile, key=key, part_id=w.part_id, case_id=w.case_id, expires_at=w.expires_at
    )


def _actor(s: SessionDep) -> Actor:
    return s.info["actor"]


class Demo:
    def __init__(self, settings: Settings):
        self.origin = settings.demo_origin.rstrip("/")
        origin = urlsplit(self.origin)
        if (
            not origin.hostname
            or origin.username is not None
            or origin.path
            or origin.query
            or origin.fragment
            or not (
                origin.scheme == "https"
                or (
                    origin.scheme == "http" and origin.hostname in {"localhost", "127.0.0.1", "::1"}
                )
            )
        ):
            raise ValueError("Укажите DEMO_ORIGIN: HTTPS или локальный HTTP без пути")
        if not settings.demo_database_url:
            raise ValueError("Задайте отдельный DEMO_DATABASE_URL")
        url = make_url(settings.demo_database_url)
        work = make_url(settings.database_url)
        if (
            url.drivername != "postgresql+asyncpg"
            or not url.username
            or url.database != "hackit_demo"
            or url.database == work.database
            or url.username == work.username
        ):
            raise ValueError("Нужны отдельная БД hackit_demo и отдельная роль PostgreSQL")
        self.engine = create_async_engine(
            url,
            pool_size=5,
            max_overflow=5,
            pool_pre_ping=True,
            connect_args={
                "prepared_statement_cache_size": 0,
                "statement_cache_size": 0,
                "timeout": 5,
                "command_timeout": 15,
            },
        )
        self.sessions = make_sessionmaker(self.engine)
        self.app = self._api(origin.scheme == "https")

    async def _sweep(self) -> None:
        while True:
            await asyncio.sleep(60)
            try:
                async with self.sessions.begin() as s:
                    await demo.cleanup(s, clock.now())
            except Exception:
                log.exception("Не удалось очистить истёкшие учебные среды")

    @asynccontextmanager
    async def lifespan(self) -> AsyncIterator[None]:
        try:
            async with self.engine.begin() as conn:
                await demo.initialize(conn)
            task = asyncio.create_task(self._sweep())
            try:
                yield
            finally:
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task
        finally:
            await self.engine.dispose()

    async def _session(self, request: Request) -> AsyncIterator[AsyncSession]:
        async with self.sessions.begin() as s:
            _, _, actor = await demo.authorize(s, *_credentials(request))
            s.info["actor"] = actor
            yield s

    def _api(self, secure: bool) -> FastAPI:
        app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
        app.state.settings = _LocalSettings(self.origin + "/demo")
        app.dependency_overrides[get_session] = self._session
        app.dependency_overrides[get_actor] = _actor

        @app.middleware("http")
        async def protect(request: Request, call_next):
            if request.method not in {"GET", "HEAD"} and request.headers.getlist("origin") != [
                self.origin
            ]:
                return JSONResponse({"detail": "Откройте демо на его сайте"}, status_code=403)
            response = await call_next(request)
            response.headers["Cache-Control"] = "no-store"
            return response

        @app.exception_handler(demo.Expired)
        async def expired(request: Request, exc: demo.Expired):
            return JSONResponse({"detail": "Сессия демо завершена. Выберите профиль заново."}, 401)

        @app.exception_handler(demo.Full)
        async def full(request: Request, exc: demo.Full):
            return JSONResponse(
                {"detail": "Слишком много запусков. Попробуйте через минуту."},
                429,
                headers={"Retry-After": "60"},
            )

        @app.post("/session")
        async def enter(body: Choice, request: Request, response: Response):
            async with self.sessions.begin() as s:
                w, cookie = await demo.enter(s, request.cookies.get(COOKIE, ""))
            response.set_cookie(
                COOKIE,
                cookie,
                path=PREFIX,
                expires=w.expires_at,
                httponly=True,
                secure=secure,
                samesite="strict",
            )
            return _entry(w, body.profile, w.key(cookie, body.profile))

        @app.get("/session")
        async def restore(request: Request):
            cookie, key = _credentials(request)
            async with self.sessions.begin() as s:
                w, profile, _ = await demo.authorize(s, cookie, key)
                return _entry(w, profile, key)

        @app.post("/reset", status_code=204)
        async def reset(body: Confirmation, request: Request):
            if not body.confirm:
                raise HTTPException(422, "Подтвердите сброс учебной среды")
            async with self.sessions.begin() as s:
                await demo.reset(s, *_credentials(request))
            return Response(status_code=204)

        # Разрешаем только локальные операции. В частности, нет импорта, публикации,
        # модерации, админки, фоновых задач и зависимостей ИИ.
        for router in (
            me.router,
            pool.catalog,
            teams.router,
            participations.router,
            submissions.router,
            notes.router,
            showcase.router,
        ):
            app.include_router(router)
        return app
