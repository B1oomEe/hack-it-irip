"""Проверяем DDL Alembic на пустой PostgreSQL и на данных предыдущей версии."""

import os
import subprocess
import sys
from pathlib import Path

import pytest
from sqlalchemy import inspect, select, text
from testcontainers.community.postgres import PostgresContainer

from hackit.db.base import make_engine, make_sessionmaker
from hackit.db.models import Note, ParticipationCase, Submission
from hackit.domain import submissions
from hackit.domain.types import NoteKind
from tests.factories import actor, make_submission_case


@pytest.fixture
async def database():
    with PostgresContainer("postgres:16-alpine", driver="asyncpg") as pg:
        url = pg.get_connection_url()
        engine = make_engine(url)

        def migrate(direction, target):
            subprocess.run(
                [sys.executable, "-m", "alembic", direction, target],
                check=True,
                cwd=Path(__file__).resolve().parents[1],
                env={**os.environ, "ALEMBIC_URL": url},
            )

        try:
            yield engine, migrate
        finally:
            await engine.dispose()


def check_constraints(connection):
    db = inspect(connection)
    for table, columns, references in [
        ("submission", ["participation_id", "case_id"], {"participation", "case", "user"}),
        ("submission_item", ["submission_id", "title_key"], {"submission", "user"}),
    ]:
        assert columns in [u["column_names"] for u in db.get_unique_constraints(table)]
        assert {fk["referred_table"] for fk in db.get_foreign_keys(table)} == references


async def test_empty_upgrade_to_head(database):
    engine, migrate = database
    migrate("upgrade", "head")
    async with engine.connect() as conn:
        assert await conn.scalar(text("SELECT version_num FROM alembic_version")) == "0008"
        await conn.run_sync(check_constraints)


async def test_existing_participation_survives_upgrade_downgrade_upgrade(database):
    engine, migrate = database
    sessions = make_sessionmaker(engine)
    migrate("upgrade", "0007")
    async with sessions.begin() as s:
        k, u, part, case, other = await make_submission_case(s)
        note = Note(participation_id=part.id, author_id=u.id, kind=NoteKind.note, text="Встреча")
        s.add(note)

    async def check_old_data():
        async with sessions() as s:
            assert (await s.get(Note, note.id)).text == "Встреча"
            selected = select(ParticipationCase.case_id).where(
                ParticipationCase.participation_id == part.id
            )
            assert set(await s.scalars(selected)) == {case, other}

    migrate("upgrade", "head")
    await check_old_data()
    async with sessions.begin() as s:
        assert await s.scalar(select(Submission.id)) is None
        await submissions.add_item(
            s, actor(k), part.id, case, title="Прототип", assignee_id=u.id, revision=0
        )
    async with sessions() as s:
        view = await submissions.get_view(s, actor(u), part.id, case)
        assert view.items[0].can_edit_link and view.items[0].title == "Прототип"

    # При откате теряются только новые таблицы, а не само участие, выбор или заметки.
    migrate("downgrade", "0007")
    async with engine.connect() as conn:
        tables = await conn.run_sync(lambda c: inspect(c).get_table_names())
        assert not {"submission", "submission_item"}.intersection(tables)
    await check_old_data()
    migrate("upgrade", "head")
    await check_old_data()
    async with engine.connect() as conn:
        await conn.run_sync(check_constraints)
