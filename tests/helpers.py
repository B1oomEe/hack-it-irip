from contextlib import asynccontextmanager
from datetime import datetime

from sqlalchemy import select

from hackit.clock import MSK
from hackit.db.models import Outbox
from hackit.notify.messages import Msg, payload_to_msg


def msk(y: int, m: int, d: int, h: int = 0, mi: int = 0) -> datetime:
    return datetime(y, m, d, h, mi, tzinfo=MSK)


async def outbox_rows(s, prefix: str = "") -> list[Outbox]:
    """Строки outbox, чей dedup_key начинается с prefix, по id."""
    stmt = select(Outbox).where(Outbox.dedup_key.startswith(prefix)).order_by(Outbox.id)
    return list(await s.scalars(stmt))


async def outbox_row(s, key: str) -> Outbox | None:
    return await s.scalar(select(Outbox).where(Outbox.dedup_key == key))


def row_msg(row: Outbox) -> Msg:
    return payload_to_msg(row.payload)


class SessionMakerSpy:
    """«sessionmaker» поверх тестовой сессии; считает открытые сессии — сетевые вызовы
    (extract → страница, ИИ) должны идти, когда ни одна не открыта."""

    def __init__(self, session):
        self.session = session
        self.open = 0
        self.opened = 0

    @asynccontextmanager
    async def __call__(self):
        self.open += 1
        self.opened += 1
        try:
            yield self.session
        finally:
            self.open -= 1
