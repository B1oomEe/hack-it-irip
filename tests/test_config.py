import pytest
from pydantic import ValidationError

from hackit.config import Settings


def test_defaults(monkeypatch):
    for k, v in {
        "BOT_TOKEN": "t",
        "WEBHOOK_SECRET": "s",
        "PUBLIC_BASE_URL": "https://x.test",
        "DATABASE_URL": "postgresql+asyncpg://u:p@h/db",
        "SUPERADMIN_TG_ID": "1",
        "BOT_USERNAME": "@hackit_bot",
    }.items():
        monkeypatch.setenv(k, v)
    s = Settings(_env_file=None)
    assert s.ai_provider == "gigachat"
    assert s.claude_model == "claude-haiku-5-5"
    assert (s.web_host, s.web_port) == ("127.0.0.1", 8080)
    assert s.bot_username == "hackit_bot"  # «@» снимается


@pytest.mark.parametrize("secret", ["", "a b", "секрет", "a/b", "x" * 257, "a:b"])
def test_webhook_secret_rejected(secret):
    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            bot_token="t",
            webhook_secret=secret,
            public_base_url="https://x.test",
            database_url="postgresql+asyncpg://u:p@h/db",
            superadmin_tg_id=1,
            bot_username="b",
        )


@pytest.mark.parametrize("secret", ["a", "Ab_9-z", "x" * 256])
def test_webhook_secret_accepted(secret):
    s = Settings(
        _env_file=None,
        bot_token="t",
        webhook_secret=secret,
        public_base_url="https://x.test",
        database_url="postgresql+asyncpg://u:p@h/db",
        superadmin_tg_id=1,
        bot_username="b",
    )
    assert s.webhook_secret == secret


_BASE = dict(
    _env_file=None,
    bot_token="t",
    webhook_secret="s",
    public_base_url="https://x.test",
    database_url="postgresql+asyncpg://u:p@h/db",
)


@pytest.mark.parametrize(
    "kw",
    [
        {"superadmin_tg_id": 1, "bot_username": ""},
        {"superadmin_tg_id": 1, "bot_username": " @ "},
        {"superadmin_tg_id": 1},
        {"superadmin_tg_id": 0, "bot_username": "b"},
        {"superadmin_tg_id": -5, "bot_username": "b"},
    ],
)
def test_bot_username_and_superadmin_required(kw):
    with pytest.raises(ValidationError):
        Settings(**_BASE, **kw)


def test_errors_do_not_echo_secrets():
    with pytest.raises(ValidationError) as ei:
        Settings(
            **{**_BASE, "webhook_secret": "bad secret with spaces"},
            superadmin_tg_id=1,
            bot_username="b",
        )
    assert "bad secret with spaces" not in str(ei.value)
