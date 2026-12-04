import re
import unicodedata
from datetime import UTC, datetime, time
from zoneinfo import ZoneInfo

MSK = ZoneInfo("Europe/Moscow")

_QUIET_FROM = time(23, 0)
_QUIET_TO = time(9, 0)


def now() -> datetime:
    return datetime.now(UTC)


def to_msk(dt: datetime) -> datetime:
    return dt.astimezone(MSK)


_DASHES = dict.fromkeys(map(ord, "‐‑‒–—−﹣－"), "-")
_DATE_SPACE_TIME = re.compile(r"^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})")


def normalize_date_str(value: str) -> str:
    """Даты от ИИ приходят с юникод-дефисами, полноширинными цифрами и пробелом вместо T."""
    value = unicodedata.normalize("NFKC", value).translate(_DASHES).strip()
    return _DATE_SPACE_TIME.sub(r"\1T\2", value)


def parse_local(value: str) -> datetime:
    """'YYYY-MM-DD' -> 23:59 МСК; 'YYYY-MM-DDTHH:MM' -> это время МСК. Результат aware.
    Со смещением ('…Z', '…+00:00') — тот же момент, переведённый в МСК."""
    value = normalize_date_str(value)
    if "T" in value:
        dt = datetime.fromisoformat(value)
        return dt.astimezone(MSK) if dt.tzinfo is not None else dt.replace(tzinfo=MSK)
    d = datetime.fromisoformat(value)
    return d.replace(hour=23, minute=59, tzinfo=MSK)


def canonical_date_str(value: str) -> str:
    """Строка даты черновика в формате, который понимают сервер и редактор:
    'YYYY-MM-DD' или 'YYYY-MM-DDTHH:MM' (МСК). Неразборчивое возвращается как есть —
    его покажет и попросит исправить редактор."""
    norm = normalize_date_str(value)
    try:
        dt = parse_local(norm)
    except ValueError:
        return value
    return dt.strftime("%Y-%m-%dT%H:%M") if "T" in norm else dt.strftime("%Y-%m-%d")


def is_quiet(dt: datetime) -> bool:
    t = to_msk(dt).time()
    return t >= _QUIET_FROM or t < _QUIET_TO
