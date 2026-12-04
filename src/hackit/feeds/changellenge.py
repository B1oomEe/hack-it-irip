"""Changellenge: отрисованный список (Playwright), только хакатоны, кеш на 6 часов.

Список рисуется скриптом, статический HTML карточек не содержит. Сайт фильтр
`type_activity-is-hackathon` в адресе не всегда применяет (при съёмке в выдаче были
конкурсы и стажировки), поэтому карточки дополнительно отбираются по слову «хакатон»/«hack»."""

import logging
import re
import time
from urllib.parse import urljoin, urlsplit, urlunsplit

from selectolax.lexbor import LexborHTMLParser as HTMLParser

from hackit.feeds.base import FeedItem
from hackit.importer import render as render_mod

FEED_URL = "https://changellenge.com/event/filter/type_activity-is-hackathon/apply/"
BASE = "https://changellenge.com/"
CACHE_TTL = 6 * 60 * 60
_HACK = re.compile(r"хакатон|hackathon|hack", re.I)

log = logging.getLogger(__name__)
_cache: tuple[float, list[FeedItem]] | None = None


def parse(page: str) -> list[FeedItem]:
    out: list[FeedItem] = []
    seen: set[str] = set()
    for art in HTMLParser(page).css("article.event-card"):
        a = art.css_first("a.event-card__link[href]")
        if a is None:
            continue
        title_node = art.css_first(".event-card__title")
        title = (title_node.text(strip=True) if title_node else "") or (
            a.attributes.get("aria-label") or ""
        ).strip()
        sub = art.css_first(".event-card__subtitle")
        if not title or not _HACK.search(f"{title} {sub.text() if sub else ''}"):
            continue
        parts = urlsplit(urljoin(BASE, a.attributes.get("href") or ""))
        url = urlunsplit((parts.scheme, parts.netloc, parts.path, "", ""))
        if url in seen:
            continue
        seen.add(url)
        out.append(FeedItem(ChangellengeFeed.name, url, title, None))
    return out


class ChangellengeFeed:
    name = "changellenge"

    async def fetch(self) -> list[FeedItem]:
        global _cache
        if _cache is not None and time.monotonic() - _cache[0] < CACHE_TTL:
            return list(_cache[1])
        items = parse(await render_mod.render(FEED_URL))
        if items:
            _cache = (time.monotonic(), items)
        else:
            log.warning(
                "Changellenge: в отрисованной странице нет хакатонов (разметка изменилась?)"
            )
        return list(items)
