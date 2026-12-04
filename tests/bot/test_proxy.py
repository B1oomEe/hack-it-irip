import pytest
from aiogram.client.session.aiohttp import AiohttpSession
from pydantic import ValidationError

from hackit.bot.app import bot_for
from hackit.config import Settings

BASE = dict(
    bot_token="123456:" + "A" * 35,
    webhook_secret="s" * 32,
    public_base_url="https://hack.example.com",
    database_url="postgresql+asyncpg://u:p@localhost/db",
    superadmin_tg_id=1,
    bot_username="hackit_bot",
    _env_file=None,
)


def test_proxy_is_optional():
    assert Settings(**BASE).telegram_proxy_url == ""


@pytest.mark.parametrize("url", ["socks5://tor:9050", "socks5h://tor:9050", "http://proxy:3128"])
def test_proxy_url_accepted(url):
    assert Settings(**BASE, telegram_proxy_url=url).telegram_proxy_url == url


@pytest.mark.parametrize("url", ["tor:9050", "ftp://tor:9050", "socks5://"])
def test_bad_proxy_url_fails_fast(url):
    with pytest.raises(ValidationError):
        Settings(**BASE, telegram_proxy_url=url)


async def test_bot_without_proxy_has_no_proxy():
    bot = bot_for(Settings(**BASE))
    assert isinstance(bot.session, AiohttpSession)
    assert bot.session.proxy is None
    await bot.session.close()


async def test_bot_uses_proxy_from_settings():
    bot = bot_for(Settings(**BASE, telegram_proxy_url="socks5://tor:9050"))
    assert bot.session.proxy == "socks5://tor:9050"
    await bot.session.close()


async def test_socks_session_can_be_created():
    # без пакета aiohttp-socks aiogram падает только на первом запросе — ловим заранее
    bot = bot_for(Settings(**BASE, telegram_proxy_url="socks5://tor:9050"))
    session = await bot.session.create_session()
    assert not session.closed
    await bot.session.close()


def test_link_proxy_defaults_to_telegram_proxy():
    """Ссылки регистрации ходят через тот же xray, если отдельный прокси не задан."""
    assert Settings(**BASE).effective_link_proxy == ""
    tg = Settings(**BASE, telegram_proxy_url="socks5://xray:1080")
    assert tg.effective_link_proxy == "socks5://xray:1080"
    own = Settings(**BASE, telegram_proxy_url="socks5://xray:1080", link_proxy_url="http://p:3128")
    assert own.effective_link_proxy == "http://p:3128"


def test_bad_link_proxy_fails_fast():
    with pytest.raises(ValidationError, match="LINK_PROXY_URL"):
        Settings(**BASE, link_proxy_url="xray:1080")
