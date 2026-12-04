import asyncio
from datetime import timedelta

import pytest
from sqlalchemy import select, update

from hackit.db.base import make_sessionmaker
from hackit.db.models import ImportJob
from hackit.domain import imports
from hackit.domain.errors import Conflict, NotFound
from hackit.domain.types import Actor, ImportStatus, ImportStep
from tests.factories import make_user
from tests.helpers import msk


def _actor(u) -> Actor:
    return Actor(u.id, False)


async def _age(session, job: ImportJob, delta: timedelta) -> None:
    """Сдвинуть created_at задачи в прошлое относительно времени транзакции."""
    await session.execute(
        update(ImportJob)
        .where(ImportJob.id == job.id)
        .values(created_at=ImportJob.created_at - delta)
    )
    await session.refresh(job)


async def test_start_creates_running_job(session):
    u = await make_user(session)
    job = await imports.start(session, _actor(u), "https://h.example.org/a")
    assert job.id is not None
    assert (job.user_id, job.url, job.status) == (u.id, "https://h.example.org/a", "running")
    assert job.step is None and job.steps_done == [] and job.result is None and job.error == ""


async def test_start_reuses_running_job(session):
    u, other = await make_user(session), await make_user(session)
    first = await imports.start(session, _actor(u), "https://h.example.org/a")
    again = await imports.start(session, _actor(u), "https://www.h.example.org/a/")
    assert again.id == first.id  # одна задача (Playwright) на пользователя
    assert await imports.active(session, _actor(u)) is not None
    with pytest.raises(Conflict, match="ещё разбирается"):
        await imports.start(session, _actor(u), "https://h.example.org/b")  # чужой черновик
    with pytest.raises(Conflict):
        await imports.start(session, _actor(u), "http://[")  # кривая ссылка — не 500
    foreign = await imports.start(session, _actor(other), "https://h.example.org/a")
    assert foreign.id != first.id

    await _age(session, first, timedelta(seconds=91))  # зависшая — не мешает новой
    fresh = await imports.start(session, _actor(u), "https://h.example.org/b")
    assert fresh.id != first.id

    await imports.finish(session, fresh.id, {"draft": None})
    newer = await imports.start(session, _actor(u), "https://h.example.org/c")
    assert newer.id not in (first.id, fresh.id)  # готовая не переиспользуется


async def test_steps_finish_and_fail(session):
    u = await make_user(session)
    job = await imports.start(session, _actor(u), "https://h.example.org/a")
    await imports.set_step(session, job.id, ImportStep.fetch)
    await imports.set_step(session, job.id, ImportStep.ai)
    await session.refresh(job)
    assert (job.step, job.steps_done) == (ImportStep.ai, ["fetch"])

    await imports.finish(session, job.id, {"draft": {"title": "X"}, "duplicates": []})
    await session.refresh(job)
    assert job.status == ImportStatus.done
    assert (job.step, job.steps_done) == (None, ["fetch", "ai"])
    assert job.result == {"draft": {"title": "X"}, "duplicates": []}

    other = await imports.start(session, _actor(u), "https://h.example.org/b")
    await imports.set_step(session, other.id, ImportStep.fetch)
    await imports.fail(session, other.id, "Страница не открылась: 404")
    await session.refresh(other)
    assert (other.status, other.error) == (ImportStatus.failed, "Страница не открылась: 404")
    assert (other.step, other.steps_done) == (ImportStep.fetch, [])


async def test_get_own_job_only(session):
    u, other = await make_user(session), await make_user(session)
    job = await imports.start(session, _actor(u), "https://h.example.org/a")
    assert (await imports.get(session, _actor(u), job.id)).id == job.id
    with pytest.raises(NotFound):
        await imports.get(session, _actor(other), job.id)
    with pytest.raises(NotFound):
        await imports.get(session, Actor(other.id, True), job.id)  # и суперадмину — чужая
    with pytest.raises(NotFound):
        await imports.get(session, _actor(u), job.id + 1000)


async def test_cleanup_drops_day_old_jobs(session):
    u = await make_user(session)
    old = await imports.start(session, _actor(u), "https://h.example.org/a")
    await imports.finish(session, old.id, {})
    fresh = await imports.start(session, _actor(u), "https://h.example.org/b")
    now = msk(2026, 11, 10, 12)
    await session.execute(
        update(ImportJob).where(ImportJob.id == old.id).values(created_at=now - timedelta(days=2))
    )
    await session.execute(
        update(ImportJob)
        .where(ImportJob.id == fresh.id)
        .values(created_at=now - timedelta(hours=1))
    )
    assert await imports.cleanup(session, now) == 1
    left = list(await session.scalars(select(ImportJob.id).where(ImportJob.user_id == u.id)))
    assert left == [fresh.id]


async def test_active_serializes_parallel_starts(engine):
    """Два параллельных старта одного пользователя: второй ждёт транзакцию первого (иначе
    оба не увидели бы задачу друг друга и подняли два Playwright)."""
    me = Actor(987_654, False)  # `active` только читает — пользователь в БД не нужен
    async with engine.connect() as c1, engine.connect() as c2:
        t1, t2 = await c1.begin(), await c2.begin()
        sm = make_sessionmaker(engine)
        async with sm(bind=c1) as s1, sm(bind=c2) as s2:
            assert await imports.active(s1, me) is None
            other = imports.active(s2, Actor(me.user_id + 1, False))
            assert await asyncio.wait_for(other, 5) is None  # чужой пользователь не ждёт
            same = asyncio.create_task(imports.active(s2, me))
            await asyncio.sleep(0.2)
            assert not same.done()
            await t1.rollback()
            assert await asyncio.wait_for(same, 5) is None
        await t2.rollback()
