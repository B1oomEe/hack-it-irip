from sqlalchemy import func, select

from hackit.db.models import Poll, PollVote
from hackit.posts.publish import record_poll, record_vote
from tests.factories import make_participation, make_pool_hack, make_team, make_user

OPTS = [{"label": "А", "case_id": None}, {"label": "Б", "case_id": None}]


async def _part(s):
    cap = await make_user(s)
    team = await make_team(s, cap)
    hack = await make_pool_hack(s, stages=[])
    return await make_participation(s, team, hack, roster=[cap])


async def test_record_poll_idempotent(session):
    part = await _part(session)
    for _ in range(2):
        await record_poll(session, "pp-1", 10, part.id, "interest", OPTS)
    assert await session.scalar(select(func.count()).select_from(Poll)) == 1
    poll = await session.scalar(select(Poll))
    assert poll.options == OPTS and poll.kind == "interest" and poll.tg_message_id == 10


async def test_record_vote_upsert_delete_and_unknown(session):
    part = await _part(session)
    voter = await make_user(session)
    await record_poll(session, "pp-2", 11, part.id, "case", OPTS)
    await record_vote(session, "pp-2", voter.tg_id, [0])
    await record_vote(session, "pp-2", voter.tg_id, [1])
    v = list(await session.scalars(select(PollVote)))
    assert len(v) == 1 and v[0].option_ids == [1]
    await record_vote(session, "pp-2", voter.tg_id, [])
    assert list(await session.scalars(select(PollVote))) == []
    await record_vote(session, "nope", voter.tg_id, [0])  # неизвестный опрос
    await record_vote(session, "pp-2", 424242, [0])  # неизвестный пользователь
    assert list(await session.scalars(select(PollVote))) == []
