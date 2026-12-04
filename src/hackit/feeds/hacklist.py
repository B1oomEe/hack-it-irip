"""Hacklist.ru: у сайта нет RSS/JSON (rss.xml, feed.xml → 404), главная — серверный
HTML (Next.js) со списком карточек `<article>`: `h3 > a[href=/itevents/<slug>/]` и
`<time dateTime="YYYY-MM-DD">` (дата начала).

Карточки без `<time>` пропускаются: на главной за датированными идёт хвост недатированных
`/itevents/` — магистратуры, исследования, прошлые выпуски (аудит 2026-11-01: ни одного
живого хакатона среди них), у их страниц нет ни кнопки «Участвовать», ни даты."""

from datetime import date
from urllib.parse import urljoin

import httpx
from selectolax.lexbor import LexborHTMLParser as HTMLParser

from hackit.feeds.base import FeedItem

BASE = "https://hacklist.ru/"


def parse(page: str) -> list[FeedItem]:
    out: list[FeedItem] = []
    seen: set[str] = set()
    for art in HTMLParser(page).css("article"):
        a = art.css_first("h3 a[href]")
        if a is None:
            continue
        title = a.text(strip=True)
        url = urljoin(BASE, a.attributes.get("href") or "")
        if not title or "/itevents/" not in url or url in seen:
            continue
        t = art.css_first("time")
        try:
            until = date.fromisoformat(((t.attributes.get("datetime") if t else "") or "")[:10])
        except ValueError:
            continue  # без даты — не анонс (см. docstring модуля)
        seen.add(url)
        out.append(FeedItem(HacklistFeed.name, url, title, until))
    return out


class HacklistFeed:
    name = "hacklist"

    async def fetch(self) -> list[FeedItem]:
        async with httpx.AsyncClient(timeout=20, follow_redirects=True) as client:
            r = await client.get(BASE, headers={"user-agent": "Mozilla/5.0", "accept": "text/html"})
            r.raise_for_status()
            return parse(r.text)
