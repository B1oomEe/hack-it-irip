import hashlib
import hmac
import json
from datetime import datetime
from urllib.parse import urlencode

import httpx
import pytest
import pytest_asyncio

from hackit.ai.fake import FakeImageGen, FakeLLM
from hackit.api.app import create_app
from hackit.api.deps import get_imagegen, get_llm, get_session, get_sessionmaker
from hackit.config import Settings
from hackit.db.base import make_engine, make_sessionmaker
from tests.helpers import SessionMakerSpy

BOT_TOKEN = "123456:TEST-TOKEN"
SUPERADMIN_TG_ID = 999_000


def sign_init_data(
    bot_token: str,
    user: dict,
    auth_date: datetime,
    *,
    extra: dict[str, str] | None = None,
) -> str:
    """initData Mini App, подписанный по правилам Telegram."""
    fields = {
        "auth_date": str(int(auth_date.timestamp())),
        "query_id": "AAH-test",
        "user": json.dumps(user, ensure_ascii=False, separators=(",", ":")),
        **(extra or {}),
    }
    check = "\n".join(f"{k}={v}" for k, v in sorted(fields.items()))
    secret = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
    fields["hash"] = hmac.new(secret, check.encode(), hashlib.sha256).hexdigest()
    return urlencode(fields)


def tma_headers(tg_id: int, *, first_name: str = "Вася", username: str | None = "vasya") -> dict:
    from hackit import clock

    user = {"id": tg_id, "first_name": first_name}
    if username:
        user["username"] = username
    return {"Authorization": f"tma {sign_init_data(BOT_TOKEN, user, clock.now())}"}


@pytest.fixture
def settings() -> Settings:
    return Settings(
        bot_token=BOT_TOKEN,
        webhook_secret="secret",
        public_base_url="https://example.com",
        database_url="postgresql+asyncpg://u:p@localhost/db",
        superadmin_tg_id=SUPERADMIN_TG_ID,
        bot_username="hackit_test_bot",
    )


@pytest.fixture
def fake_llm() -> FakeLLM:
    return FakeLLM()


@pytest.fixture
def app(settings, session, fake_llm):
    """Приложение; get_session отдаёт тестовую сессию (данные видны и откатываются), фоновые
    задачи (импорт) открывают её же через SessionMakerSpy."""
    application = create_app(settings, make_sessionmaker(make_engine(settings.database_url)))

    async def _session():
        yield session

    application.dependency_overrides[get_session] = _session
    application.dependency_overrides[get_sessionmaker] = lambda: SessionMakerSpy(session)
    application.dependency_overrides[get_llm] = lambda: fake_llm
    application.dependency_overrides[get_imagegen] = lambda: FakeImageGen()
    return application


@pytest_asyncio.fixture
async def client(app):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as c:
        yield c
