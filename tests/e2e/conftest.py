"""Сборка обоих процессов поверх тестовой БД: web (API + вебхук бота) и тик воркера.

Все три входа (API, Dispatcher, воркер) получают «sessionmaker», который отдаёт одну
тестовую сессию: их commit — это release savepoint'а, а весь тест откатывается.
Бот ходит в RecordingSession (без сети), исходящие воркера — в FakeSender.
"""

import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from itertools import count

import httpx
import pytest
import pytest_asyncio
from aiogram import Bot

from hackit.ai.fake import FakeImageGen, FakeLLM
from hackit.config import Settings
from hackit.notify import sender as sender_mod
from hackit.notify.messages import Msg
from hackit.web_main import create_web_app, webhook_path_token
from tests.api.conftest import sign_init_data
from tests.bot.conftest import RecordingSession

BOT_TOKEN = "123456:TEST-TOKEN"
SUPERADMIN_TG_ID = 999_000
WEBHOOK_SECRET = "hook-secret"
HOOK_URL = f"/tg/webhook/{webhook_path_token(WEBHOOK_SECRET)}"
HOOK_HEADERS = {"X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET}


class FakeClock:
    def __init__(self, at: datetime):
        self.at = at

    def __call__(self) -> datetime:
        return self.at


class FakeSender:
    """Sender для drain: запоминает, что и кому ушло."""

    def __init__(self) -> None:
        self.messages: list[tuple[int, Msg]] = []
        self._ids = count(5000)

    async def send_message(self, chat_id: int, msg: Msg) -> int:
        self.messages.append((chat_id, msg))
        return next(self._ids)

    async def send_photo(self, chat_id, photo, caption, buttons) -> int:
        self.messages.append((chat_id, Msg(caption, buttons)))
        return next(self._ids)

    async def send_poll(self, chat_id, question, options, allows_multiple):
        self.messages.append((chat_id, Msg(question)))
        i = next(self._ids)
        return i, f"poll-{i}"

    async def edit(self, chat_id, message_id, msg) -> None:
        self.messages.append((chat_id, msg))


@pytest.fixture
def settings() -> Settings:
    return Settings(
        bot_token=BOT_TOKEN,
        webhook_secret=WEBHOOK_SECRET,
        public_base_url="https://hackit.example.com",
        database_url="postgresql+asyncpg://u:p@localhost/db",
        superadmin_tg_id=SUPERADMIN_TG_ID,
        bot_username="hackit_test_bot",
    )


@pytest.fixture(autouse=True)
def _no_pause(monkeypatch):
    monkeypatch.setattr(sender_mod, "PAUSE_SECONDS", 0)


@pytest.fixture
def sessionmaker(session):
    @asynccontextmanager
    async def _sm():
        yield session

    return _sm


@pytest.fixture
def tg_session() -> RecordingSession:
    return RecordingSession()


@pytest.fixture
def bot(tg_session) -> Bot:
    return Bot(token=BOT_TOKEN, session=tg_session)


@pytest.fixture
def fake_llm() -> FakeLLM:
    return FakeLLM()


@pytest.fixture
def web_app(settings, sessionmaker, bot, fake_llm):
    return create_web_app(settings, sessionmaker, bot, llm=fake_llm, imagegen=FakeImageGen())


@pytest_asyncio.fixture
async def client(web_app):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=web_app), base_url="http://test"
    ) as c:
        yield c


def tma(tg_id: int, now: datetime, first_name: str = "Вася") -> dict:
    user = {"id": tg_id, "first_name": first_name}
    return {"Authorization": f"tma {sign_init_data(BOT_TOKEN, user, now)}"}


async def settle(app) -> None:
    """Дождаться фоновой обработки всех принятых вебхуком апдейтов."""
    while app.state.webhook_tasks:
        await asyncio.gather(*list(app.state.webhook_tasks), return_exceptions=True)


class Telegram:
    """Апдейты Telegram, приходящие на вебхук web-процесса. Вебхук отвечает сразу, а
    апдейт обрабатывается в фоне — `post` дожидается обработки, как будто это Telegram,
    который подождал."""

    def __init__(self, client: httpx.AsyncClient, app):
        self.client = client
        self.app = app
        self._ids = count(1)

    def _user(self, tg_id: int) -> dict:
        return {"id": tg_id, "is_bot": False, "first_name": "Вася", "username": f"u{tg_id}"}

    async def post(self, body: dict) -> httpx.Response:
        r = await self.client.post(
            HOOK_URL, json={"update_id": next(self._ids), **body}, headers=HOOK_HEADERS
        )
        assert r.status_code == 200, r.text
        await settle(self.app)
        return r

    async def message(self, tg_id: int, text: str) -> None:
        entities = (
            [{"type": "bot_command", "offset": 0, "length": len(text.split()[0])}]
            if text.startswith("/")
            else None
        )
        await self.post(
            {
                "message": {
                    "message_id": next(self._ids),
                    "date": int(datetime.now(UTC).timestamp()),
                    "chat": {"id": tg_id, "type": "private"},
                    "from": self._user(tg_id),
                    "text": text,
                    **({"entities": entities} if entities else {}),
                }
            }
        )

    async def press(self, tg_id: int, data: str, *, message_id: int = 1) -> None:
        await self.post(
            {
                "callback_query": {
                    "id": f"cb{next(self._ids)}",
                    "from": self._user(tg_id),
                    "chat_instance": "ci",
                    "data": data,
                    "message": {
                        "message_id": message_id,
                        "date": int(datetime.now(UTC).timestamp()),
                        "chat": {"id": tg_id, "type": "private"},
                        "from": {"id": 1, "is_bot": True, "first_name": "bot"},
                        "text": "сообщение бота",
                    },
                }
            }
        )


@pytest.fixture
def telegram(client, web_app) -> Telegram:
    return Telegram(client, web_app)
