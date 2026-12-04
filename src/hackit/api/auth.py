"""Проверка initData Telegram Mini App (HMAC по правилам Telegram)."""

import hashlib
import hmac
import json
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qsl

_FUTURE_SKEW = timedelta(minutes=5)
# Telegram подписывает initData один раз — при открытии окна; десктопный клиент держит окно
# (и подпись) днями, переоткрытие подпись не обновляет. 24 ч отрезали живых пользователей.
INIT_DATA_MAX_AGE = timedelta(days=30)


class InvalidInitData(Exception):
    """initData подделан, просрочен или повреждён."""


@dataclass(frozen=True)
class TgUser:
    id: int
    username: str | None
    first_name: str


def validate_init_data(
    init_data: str,
    bot_token: str,
    now: datetime,
    max_age: timedelta = INIT_DATA_MAX_AGE,
) -> TgUser:
    """Секрет = HMAC_SHA256(key="WebAppData", msg=bot_token); подпись — по отсортированным
    `key=value` без `hash`, через `\\n`. Просроченный `auth_date` отвергается."""
    pairs = parse_qsl(init_data, keep_blank_values=True)
    fields = dict(pairs)
    got_hash = fields.pop("hash", None)
    if not got_hash:
        raise InvalidInitData("нет hash")
    check = "\n".join(f"{k}={v}" for k, v in sorted(fields.items()))
    secret = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
    want = hmac.new(secret, check.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(want.encode(), got_hash.encode()):
        raise InvalidInitData("неверная подпись")

    try:
        auth_date = datetime.fromtimestamp(int(fields["auth_date"]), tz=UTC)
    except (KeyError, ValueError, OverflowError) as e:
        raise InvalidInitData("нет auth_date") from e
    if now - auth_date > max_age or auth_date - now > _FUTURE_SKEW:
        raise InvalidInitData("auth_date вне допустимого окна")

    try:
        user = json.loads(fields["user"])
        return TgUser(
            id=int(user["id"]),
            username=user.get("username") or None,
            first_name=str(user.get("first_name") or ""),
        )
    except (KeyError, ValueError, TypeError) as e:
        raise InvalidInitData("нет user") from e
