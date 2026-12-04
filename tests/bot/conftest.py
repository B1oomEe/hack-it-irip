"""Бот без сети: Bot с сессией, записывающей вызовы Bot API."""

from contextlib import asynccontextmanager
from datetime import UTC, datetime
from itertools import count
from typing import Any

import pytest
from aiogram import Bot
from aiogram.client.session.base import BaseSession
from aiogram.methods import GetMe, SendMessage, TelegramMethod
from aiogram.types import Chat, Message, Update, User

from hackit.ai.fake import FakeLLM
from hackit.bot.app import build_dispatcher
from hackit.config import Settings

BOT_TOKEN = "123456:TEST-TOKEN"
SUPERADMIN_TG_ID = 999_000
BOT_USERNAME = "hackit_test_bot"


class RecordingSession(BaseSession):
    """Вместо HTTP запоминает методы и возвращает правдоподобные ответы."""

    def __init__(self) -> None:
        super().__init__()
        self.calls: list[TelegramMethod] = []
        self._ids = count(1000)

    async def make_request(self, bot: Bot, method: TelegramMethod, timeout: int | None = None):
        self.calls.append(method)
        if isinstance(method, SendMessage):
            return Message(
                message_id=next(self._ids),
                date=datetime.now(UTC),
                chat=Chat(id=int(method.chat_id), type="private"),
                text=method.text,
            )
        if isinstance(method, GetMe):
            # фильтр Command сверяет упоминание «/start@bot» с bot.me()
            return User(id=1, is_bot=True, first_name="bot", username=BOT_USERNAME)
        return True

    async def close(self) -> None:  # pragma: no cover
        pass

    async def stream_content(self, *a: Any, **kw: Any):  # pragma: no cover
        raise NotImplementedError

    def named(self, name: str) -> list[TelegramMethod]:
        return [c for c in self.calls if type(c).__name__ == name]

    @property
    def texts(self) -> list[str]:
        """Тексты всех отправленных/отредактированных сообщений и ответов на кнопки."""
        out = []
        for c in self.calls:
            t = getattr(c, "text", None)
            if t:
                out.append(t)
        return out


@pytest.fixture
def settings() -> Settings:
    return Settings(
        bot_token=BOT_TOKEN,
        webhook_secret="secret",
        public_base_url="https://example.com",
        database_url="postgresql+asyncpg://u:p@localhost/db",
        superadmin_tg_id=SUPERADMIN_TG_ID,
        bot_username=BOT_USERNAME,
    )


@pytest.fixture
def fake_llm() -> FakeLLM:
    return FakeLLM()


@pytest.fixture
def tg_session() -> RecordingSession:
    return RecordingSession()


@pytest.fixture
def bot(tg_session) -> Bot:
    return Bot(token=BOT_TOKEN, session=tg_session)


@pytest.fixture
def dp(session, settings, fake_llm):
    """Dispatcher, у которого сессия БД — тестовая (откатывается после теста)."""

    @asynccontextmanager
    async def sessionmaker():
        yield session

    return build_dispatcher(sessionmaker, settings, llm_factory=lambda _s: fake_llm)


class Feeder:
    def __init__(self, dp, bot):
        self.dp, self.bot = dp, bot
        self._update_id = count(1)
        self._msg_id = count(1)

    async def _feed(self, **kw) -> None:
        update = Update.model_validate(
            {"update_id": next(self._update_id), **kw}, context={"bot": self.bot}
        )
        await self.dp.feed_update(self.bot, update)

    @staticmethod
    def _user(tg_id: int, first_name: str = "Вася", username: str | None = "vasya") -> dict:
        return {"id": tg_id, "is_bot": False, "first_name": first_name, "username": username}

    async def message(
        self,
        tg_id: int,
        text: str,
        *,
        chat_id: int | None = None,
        chat_type: str = "private",
        entities: list[dict] | None = None,
    ) -> None:
        await self._feed(
            message={
                "message_id": next(self._msg_id),
                "date": int(datetime.now(UTC).timestamp()),
                "chat": {"id": chat_id if chat_id is not None else tg_id, "type": chat_type},
                "from": self._user(tg_id),
                "text": text,
                **({"entities": entities} if entities else {}),
            }
        )

    async def callback(
        self,
        tg_id: int,
        data: str,
        *,
        chat_id: int | None = None,
        chat_type: str = "private",
        reply_markup: dict | None = None,
    ) -> None:
        message = {
            "message_id": next(self._msg_id),
            "date": int(datetime.now(UTC).timestamp()),
            "chat": {"id": chat_id if chat_id is not None else tg_id, "type": chat_type},
            "from": {"id": 1, "is_bot": True, "first_name": "bot"},
            "text": "старый текст",
        }
        if reply_markup is not None:
            message["reply_markup"] = reply_markup
        await self._feed(
            callback_query={
                "id": f"cb{next(self._update_id)}",
                "from": self._user(tg_id),
                "chat_instance": "ci",
                "data": data,
                "message": message,
            }
        )

    async def poll_answer(self, tg_id: int, poll_id: str, option_ids: list[int]) -> None:
        await self._feed(
            poll_answer={
                "poll_id": poll_id,
                "user": self._user(tg_id),
                "option_ids": option_ids,
                "option_persistent_ids": [str(i) for i in option_ids],
            }
        )


@pytest.fixture
def feed(dp, bot) -> Feeder:
    return Feeder(dp, bot)
