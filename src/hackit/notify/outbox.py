from datetime import datetime, timedelta

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.db.models import Outbox
from hackit.domain.types import OutboxStatus

MAX_ATTEMPTS = 5


async def enqueue(
    s: AsyncSession,
    *,
    dedup_key: str,
    chat_id: int,
    method: str,
    payload: dict,
    send_after: datetime,
) -> bool:
    """Идемпотентная постановка в очередь. True, если строка вставлена."""
    stmt = (
        insert(Outbox)
        .values(
            dedup_key=dedup_key,
            chat_id=chat_id,
            method=str(method),
            payload=payload,
            send_after=send_after,
            status=OutboxStatus.pending,
        )
        .on_conflict_do_nothing(index_elements=[Outbox.dedup_key])
        .returning(Outbox.id)
    )
    return (await s.execute(stmt)).scalar_one_or_none() is not None


async def claim_due(s: AsyncSession, now: datetime, limit: int = 50) -> list[Outbox]:
    stmt = (
        select(Outbox)
        .where(Outbox.status == OutboxStatus.pending, Outbox.send_after <= now)
        .order_by(Outbox.send_after, Outbox.id)
        .limit(limit)
        .with_for_update(skip_locked=True)
    )
    return list((await s.scalars(stmt)).all())


async def mark_sent(s: AsyncSession, row_id: int, tg_message_id: int | None, now: datetime) -> None:
    await s.execute(
        update(Outbox)
        .where(Outbox.id == row_id)
        .values(status=OutboxStatus.sent, sent_at=now, tg_message_id=tg_message_id)
    )


async def mark_failed(
    s: AsyncSession, row_id: int, error: str, permanent: bool, now: datetime
) -> None:
    row = await s.get(Outbox, row_id, with_for_update=True)
    if row is None:
        return
    row.last_error = error
    if permanent:
        row.status = OutboxStatus.failed
    else:
        row.attempts += 1
        if row.attempts >= MAX_ATTEMPTS:
            row.status = OutboxStatus.failed
        else:
            row.send_after = now + timedelta(minutes=2**row.attempts)
    await s.flush()


async def mark_skipped(s: AsyncSession, row_id: int, reason: str) -> None:
    await s.execute(
        update(Outbox)
        .where(Outbox.id == row_id)
        .values(status=OutboxStatus.skipped, last_error=reason)
    )
