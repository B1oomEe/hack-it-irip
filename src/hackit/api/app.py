"""Сборка FastAPI-приложения."""

from collections.abc import Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager, nullcontext

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from hackit.ai.provider import AIError
from hackit.api.routes import (
    admin,
    integration,
    me,
    notes,
    participations,
    pool,
    posts,
    review,
    showcase,
    submissions,
    teams,
)
from hackit.config import Settings
from hackit.db.base import make_engine, make_sessionmaker
from hackit.domain.errors import Conflict, DomainError, Forbidden, Invalid, NotFound
from hackit.importer.extract import ExtractError

_STATUS: dict[type[DomainError], int] = {
    Forbidden: 403,
    NotFound: 404,
    Conflict: 409,
    Invalid: 422,
}


def _domain_error_handler(request: Request, exc: Exception) -> JSONResponse:
    status = next((code for cls, code in _STATUS.items() if isinstance(exc, cls)), 400)
    return JSONResponse({"detail": str(exc)}, status_code=status)


def _extract_error_handler(request: Request, exc: Exception) -> JSONResponse:
    """Импорт не удался (страница не открылась / не разобралась) — текст уже по-русски."""
    return JSONResponse({"detail": str(exc) or "Не удалось разобрать страницу"}, 422)


def _ai_error_handler(request: Request, exc: Exception) -> JSONResponse:
    """Провайдер ИИ не ответил — это сбой внешнего сервиса, а не наш."""
    return JSONResponse({"detail": "ИИ-сервис не ответил, попробуйте ещё раз позже"}, 502)


SessionMaker = Callable[[], AbstractAsyncContextManager[AsyncSession]]
Lifespan = Callable[[FastAPI], AbstractAsyncContextManager[None]]


def create_app(
    settings: Settings,
    sessionmaker: async_sessionmaker[AsyncSession] | SessionMaker,
    *,
    lifespan: Lifespan | None = None,
) -> FastAPI:
    demo = None
    if settings.demo_enabled:
        from hackit.api.demo import PREFIX, Demo

        demo = Demo(settings)
        original = lifespan

        @asynccontextmanager
        async def with_demo(application: FastAPI):
            async with demo.lifespan(), original(application) if original else nullcontext():
                yield

        lifespan = with_demo
    app = FastAPI(title="hack-it API", version="0.1.0", lifespan=lifespan)
    if demo:
        demo.app.add_exception_handler(DomainError, _domain_error_handler)
        app.mount(PREFIX, demo.app)
    app.state.settings = settings
    app.state.sessionmaker = sessionmaker
    app.add_exception_handler(DomainError, _domain_error_handler)
    app.add_exception_handler(ExtractError, _extract_error_handler)
    app.add_exception_handler(AIError, _ai_error_handler)
    for module in (
        me,
        pool,
        review,
        teams,
        participations,
        submissions,
        notes,
        posts,
        showcase,
        admin,
        integration,
    ):
        app.include_router(module.router, prefix="/api")
    return app


def create_docs_app() -> FastAPI:
    """Приложение с заглушками вместо настроек — только для экспорта OpenAPI."""
    settings = Settings(
        demo_enabled=False,
        bot_token="-",
        webhook_secret="-",
        public_base_url="https://example.com",
        database_url="postgresql+asyncpg://u:p@localhost/db",
        superadmin_tg_id=1,
        bot_username="docs_bot",
    )
    return create_app(settings, make_sessionmaker(make_engine(settings.database_url)))


def create_api_only() -> FastAPI:
    """Локальная сборка API без бота, вебхуков и воркера. Защита /api та же."""
    settings = Settings()
    engine = make_engine(settings.database_url)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        try:
            yield
        finally:
            await engine.dispose()

    return create_app(settings, make_sessionmaker(engine), lifespan=lifespan)
