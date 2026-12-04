"""Только чтение: какие хаки из `pool` уйдут в архив на первом тике воркера
(`pool.archive_expired`) — id, название, эффективный дедлайн регистрации, источник,
есть ли участия команд; в конце — сколько всего. Сессия откатывается, ничего не пишется.

На сервере (в образе нет `scripts/`, скрипт идёт через stdin):
    $C run --rm -T web python - < scripts/archive_preview.py
"""

import asyncio
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.db.models import Hackathon, Participation
from hackit.domain import registration
from hackit.domain.types import HackStatus, RegSource


@dataclass(frozen=True)
class Row:
    id: int
    title: str
    at: datetime
    source: RegSource
    taken: bool


async def preview(s: AsyncSession, now: datetime) -> list[Row]:
    """Хаки `pool` с эффективным дедлайном < now, по дедлайну ↑, затем id."""
    hacks = list(
        await s.scalars(
            select(Hackathon).where(Hackathon.status == HackStatus.pool).order_by(Hackathon.id)
        )
    )
    dls = await registration.deadlines(s, hacks)
    closed = [
        (h, dl)
        for h in hacks
        if (dl := dls[h.id]) is not None and registration.is_closed(dl.at, now)
    ]
    ids = [h.id for h, _ in closed]
    taken = set(
        await s.scalars(
            select(Participation.hackathon_id).where(Participation.hackathon_id.in_(ids))
        )
    )
    rows = [Row(h.id, h.title, dl.at, dl.source, h.id in taken) for h, dl in closed]
    return sorted(rows, key=lambda r: (r.at, r.id))


def render(rows: list[Row]) -> list[str]:
    lines = [
        f"{r.id}\t{r.title}\t{clock.to_msk(r.at):%Y-%m-%d %H:%M} МСК\t{r.source}\t"
        f"участия: {'да' if r.taken else 'нет'}"
        for r in rows
    ]
    return [*lines, f"уйдёт в архив: {len(rows)}"]


async def main() -> None:
    from hackit.config import get_settings
    from hackit.db.base import make_engine, make_sessionmaker

    engine = make_engine(get_settings().database_url)
    try:
        async with make_sessionmaker(engine)() as s:
            try:
                rows = await preview(s, clock.now())
            finally:
                await s.rollback()
    finally:
        await engine.dispose()
    print("\n".join(render(rows)))


if __name__ == "__main__":
    asyncio.run(main())
