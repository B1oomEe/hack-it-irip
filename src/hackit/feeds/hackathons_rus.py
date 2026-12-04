"""«Хакатоны.рус»: JSON ленты Tilda (feeds.tildacdn.com/api/getfeed, feeduid 617755803461,
recid 488755787, `filters[date][>]=now`). Порт `fetchSuggestions`.

Поле `date` поста — по факту конец регистрации («Регистрация до 4 ноября» на странице):
идёт и в `until`, и в `registration_closes`. Закреплённые посты стоят в начале выдачи с
условными далёкими датами (2027-11-15, 2028-10-19) — дату дальше `FAR_AHEAD` от сегодня
`feeds.runner` не считает дедлайном."""

import html
import time
from datetime import date

import httpx

from hackit.feeds.base import FeedItem

FEED_URL = "https://feeds.tildacdn.com/api/getfeed/"
FEED_UID = "617755803461"
FEED_REC = "488755787"
SIZE = 30


def parse(data: dict) -> list[FeedItem]:
    """Посты Tilda → записи; без названия, ссылки или даты — пропускаются."""
    out: list[FeedItem] = []
    posts = data.get("posts")
    for p in posts if isinstance(posts, list) else []:
        if not isinstance(p, dict):
            continue
        title = html.unescape(str(p.get("title") or "")).strip()
        url = str(p.get("url") or "").strip()
        raw_date = str(p.get("date") or "")[:10]
        if not (title and url and raw_date):
            continue
        try:
            until = date.fromisoformat(raw_date)
        except ValueError:
            continue
        out.append(FeedItem(HackathonsRusFeed.name, url, title, until, registration_closes=until))
    return out


class HackathonsRusFeed:
    name = "хакатоны.рус"

    async def fetch(self) -> list[FeedItem]:
        params = {
            "feeduid": FEED_UID,
            "recid": FEED_REC,
            "c": str(int(time.time() * 1000)),
            "size": str(SIZE),
            "sort[date]": "asc",
            "filters[date][>]": "now",
        }
        async with httpx.AsyncClient(timeout=20) as client:
            r = await client.get(FEED_URL, params=params, headers={"accept": "application/json"})
            r.raise_for_status()
            return parse(r.json())
