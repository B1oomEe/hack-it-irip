import subprocess
import sys
from pathlib import Path

import pytest
from sqlalchemy import select, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import create_async_engine

from hackit.db.models import (
    ActionState,
    BaseEvent,
    DateProposal,
    Outbox,
    Participation,
    Stage,
    TeamEvent,
)
from hackit.domain.types import PartStatus
from tests.factories import make_participation, make_pool_hack, make_team, make_user
from tests.helpers import msk

ROOT = Path(__file__).resolve().parents[2]


def _alembic(url: str, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-m", "alembic", "-x", f"url={url}", *args],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )


async def _fresh_db(pg_url: str, name: str) -> str:
    mig_url = make_url(pg_url).set(database=name).render_as_string(hide_password=False)
    admin = create_async_engine(pg_url, isolation_level="AUTOCOMMIT")
    async with admin.connect() as conn:
        await conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
        await conn.execute(text(f"CREATE DATABASE {name}"))
    await admin.dispose()
    return mig_url


async def _sql(url: str, *stmts: str) -> list:
    """Выполняет запросы в одной транзакции; возвращает строки последнего."""
    eng = create_async_engine(url)
    try:
        async with eng.begin() as conn:
            res = None
            for st in stmts:
                res = await conn.execute(text(st))
            return list(res.all()) if res is not None and res.returns_rows else []
    finally:
        await eng.dispose()


_USER = "INSERT INTO \"user\" (id, display_name) VALUES (1, 'u')"
_HACK = (
    "INSERT INTO hackathon (id, status, submitted_by, source_url, title, tags) "
    "VALUES ({id}, '{status}', 1, 'https://e.org/{id}', 'h', '{{}}')"
)


async def test_migration_upgrades_empty_db(pg_url):
    mig_url = await _fresh_db(pg_url, "migtest")

    up = _alembic(mig_url, "upgrade", "head")
    assert up.returncode == 0, up.stderr
    check = _alembic(mig_url, "check")
    assert check.returncode == 0, check.stdout + check.stderr
    # CHECK статуса пересоздан со значением archived (alembic check CHECK не сравнивает)
    rows = await _sql(
        mig_url,
        _USER,
        _HACK.format(id=1, status="archived"),
        "SELECT status FROM hackathon",
    )
    assert rows == [("archived",)]


async def test_migration_0005_on_existing_data(pg_url):
    mig_url = await _fresh_db(pg_url, "migtest5")
    up = _alembic(mig_url, "upgrade", "0004")
    assert up.returncode == 0, up.stderr
    await _sql(
        mig_url,
        _USER,
        *(f"INSERT INTO team (id, name, captain_id) VALUES ({i}, 't{i}', 1)" for i in (3, 1, 2)),
        _HACK.format(id=1, status="pool"),
    )
    with pytest.raises(IntegrityError):
        await _sql(mig_url, "UPDATE hackathon SET status='archived'")

    up = _alembic(mig_url, "upgrade", "head")
    assert up.returncode == 0, up.stderr
    rows = await _sql(mig_url, "SELECT id, color FROM team ORDER BY id")
    assert rows == [(1, 0), (2, 1), (3, 2)]
    rows = await _sql(
        mig_url,
        "UPDATE hackathon SET status='archived', registration_closes_at=now()",
        "SELECT status FROM hackathon",
    )
    assert rows == [("archived",)]

    down = _alembic(mig_url, "downgrade", "0004")
    assert down.returncode == 0, down.stderr
    assert await _sql(mig_url, "SELECT status FROM hackathon") == [("pool",)]
    cols = await _sql(
        mig_url,
        "SELECT table_name, column_name FROM information_schema.columns "
        "WHERE (table_name, column_name) IN "
        "(('team', 'color'), ('hackathon', 'registration_closes_at'))",
    )
    assert cols == []
    with pytest.raises(IntegrityError):
        await _sql(mig_url, "UPDATE hackathon SET status='archived'")


async def _setup(session):
    captain = await make_user(session)
    team = await make_team(session, captain)
    hack = await make_pool_hack(
        session,
        stages=[{"title": "Отбор", "events": [{"title": "Заявка", "due_at": msk(2026, 11, 1)}]}],
    )
    part = await make_participation(session, team, hack)
    return captain, team, hack, part


async def test_participation_unique_per_team_and_hack(session):
    _, team, hack, _ = await _setup(session)
    session.add(Participation(team_id=team.id, hackathon_id=hack.id, status=PartStatus.considering))
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_action_state_unique(session):
    captain, _, hack, part = await _setup(session)
    stage_id = (await session.get(type(hack), hack.id)).id
    from sqlalchemy import select

    from hackit.db.models import Stage

    stage = (
        await session.execute(select(Stage).where(Stage.hackathon_id == stage_id))
    ).scalar_one()
    te = TeamEvent(participation_id=part.id, stage_id=stage.id, title="x", kind="team")
    session.add(te)
    await session.flush()
    session.add(ActionState(team_event_id=te.id, user_id=captain.id))
    await session.flush()
    session.add(ActionState(team_event_id=te.id, user_id=captain.id))
    with pytest.raises(IntegrityError):
        await session.flush()


@pytest.mark.parametrize("both", [False, True])
async def test_date_proposal_requires_exactly_one_target(session, both):
    captain, _, hack, part = await _setup(session)
    stage = (await session.execute(select(Stage).where(Stage.hackathon_id == hack.id))).scalar_one()
    te = TeamEvent(participation_id=part.id, stage_id=stage.id, title="x", kind="team")
    be = (await session.execute(select(BaseEvent))).scalars().first()
    session.add(te)
    await session.flush()
    session.add(
        DateProposal(
            team_event_id=te.id if both else None,
            base_event_id=be.id if both else None,
            proposer_id=captain.id,
            comment="c",
            status="pending",
        )
    )
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_outbox_dedup_key_unique(session):
    def mk():
        return Outbox(
            dedup_key="k", chat_id=1, method="message", payload={}, send_after=msk(2026, 1, 1)
        )

    session.add(mk())
    await session.flush()
    session.add(mk())
    with pytest.raises(IntegrityError):
        await session.flush()
