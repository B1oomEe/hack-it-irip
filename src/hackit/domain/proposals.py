"""Предложения изменить дату (§11).

`new_opens_at`/`new_due_at` = None означает «не менять»; хотя бы одно задано (иначе Invalid).
"""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.db.models import (
    BaseEvent,
    DateProposal,
    Hackathon,
    Participation,
    Team,
    TeamEvent,
    TeamMember,
    User,
)
from hackit.domain import participation, pool
from hackit.domain.errors import Conflict, Forbidden, Invalid, NotFound
from hackit.domain.types import Actor, ProposalStatus
from hackit.notify.messages import date_proposal, msg_to_payload
from hackit.notify.outbox import enqueue


async def propose(
    s: AsyncSession,
    actor: Actor,
    *,
    team_event_id: int | None = None,
    base_event_id: int | None = None,
    new_opens_at: datetime | None,
    new_due_at: datetime | None,
    comment: str,
    now: datetime,
    superadmin_tg_id: int,
) -> DateProposal:
    """Ровно одна цель (иначе Invalid).
    team_event_id — член команды; сообщение капитану (chat_id = его tg_id);
    base_event_id — любой из вайтлиста; сообщение суперадмину (chat_id = superadmin_tg_id).
    dedup_key `prop:{proposal.id}`, payload = `date_proposal(proposal.id,
    proposer.display_name, hack.title, event.title, event.due_at,
    new_due_at or event.due_at, comment)`."""
    if (team_event_id is None) == (base_event_id is None):
        raise Invalid("Нужна ровно одна цель")
    if new_opens_at is None and new_due_at is None:
        raise Invalid("Укажите хотя бы одну дату")
    participation.check_window(new_opens_at, new_due_at)
    proposer = await s.get(User, actor.user_id)
    assert proposer is not None
    if team_event_id is not None:
        te = await s.get(TeamEvent, team_event_id)
        if te is None:
            raise NotFound("Ивент не найден")
        part = await s.get(Participation, te.participation_id)
        assert part is not None
        team = await s.get(Team, part.team_id)
        assert team is not None
        member = await s.scalar(
            select(TeamMember.user_id).where(
                TeamMember.team_id == team.id, TeamMember.user_id == actor.user_id
            )
        )
        if member is None and not actor.is_superadmin:
            raise Forbidden("Только члены команды")
        event_title, old_due, hack_id = te.title, te.due_at, part.hackathon_id
        captain = await s.get(User, team.captain_id)
        chat_id = captain.tg_id if captain else None
    else:
        be = await s.get(BaseEvent, base_event_id)
        if be is None:
            raise NotFound("Ивент не найден")
        event_title, old_due, hack_id = be.title, be.due_at, be.hackathon_id
        chat_id = superadmin_tg_id
    hack = await s.get(Hackathon, hack_id)
    assert hack is not None
    pr = DateProposal(
        team_event_id=team_event_id,
        base_event_id=base_event_id,
        proposer_id=actor.user_id,
        new_opens_at=new_opens_at,
        new_due_at=new_due_at,
        comment=comment,
        status=ProposalStatus.pending,
    )
    s.add(pr)
    await s.flush()
    if chat_id is not None:
        msg = date_proposal(
            pr.id,
            proposer.display_name,
            hack.title,
            event_title,
            old_due,
            new_due_at or old_due,
            comment,
        )
        await enqueue(
            s,
            dedup_key=f"prop:{pr.id}",
            chat_id=chat_id,
            method="message",
            payload=msg_to_payload(msg),
            send_after=now,
        )
    return pr


async def decide(
    s: AsyncSession, actor: Actor, proposal_id: int, accept: bool, now: datetime
) -> None:
    """По ивенту команды — капитан (или суперадмин); по базовому — суперадмин.
    Иначе Forbidden. Не pending → Conflict. status accepted/rejected, `decided_by`.
    accept → `participation.update_team_event` (переданы только заданные даты) или
    `pool.update_event_dates` (незаданная дата берётся текущей у базового ивента)."""
    pr = await s.get(DateProposal, proposal_id, with_for_update=True)
    if pr is None:
        raise NotFound("Предложение не найдено")
    te = be = None
    if pr.team_event_id is not None:
        te = await s.get(TeamEvent, pr.team_event_id)
        assert te is not None
        part = await s.get(Participation, te.participation_id)
        assert part is not None
        team = await s.get(Team, part.team_id)
        assert team is not None
        if not (actor.is_superadmin or team.captain_id == actor.user_id):
            raise Forbidden("Решает капитан")
    else:
        be = await s.get(BaseEvent, pr.base_event_id)
        assert be is not None
        if not actor.is_superadmin:
            raise Forbidden("Решает суперадмин")
    if pr.status != ProposalStatus.pending:
        raise Conflict("Предложение уже рассмотрено")
    pr.status = ProposalStatus.accepted if accept else ProposalStatus.rejected
    pr.decided_by = actor.user_id
    await s.flush()
    if not accept:
        return
    if te is not None:
        kw: dict = {}
        if pr.new_opens_at is not None:
            kw["opens_at"] = pr.new_opens_at
        if pr.new_due_at is not None:
            kw["due_at"] = pr.new_due_at
        await participation.update_team_event(s, actor, te.id, now=now, **kw)
    else:
        assert be is not None
        await pool.update_event_dates(
            s,
            actor,
            be.id,
            pr.new_opens_at if pr.new_opens_at is not None else be.opens_at,
            pr.new_due_at if pr.new_due_at is not None else be.due_at,
            now,
        )
