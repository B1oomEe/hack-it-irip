"""Сборка Dispatcher и Bot."""

from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from typing import Any

from aiogram import BaseMiddleware, Bot, Dispatcher
from aiogram.client.session.aiohttp import AiohttpSession
from aiogram.fsm.storage.memory import MemoryStorage
from aiogram.types import CallbackQuery, Message, TelegramObject
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.ai.factory import make_llm
from hackit.ai.provider import LLM
from hackit.bot.handlers import addhack, bindchat, callbacks, forward, mytasks, polls, start
from hackit.config import Settings
from hackit.domain.errors import DomainError

SessionMaker = Callable[[], AbstractAsyncContextManager[AsyncSession]]
LLMFactory = Callable[[Settings], LLM]


class DbMiddleware(BaseMiddleware):
    """Сессия БД на апдейт (commit при успехе), settings и ленивый `get_llm`."""

    def __init__(self, sessionmaker: SessionMaker, settings: Settings, llm_factory: LLMFactory):
        self.sessionmaker = sessionmaker
        self.settings = settings
        self.llm_factory = llm_factory

    async def __call__(
        self,
        handler: Callable[[TelegramObject, dict[str, Any]], Awaitable[Any]],
        event: TelegramObject,
        data: dict[str, Any],
    ) -> Any:
        async with self.sessionmaker() as session:
            data["session"] = session
            data["settings"] = self.settings
            data["get_llm"] = lambda: self.llm_factory(self.settings)
            try:
                result = await handler(event, data)
                await session.commit()
                return result
            except BaseException:
                await session.rollback()
                raise


class DomainErrorMiddleware(BaseMiddleware):
    """Forbidden/DomainError → понятный ответ человеку вместо падения."""

    async def __call__(self, handler, event, data):
        try:
            return await handler(event, data)
        except DomainError as e:
            text = str(e) or "Нельзя"
            await data["session"].rollback()
            if isinstance(event, CallbackQuery):
                await event.answer(text, show_alert=True)
            elif isinstance(event, Message):
                await event.answer(text)
            else:
                raise
            return None


def build_dispatcher(
    sessionmaker: SessionMaker, settings: Settings, llm_factory: LLMFactory = make_llm
) -> Dispatcher:
    dp = Dispatcher(storage=MemoryStorage())
    dp.update.outer_middleware(DbMiddleware(sessionmaker, settings, llm_factory))
    dp.message.outer_middleware(DomainErrorMiddleware())
    dp.callback_query.outer_middleware(DomainErrorMiddleware())
    # forward ловит любое личное сообщение без команды — подключается последним
    for module in (start, mytasks, bindchat, addhack, callbacks, polls, forward):
        dp.include_router(module.build_router())
    return dp


def bot_for(settings: Settings) -> Bot:
    # прокси нужен там, где хостер режет api.telegram.org; входящий вебхук идёт напрямую
    session = AiohttpSession(proxy=settings.telegram_proxy_url or None)
    return Bot(token=settings.bot_token, session=session)
