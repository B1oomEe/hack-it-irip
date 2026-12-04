"""Процесс `web`: API мини-аппа + вебхук бота (uvicorn, `127.0.0.1:8080` по умолчанию).

Вебхук (R36): секрет `WEBHOOK_SECRET` — только в заголовке `X-Telegram-Bot-Api-Secret-Token`
(`secret_token` у `set_webhook`); в пути — производный токен
`sha256(secret + ":path")[:32]`, так что путь из логов прокси не даёт подделать апдейт.
Access-лог uvicorn выключен.

Апдейт обрабатывается в фоне: вебхук сразу отвечает 200 (иначе `/add` с Playwright и
ИИ дольше 60 с — и Telegram шлёт апдейт повторно). Фоновые задачи отслеживаются; при
остановке их ждём не дольше `shutdown_timeout`, остальные отменяем.

При старте — `set_webhook` и кнопка меню мини-аппа. ИИ-провайдеры создаются один раз при
старте и общие для API и бота.
"""

import asyncio
import hashlib
import hmac
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any

from aiogram import Bot
from aiogram.methods import TelegramMethod
from aiogram.types import MenuButtonWebApp, Update, WebAppInfo
from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import ValidationError

from hackit.ai.factory import make_image, make_llm
from hackit.ai.provider import LLM, ImageGen
from hackit.api.app import SessionMaker, create_app
from hackit.api.deps import get_imagegen, get_llm
from hackit.bot.app import bot_for, build_dispatcher
from hackit.config import Settings, get_settings
from hackit.db.base import make_engine, make_sessionmaker
from hackit.importer import fetch

log = logging.getLogger(__name__)

WEBHOOK_PREFIX = "/tg/webhook/"
SECRET_HEADER = "X-Telegram-Bot-Api-Secret-Token"
ALLOWED_UPDATES = ["message", "callback_query", "poll_answer", "my_chat_member"]
MENU_TEXT = "hack-it"
SHUTDOWN_TIMEOUT = 20.0


def webhook_path_token(secret: str) -> str:
    """Токен пути вебхука — не сам секрет (R36)."""
    return hashlib.sha256((secret + ":path").encode()).hexdigest()[:32]


def webhook_url(settings: Settings) -> str:
    return (
        settings.public_base_url.rstrip("/")
        + WEBHOOK_PREFIX
        + webhook_path_token(settings.webhook_secret)
    )


async def setup_bot(bot: Bot, settings: Settings) -> None:
    """Вебхук на наш адрес (Telegram пришлёт секрет в заголовке) и кнопка меню мини-аппа.
    В режиме polling вебхук снимаем: при активном вебхуке getUpdates не работает."""
    if settings.telegram_mode == "polling":
        await bot.delete_webhook(drop_pending_updates=False)
    else:
        await bot.set_webhook(
            webhook_url(settings),
            secret_token=settings.webhook_secret,
            allowed_updates=ALLOWED_UPDATES,
        )
    await bot.set_chat_menu_button(
        menu_button=MenuButtonWebApp(
            text=MENU_TEXT, web_app=WebAppInfo(url=settings.public_base_url)
        )
    )


def create_web_app(
    settings: Settings,
    sessionmaker: SessionMaker,
    bot: Bot,
    *,
    llm: LLM,
    imagegen: ImageGen,
    on_shutdown: Callable[[], Awaitable[Any]] | None = None,
    shutdown_timeout: float = SHUTDOWN_TIMEOUT,
) -> FastAPI:
    """API + `POST /tg/webhook/{token}`. Один экземпляр LLM/ImageGen на процесс.
    Lifespan: старт — `setup_bot`; остановка — дождаться фоновых апдейтов (не дольше
    `shutdown_timeout`), закрыть сессию бота и `on_shutdown()`."""
    tasks: set[asyncio.Task[None]] = set()

    async def finish_tasks() -> None:
        if not tasks:
            return
        _, pending = await asyncio.wait(set(tasks), timeout=shutdown_timeout)
        if pending:
            log.warning("остановка: отменяю %s незавершённых апдейтов", len(pending))
            for t in pending:
                t.cancel()
            await asyncio.gather(*pending, return_exceptions=True)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        try:
            await setup_bot(bot, settings)
        except Exception:
            # Telegram недоступен / токен неверен: API мини-аппа всё равно поднимаем,
            # вебхук у Telegram с прошлого запуска остаётся
            log.exception("не удалось настроить вебхук и кнопку меню")
        polling: asyncio.Task[None] | None = None
        if settings.telegram_mode == "polling":
            # getUpdates сам переподключается при сбоях сети; сессию бота закрываем ниже
            polling = asyncio.create_task(
                app.state.dispatcher.start_polling(
                    bot,
                    allowed_updates=ALLOWED_UPDATES,
                    handle_signals=False,
                    close_bot_session=False,
                )
            )
        try:
            yield
        finally:
            if polling is not None:
                try:
                    await app.state.dispatcher.stop_polling()
                except RuntimeError:
                    pass  # polling ещё не успел стартовать
                await asyncio.wait({polling}, timeout=shutdown_timeout)
                if not polling.done():
                    polling.cancel()
                    await asyncio.gather(polling, return_exceptions=True)
            await finish_tasks()
            await bot.session.close()
            if on_shutdown is not None:
                await on_shutdown()

    app = create_app(settings, sessionmaker, lifespan=lifespan)
    app.dependency_overrides[get_llm] = lambda: llm
    app.dependency_overrides[get_imagegen] = lambda: imagegen
    dispatcher = build_dispatcher(sessionmaker, settings, llm_factory=lambda _s: llm)
    app.state.bot = bot
    app.state.dispatcher = dispatcher
    app.state.webhook_tasks = tasks
    path_token = webhook_path_token(settings.webhook_secret).encode()
    secret = settings.webhook_secret.encode()

    async def process(update: Update) -> None:
        try:
            result = await app.state.dispatcher.feed_update(bot, update)
            if isinstance(result, TelegramMethod):
                await bot(result)
        except Exception:
            log.exception("update %s не обработан", update.update_id)

    @app.post(WEBHOOK_PREFIX + "{token}", include_in_schema=False)
    async def telegram_webhook(token: str, request: Request) -> Response:
        if not hmac.compare_digest(token.encode(), path_token):
            raise HTTPException(404)
        header = request.headers.get(SECRET_HEADER, "").encode()
        if not hmac.compare_digest(header, secret):
            raise HTTPException(403)
        try:
            update = Update.model_validate(await request.json(), context={"bot": bot})
        except (ValueError, ValidationError) as e:
            raise HTTPException(400) from e
        task = asyncio.create_task(process(update))
        tasks.add(task)
        task.add_done_callback(tasks.discard)
        return Response(status_code=200)

    return app


def build() -> tuple[FastAPI, Settings]:
    settings = get_settings()
    fetch.configure_proxy(settings.effective_link_proxy)
    engine = make_engine(settings.database_url)
    app = create_web_app(
        settings,
        make_sessionmaker(engine),
        bot_for(settings),
        llm=make_llm(settings),
        imagegen=make_image(settings),
        on_shutdown=engine.dispose,
    )
    return app, settings


def main() -> None:
    import uvicorn

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    app, settings = build()
    # access_log=False: путь вебхука в логи не пишем
    uvicorn.run(
        app,
        host=settings.web_host,
        port=settings.web_port,
        proxy_headers=True,
        access_log=False,
    )


if __name__ == "__main__":
    main()
