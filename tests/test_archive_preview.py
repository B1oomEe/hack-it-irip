import importlib.util
from datetime import date
from pathlib import Path

from sqlalchemy import select

from hackit.db.models import Hackathon
from hackit.domain.types import HackStatus
from tests.factories import make_participation, make_pool_hack, make_team, make_user
from tests.helpers import msk

_spec = importlib.util.spec_from_file_location(
    "archive_preview", Path(__file__).parents[1] / "scripts" / "archive_preview.py"
)
ap = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ap)

NOW = msk(2026, 11, 10, 12, 0)


async def test_archive_preview_lists_only_expired(session):
    taken = await make_pool_hack(
        session, stages=[], title="Взятый", registration_closes_at=msk(2026, 11, 1)
    )
    await make_participation(session, await make_team(session, await make_user(session)), taken)
    by_start = await make_pool_hack(
        session, stages=[], title="По старту", starts_on=date(2026, 11, 5)
    )
    await make_pool_hack(session, stages=[], title="Открытый", starts_on=date(2026, 12, 1))
    await make_pool_hack(session, stages=[], title="Без дат")
    await make_pool_hack(
        session,
        stages=[],
        title="На ревью",
        status=HackStatus.review,
        registration_closes_at=msk(2026, 11, 1),
    )

    rows = await ap.preview(session, NOW)
    assert [(r.id, r.title, r.source, r.taken) for r in rows] == [
        (taken.id, "Взятый", "hack", True),
        (by_start.id, "По старту", "start", False),
    ]
    assert rows[1].at == msk(2026, 11, 5, 23, 59)
    lines = ap.render(rows)
    assert lines[-1] == "уйдёт в архив: 2"
    assert "Взятый" in lines[0] and "участия: да" in lines[0]
    # только чтение: статусы не тронуты
    statuses = set(await session.scalars(select(Hackathon.status)))
    assert HackStatus.archived not in statuses
