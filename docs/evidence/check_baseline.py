"""Синтетическая проверка Б5. Запуск из корня: uv run python -m docs.evidence.check_baseline"""

import asyncio
from datetime import timedelta
from itertools import combinations

from sqlalchemy import select
from testcontainers.community.postgres import PostgresContainer
from tests.domain.test_participation import NOW
from tests.factories import actor, make_pool_hack, make_team, make_user, stages_of

from hackit.db.base import Base, make_engine, make_sessionmaker
from hackit.db.models import ActionState
from hackit.domain import actions, notes, participation
from hackit.domain.types import EventKind, NoteKind, PartStatus

MATERIALS = ("Презентация", "Прототип", "Репозиторий", "Видео", "Документация")


async def test_set(sm, missing):
    async with sm.begin() as s:
        cap, mem = await make_user(s), await make_user(s)
        team = await make_team(s, cap, [mem])
        hack = await make_pool_hack(s, stages=[{"title": "Сдача", "events": []}])
        stage = (await stages_of(s, hack))[0]
        captain = actor(cap)
        part = await participation.take(s, captain, team.id, hack.id, NOW)
        await participation.set_status(s, captain, part.id, PartStatus.participating, NOW)
        for i, title in enumerate(MATERIALS):
            who = (mem, cap)[i % 2]
            item = await participation.add_team_event(
                s,
                captain,
                part.id,
                stage.id,
                title,
                EventKind.team,
                opens_at=NOW,
                due_at=NOW + timedelta(days=1),
                assignee_id=who.id,
                now=NOW,
            )
            state = await s.scalar(
                select(ActionState.id).where(
                    ActionState.team_event_id == item.id, ActionState.user_id == who.id
                )
            )
            assert state is not None
            await actions.mark_done(s, actor(who), state, NOW)
            if i not in missing:
                await notes.add(
                    s,
                    actor(who),
                    part.id,
                    NoteKind.link,
                    title=title,
                    url=f"https://example.org/{i}",
                    now=NOW,
                )

    async def read():
        async with sm.begin() as s:
            view = await participation.get_view(s, captain, part.id)
            flags = {
                e.title: e.statuses[0].done_at is not None
                for stage in view.stages
                for e in stage.events
                if e.title in MATERIALS
            }
            assert set(flags) == set(MATERIALS)
            names = {v.title for v in view.notes if v.kind == NoteKind.link and v.url}
            assert len(names) == len(view.notes)
            return view.stages, flags, names

    before, flags, attached = await read()
    omitted = {MATERIALS[i] for i in missing}
    assert attached == set(MATERIALS) - omitted and all(flags.values())
    async with sm.begin() as s:
        for i in missing:
            await notes.add(
                s,
                actor((mem, cap)[i % 2]),
                part.id,
                NoteKind.link,
                title=MATERIALS[i],
                url=f"https://example.org/{i}",
                now=NOW,
            )
    after, full_flags, full = await read()
    assert full == set(MATERIALS) and flags == full_flags and before == after
    print(
        " / ".join(MATERIALS[i] for i in missing),
        len(attached),
        len(full),
        sum(flags.values()),
        sum(full_flags.values()),
        "одинаковы",
        sep=" | ",
    )


async def run(url):
    engine = make_engine(url)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = make_sessionmaker(engine)
        for pair in combinations(range(len(MATERIALS)), 2):
            await test_set(sessions, pair)
    finally:
        await engine.dispose()


if __name__ == "__main__":
    with PostgresContainer("postgres:16-alpine", driver="asyncpg") as db:
        asyncio.run(run(db.get_connection_url()))
