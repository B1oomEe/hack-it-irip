"""Отдельные соединения и реальные коммиты в изолированной схеме тестовой PostgreSQL."""

import asyncio

import pytest
from sqlalchemy import func, select
from sqlalchemy.schema import CreateSchema, DropSchema

from hackit import clock
from hackit.db.base import Base, make_sessionmaker
from hackit.db.models import Team
from hackit.domain import submissions as sub
from hackit.domain import teams
from hackit.domain.errors import Conflict, Forbidden
from tests.factories import actor, make_submission_case


@pytest.fixture
async def committed(engine):
    schema = "submission_race"
    db = engine.execution_options(schema_translate_map={None: schema})
    async with db.begin() as conn:
        await conn.execute(CreateSchema(schema))
        await conn.run_sync(Base.metadata.create_all)
    try:
        sessions = make_sessionmaker(db)
        async with sessions.begin() as s:
            k, u, p, a, _ = await make_submission_case(s)
        yield sessions, k, u, p, a
    finally:
        async with db.begin() as conn:
            await conn.execute(DropSchema(schema, cascade=True))


async def test_first_writes_do_not_duplicate_list_or_item(committed):
    sessions, k, u, p, a = committed

    async def create():
        async with sessions.begin() as s:
            return await sub.add_item(
                s, actor(k), p.id, a, title="Слайды", assignee_id=u.id, revision=0
            )

    results = await asyncio.gather(create(), create(), return_exceptions=True)
    assert sum(isinstance(x, Conflict) for x in results) == 1
    async with sessions() as s:
        v = await sub.get_view(s, actor(k), p.id, a)
        assert v.total == v.revision == 1 and v in results


async def wait_for_lock(holder, pid):
    # Проверим именно ожидание блокировки, не угадываем его по задержке CI.
    async with asyncio.timeout(5):
        while not await holder.scalar(select(func.cardinality(func.pg_blocking_pids(pid)))):
            await asyncio.sleep(0.01)


async def test_captain_waiter_loses_rights_even_with_cached_team(committed):
    sessions, k, u, p, a = committed
    async with sessions() as holder, sessions() as waiter:
        cached = await waiter.get(Team, p.team_id)
        assert cached.captain_id == k.id
        pid = await waiter.scalar(select(func.pg_backend_pid()))
        await teams.transfer_captain(holder, actor(k), p.team_id, u.id)
        task = asyncio.create_task(
            sub.add_item(waiter, actor(k), p.id, a, title="Демо", assignee_id=k.id, revision=0)
        )
        await wait_for_lock(holder, pid)
        await holder.commit()
        with pytest.raises(Forbidden):
            await task


@pytest.mark.parametrize("confirm_first", [True, False])
async def test_concurrent_replacement_never_confirms_unseen_url(committed, confirm_first):
    sessions, k, u, p, a = committed
    first, second = "https://example.org/a", "https://example.org/b"
    async with sessions.begin() as s:
        v = await sub.add_item(s, actor(k), p.id, a, title="Слайды", assignee_id=u.id, revision=0)
        item = v.items[0].id
        await sub.set_link(s, actor(u), p.id, a, item, url=first, revision=1)

    async def confirm(s):
        return await sub.confirm(s, actor(k), p.id, a, revision=2, now=clock.now())

    async def replace(s):
        return await sub.set_link(s, actor(u), p.id, a, item, url=second, revision=2)

    async with sessions() as holder, sessions() as waiter:
        assert (await sub.get_view(waiter, actor(k), p.id, a)).items[0].url == first
        await waiter.commit()
        pid = await waiter.scalar(select(func.pg_backend_pid()))
        lead, follow = (confirm, replace) if confirm_first else (replace, confirm)
        await lead(holder)
        task = asyncio.create_task(follow(waiter))
        await wait_for_lock(holder, pid)
        await holder.commit()
        if confirm_first:
            await task
            await waiter.commit()
        else:
            with pytest.raises(Conflict):
                await task
    async with sessions() as s:
        fresh = await sub.get_view(s, actor(k), p.id, a)
        assert fresh.revision == 3 and fresh.items[0].url == second
        assert fresh.confirmed_at is None
