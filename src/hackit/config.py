from functools import lru_cache
from typing import Literal

from pydantic import Field, ValidationInfo, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # hide_input_in_errors: ошибка валидации не печатает значения (секреты из .env)
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)

    bot_token: str
    # Telegram принимает secret_token только из [A-Za-z0-9_-]{1,256} — иначе падаем на старте
    webhook_secret: str = Field(pattern=r"^[A-Za-z0-9_-]{1,256}$")
    public_base_url: str
    database_url: str
    superadmin_tg_id: int = Field(gt=0)
    bot_username: str  # без «@» (снимается); для ссылок t.me/<bot>?start=<token>
    open_registration: bool = False  # без приглашения, но с обязательным входом через Telegram
    demo_enabled: bool = False
    demo_database_url: str = Field(default="", repr=False)
    demo_origin: str = ""
    ai_provider: Literal["gigachat", "proxyapi"] = "gigachat"
    gigachat_credentials: str = ""
    gigachat_scope: str = "GIGACHAT_API_PERS"
    gigachat_model: str = "GigaChat-3-Pro"
    gigachat_ca_bundle: str = ""  # путь к сертификату НУЦ Минцифры
    proxyapi_key: str = ""
    proxyapi_base_url: str = "https://api.proxyapi.ru/anthropic"
    claude_model: str = "claude-haiku-5-5"
    feeds_interval_hours: int = 6
    # web слушает localhost; в контейнере — 0.0.0.0, а наружу порт публикуется на 127.0.0.1
    web_host: str = "127.0.0.1"
    web_port: int = 8080
    # если Telegram API недоступен напрямую (блокировка у хостера) — ходим через прокси,
    # например socks5://xray:1080 (контейнер xray из профиля compose «xray»); пусто — напрямую
    telegram_proxy_url: str = ""
    # прокси для страниц хакатонов и ссылок регистрации, которые с сервера напрямую не
    # открываются (hackrus.ru и т. п.: сначала напрямую, при сбое соединения — через него);
    # пусто — тот же TELEGRAM_PROXY_URL (`effective_link_proxy`)
    link_proxy_url: str = ""
    # webhook — Telegram стучится к нам; polling — сами забираем апдейты (через прокси),
    # когда хостер режет и входящие соединения от Telegram
    telegram_mode: Literal["webhook", "polling"] = "webhook"

    @field_validator("telegram_proxy_url", "link_proxy_url")
    @classmethod
    def _proxy_url(cls, v: str, info: ValidationInfo) -> str:
        v = v.strip()
        if not v:
            return v
        scheme, sep, rest = v.partition("://")
        if not sep or scheme not in {"socks4", "socks5", "socks5h", "http", "https"} or not rest:
            name = (info.field_name or "").upper()
            raise ValueError(f"{name}: нужен socks4/socks5/socks5h/http(s)://хост:порт")
        return v

    @property
    def effective_link_proxy(self) -> str:
        return self.link_proxy_url or self.telegram_proxy_url

    @field_validator("bot_username")
    @classmethod
    def _bot_username(cls, v: str) -> str:
        v = v.strip().removeprefix("@").strip()
        if not v:
            raise ValueError("BOT_USERNAME обязателен (имя бота без «@»)")
        return v


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
