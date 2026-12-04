from dataclasses import dataclass
from datetime import date
from typing import Protocol


@dataclass(frozen=True)
class FeedItem:
    """Запись ленты. `until` — дата карточки (прошла — запись пропускается); у
    «Хакатоны.рус» это конец регистрации, он же в `registration_closes` (черновику без своего
    дедлайна — `feeds.runner`)."""

    source: str
    url: str
    title: str
    until: date | None = None
    registration_closes: date | None = None


class Feed(Protocol):
    name: str

    async def fetch(self) -> list[FeedItem]: ...
