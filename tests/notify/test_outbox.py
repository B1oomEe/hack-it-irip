from sqlalchemy import func, select

from hackit.db.models import Outbox
from hackit.domain.types import OutboxStatus
from hackit.notify import outbox
from tests.helpers import msk

T0 = msk(2026, 11, 10, 12, 0)


async def _enq(s, key="k1", after=T0):
    return await outbox.enqueue(
        s, dedup_key=key, chat_id=1, method="message", payload={"text": "x"}, send_after=after
    )


async def test_enqueue_is_idempotent(session):
    assert await _enq(session) is True
    assert await _enq(session) is False
    n = await session.scalar(select(func.count()).select_from(Outbox))
    assert n == 1


async def test_claim_due_respects_send_after(session):
    await _enq(session, "a", msk(2026, 11, 10, 11))
    await _enq(session, "b", msk(2026, 11, 10, 13))
    rows = await outbox.claim_due(session, T0)
    assert [r.dedup_key for r in rows] == ["a"]


async def test_mark_failed_backoff_then_failed_after_5(session):
    await _enq(session)
    row = (await outbox.claim_due(session, T0))[0]
    await outbox.mark_failed(session, row.id, "boom", permanent=False, now=T0)
    await session.refresh(row)
    assert row.attempts == 1 and row.status == OutboxStatus.pending
    assert row.send_after == msk(2026, 11, 10, 12, 2)
    for _ in range(4):
        await outbox.mark_failed(session, row.id, "boom", permanent=False, now=T0)
    await session.refresh(row)
    assert row.attempts == 5 and row.status == OutboxStatus.failed
    assert row.last_error == "boom"


async def test_mark_failed_permanent_is_failed_immediately(session):
    await _enq(session)
    row = (await outbox.claim_due(session, T0))[0]
    await outbox.mark_failed(session, row.id, "blocked", permanent=True, now=T0)
    await session.refresh(row)
    assert row.status == OutboxStatus.failed


async def test_mark_sent_and_skipped(session):
    await _enq(session, "a")
    await _enq(session, "b")
    a, b = await outbox.claim_due(session, T0)
    await outbox.mark_sent(session, a.id, 99, T0)
    await outbox.mark_skipped(session, b.id, "no chat")
    await session.refresh(a)
    await session.refresh(b)
    assert (a.status, a.tg_message_id, a.sent_at) == (OutboxStatus.sent, 99, T0)
    assert (b.status, b.last_error) == (OutboxStatus.skipped, "no chat")
    assert await outbox.claim_due(session, T0) == []
