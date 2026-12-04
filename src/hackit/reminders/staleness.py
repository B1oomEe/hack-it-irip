"""Проверка перед отправкой (R31, R35): строка outbox от планировщика могла устареть,
пока ждала (перенос через тихие часы, RetryAfter, бэкофф). Тогда её не шлём.

Общее для всех трёх видов — ивент «живой», как его понимает планировщик: участие в
`participating`, либо `finished` на этапе с `is_post_results` (иначе
`not_participating`).
- `rem:{state_id}:…` — галочки нет, уже сделано, ивент отменён, участие не живое,
  дедлайн прошёл (`due_at ≤ now`), человек неактивен или не в составе, у командного
  ивента человек больше не ответственный (`not_assignee`);
- `ms:{team_event_id}:{user_id}:…` — ивента нет, отменён, участие не живое, время вехи
  (`coalesce(opens_at, due_at)`) прошло, получатель неактивен или не в составе;
- `sum:{team_event_id}:…` — ивента нет, отменён, участие не живое, дедлайн прошёл.
- `inv:{invitation_id}` — приглашение отменено (`invitation_gone`) или уже отвечено
  (`invitation_answered`) — R42.
- `hack:{hack_id}:{user_id}` — анонс хака: хака нет или он уже не в каталоге (снят,
  отклонён) — `hack_gone`.
Прочие строки (и ключи с не-ASCII-цифрами вместо id) не проверяются (None).
"""

from datetime import datetime

from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.db.models import (
    ActionState,
    Hackathon,
    Outbox,
    Participation,
    RosterEntry,
    Stage,
    TeamEvent,
    TeamInvitation,
    User,
)
from hackit.domain.types import EventKind, HackStatus, InviteStatus, PartStatus


def _id(ref: str) -> int | None:
    # str.isdigit() пропускает «²» и арабские цифры — int() на них падает или читает их
    return int(ref) if ref.isascii() and ref.isdigit() else None


def _part_stale(status: PartStatus, is_post_results: bool) -> str | None:
    live = status == PartStatus.participating or (status == PartStatus.finished and is_post_results)
    return None if live else "not_participating"


async def is_stale(s: AsyncSession, row: Outbox, now: datetime) -> str | None:
    """Причина не отправлять строку (для `mark_skipped`) или None."""
    prefix, *refs = row.dedup_key.split(":")
    if prefix == "rem" and refs and (state_id := _id(refs[0])) is not None:
        return await _reminder_stale(s, state_id, now)
    if prefix == "inv" and refs and (inv_id := _id(refs[0])) is not None:
        inv = await s.get(TeamInvitation, inv_id)
        if inv is None:
            return "invitation_gone"
        return None if inv.status == InviteStatus.pending else "invitation_answered"
    if prefix == "hack" and refs and (hack_id := _id(refs[0])) is not None:
        h = await s.get(Hackathon, hack_id, populate_existing=True)
        return None if h is not None and h.status == HackStatus.pool else "hack_gone"
    if prefix == "sum" and refs and (te_id := _id(refs[0])) is not None:
        return await _event_stale(s, te_id, now, milestone=False)
    if prefix == "ms" and len(refs) >= 2:
        te_id, user_id = _id(refs[0]), _id(refs[1])
        if te_id is None or user_id is None:
            return None
        reason = await _event_stale(s, te_id, now, milestone=True)
        if reason is not None:
            return reason
        return await _recipient_stale(s, te_id, user_id)
    return None


async def _event_stale(
    s: AsyncSession, te_id: int, now: datetime, *, milestone: bool
) -> str | None:
    found = (
        await s.execute(
            select(TeamEvent, Participation.status, Stage.is_post_results)
            .join(Participation, Participation.id == TeamEvent.participation_id)
            .join(Stage, Stage.id == TeamEvent.stage_id)
            .where(TeamEvent.id == te_id)
            .execution_options(populate_existing=True)
        )
    ).first()
    if found is None:
        return "event_gone"
    te, status, is_post_results = found
    if te.cancelled_at is not None:
        return "cancelled"
    if (reason := _part_stale(status, is_post_results)) is not None:
        return reason
    if milestone:
        at = te.opens_at or te.due_at
        if at is not None and at <= now:
            return "milestone_passed"
    elif te.due_at is not None and te.due_at <= now:
        return "deadline_passed"
    return None


async def _recipient_stale(s: AsyncSession, te_id: int, user_id: int) -> str | None:
    found = (
        await s.execute(
            select(User.is_active, RosterEntry.user_id)
            .select_from(User)
            .join(TeamEvent, TeamEvent.id == te_id)
            .outerjoin(
                RosterEntry,
                and_(
                    RosterEntry.participation_id == TeamEvent.participation_id,
                    RosterEntry.user_id == User.id,
                ),
            )
            .where(User.id == user_id)
        )
    ).first()
    if found is None:
        return "user_gone"
    is_active, roster_user = found
    if not is_active:
        return "user_inactive"
    if roster_user is None:
        return "not_on_roster"
    return None


async def _reminder_stale(s: AsyncSession, state_id: int, now: datetime) -> str | None:
    found = (
        await s.execute(
            select(
                ActionState.done_at,
                ActionState.user_id,
                TeamEvent.cancelled_at,
                TeamEvent.due_at,
                TeamEvent.kind,
                TeamEvent.assignee_id,
                Participation.status,
                Stage.is_post_results,
                User.is_active,
                RosterEntry.user_id,
            )
            .join(TeamEvent, TeamEvent.id == ActionState.team_event_id)
            .join(Participation, Participation.id == TeamEvent.participation_id)
            .join(Stage, Stage.id == TeamEvent.stage_id)
            .join(User, User.id == ActionState.user_id)
            .outerjoin(
                RosterEntry,
                and_(
                    RosterEntry.participation_id == TeamEvent.participation_id,
                    RosterEntry.user_id == ActionState.user_id,
                ),
            )
            .where(ActionState.id == state_id)
        )
    ).first()
    if found is None:
        return "state_gone"
    (
        done_at,
        user_id,
        cancelled_at,
        due_at,
        kind,
        assignee_id,
        status,
        is_post_results,
        is_active,
        roster_user,
    ) = found
    if done_at is not None:
        return "done"
    if cancelled_at is not None:
        return "cancelled"
    if (reason := _part_stale(status, is_post_results)) is not None:
        return reason
    if due_at is not None and due_at <= now:
        return "deadline_passed"
    if not is_active:
        return "user_inactive"
    if roster_user is None:
        return "not_on_roster"
    if kind == EventKind.team and user_id != assignee_id:
        return "not_assignee"
    return None
