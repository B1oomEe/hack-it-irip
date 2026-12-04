"""Загрузка страницы анонса (порт `fetchPage`/`resolveLink` из `worker/extract.ts`).

Правила: браузерные заголовки; редиректы вручную (каждый переход — `assert_public_url`);
таймаут 20 с (ссылок — 12 с, соединение — 6 с); локальные и приватные адреса (localhost,
127/10/192.168/172.16-31, 169.254, *.local) → `ImportFailed`; не-2xx или не HTML →
`ImportFailed`.

Прокси (`configure_proxy`, на сервере — xray): часть сайтов с VPS не открывается вовсе —
TCP до них не доходит (2026-11-01: `hackrus.ru`, редиректы «Хакатоны.рус», с хоста и из
контейнера — таймаут соединения на 80 и 443, через xray — 301 на сайт организатора). Хост,
до которого прямое соединение не установилось, повторяется через прокси и следующие
`DIRECT_DOWN_FOR` секунд идёт сразу через него.
"""

import asyncio
import logging
import re
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from urllib.parse import urlsplit

import httpx

from hackit.importer.errors import ImportFailed, NonPublicAddress  # noqa: F401
from hackit.importer.netguard import assert_public_url

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Page:
    final_url: str
    html: str


_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/140.0 Safari/537.36"
)
_HEADERS = {
    "user-agent": _UA,
    "accept": "text/html,application/xhtml+xml,*/*;q=0.8",
    "accept-language": "ru-RU,ru;q=0.9,en;q=0.5",
}
PAGE_TIMEOUT = 20.0
LINK_TIMEOUT = 12.0
CONNECT_TIMEOUT = 6.0
MAX_HOPS = 5
RESOLVE_ATTEMPTS = 2  # раскрытие ссылки: столько попыток при сетевой ошибке
RETRY_PAUSE = 1.0
DIRECT_DOWN_FOR = 600.0  # сек: хост без прямого соединения — сразу через прокси

_proxy: str | None = None
_direct_down: dict[str, float] = {}  # хост → monotonic последнего сбоя соединения


def configure_proxy(url: str | None) -> None:
    """Прокси для страниц и ссылок, которые с сервера напрямую не открываются (`socks5://…`,
    `http://…`); пусто — только напрямую. Зовут `web_main`/`worker_main` при старте."""
    global _proxy
    _proxy = (url or "").strip() or None
    _direct_down.clear()


@asynccontextmanager
async def _clients(
    timeout: float,
) -> AsyncIterator[tuple[httpx.AsyncClient, httpx.AsyncClient | None]]:
    """(прямой клиент, клиент через прокси или None)."""
    t = httpx.Timeout(timeout, connect=CONNECT_TIMEOUT)
    async with httpx.AsyncClient(headers=_HEADERS, follow_redirects=False, timeout=t) as c:
        if _proxy is None:
            yield c, None
            return
        async with httpx.AsyncClient(
            headers=_HEADERS, follow_redirects=False, timeout=t, proxy=_proxy
        ) as pc:
            yield c, pc


def _public_url(raw: str) -> str:
    text = (raw or "").strip()
    if not text:
        raise ImportFailed("Нужна ссылка на страницу хакатона")
    if "://" not in text:
        text = f"https://{text}"
    try:
        parts = urlsplit(text)
        host = parts.hostname or ""
    except ValueError:
        raise ImportFailed("Это не похоже на ссылку") from None
    if parts.scheme not in ("http", "https") or not host:
        raise ImportFailed("Ссылка должна начинаться с http:// или https://")
    return text


async def _hop(c: httpx.AsyncClient, pc: httpx.AsyncClient | None, url: str) -> httpx.Response:
    """Один запрос: напрямую, а если соединение не установилось и есть прокси — через него."""
    host = urlsplit(url).hostname or ""
    if (
        pc is not None
        and time.monotonic() - _direct_down.get(host, -DIRECT_DOWN_FOR) < DIRECT_DOWN_FOR
    ):
        return await pc.get(url)
    try:
        return await c.get(url)
    except (httpx.ConnectError, httpx.ConnectTimeout) as e:
        if pc is None:
            raise
        _direct_down[host] = time.monotonic()
        log.info("%s напрямую не открылся (%r) — через прокси", host, e)
        return await pc.get(url)


async def _get(
    c: httpx.AsyncClient, url: str, pc: httpx.AsyncClient | None = None
) -> httpx.Response:
    """GET с ручными редиректами: каждый переход проверяется на публичность."""
    for _ in range(MAX_HOPS + 1):
        await assert_public_url(url)
        res = await _hop(c, pc, url)
        loc = res.headers.get("location")
        if res.is_redirect and loc:
            try:
                url = str(httpx.URL(url).join(loc))
            except httpx.InvalidURL:
                raise ImportFailed("Страница перенаправляет на неверный адрес") from None
            continue
        return res
    raise ImportFailed("Слишком много перенаправлений")


async def fetch(url: str) -> Page:
    target = _public_url(url)
    try:
        async with _clients(PAGE_TIMEOUT) as (c, pc):
            res = await _get(c, target, pc)
    except httpx.HTTPError as e:
        log.info("страница %s не открылась: %r", target, e)
        raise ImportFailed("Страница не открылась: сайт не ответил") from None
    if not res.is_success:
        raise ImportFailed(f"Страница не открылась: сайт ответил {res.status_code}")
    ctype = res.headers.get("content-type", "")
    if ctype and not re.search(r"text/html|text/plain|application/xhtml", ctype, re.I):
        raise ImportFailed("По ссылке не страница, а файл — нужен адрес анонса")
    return Page(final_url=str(res.url), html=res.text)


async def resolve_redirects(url: str) -> str | None:
    """Конечный адрес после редиректов (`hackrus.ru/130301` → страница регистрации) — адрес
    последнего ответа, даже не-2xx (сайт организатора может отвечать 4xx роботам, а ссылка
    всё равно его). Не публичный адрес (в т.ч. после редиректа) → `None`. Сетевая ошибка —
    ещё попытка (`RESOLVE_ATTEMPTS`, прокси — см. модуль); не вышло → исходный `url` и
    предупреждение в лог (такую ссылку агрегатора `registration.has_registration` не
    примет — хак останется на ревью)."""
    last: Exception | None = None
    for attempt in range(RESOLVE_ATTEMPTS):
        try:
            async with _clients(LINK_TIMEOUT) as (c, pc):
                res = await _get(c, url, pc)
        except NonPublicAddress:
            return None
        except (httpx.HTTPError, ImportFailed) as e:
            last = e
            if attempt + 1 < RESOLVE_ATTEMPTS:
                await asyncio.sleep(RETRY_PAUSE)
            continue
        except Exception:
            log.exception("ссылка %s: сбой раскрытия", url)
            return url
        final = str(res.url)
        if not res.is_success:
            log.info("ссылка %s → %s: ответ %s", url, final, res.status_code)
        return final
    log.warning("ссылка %s не раскрылась за %s попытки: %r", url, RESOLVE_ATTEMPTS, last)
    return url
