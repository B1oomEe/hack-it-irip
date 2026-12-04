"""Галочки, «отложить до вечера», «мои дела» (§10)."""

from datetime import datetime, time, timedelta

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.clock import MSK, to_msk
from hackit.db.models import (
    ActionState,
    Hackathon,
    Participation,
    Stage,
    Team,
    TeamEvent,
)
from hackit.domain.errors import Forbidden, NotFound
from hackit.domain.types import Actor, EventKind, MyAction, PartStatus


async def _state_for(s: AsyncSession, actor: Actor, state_id: int) -> tuple[ActionState, TeamEvent]:
    st = await s.get(ActionState, state_id, with_for_update=True)
    if st is None:
        raise NotFound("Отметка не найдена")
    te = await s.get(TeamEvent, st.team_event_id)
    assert te is not None
    allowed = st.user_id == actor.user_id
    if not allowed and te.kind == EventKind.team:
        part = await s.get(Participation, te.participation_id)
        team = await s.get(Team, part.team_id) if part else None
        allowed = actor.is_superadmin or (team is not None and team.captain_id == actor.user_id)
    if not allowed:
        raise Forbidden("Нет прав на эту отметку")
    return st, te


async def mark_done(s: AsyncSession, actor: Actor, state_id: int, now: datetime) -> ActionState:
    """personal — только сам человек (`state.user_id`); team — ответственный
    (`state.user_id`) или капитан команды. Иначе Forbidden.
    `done_at=now`, `done_by=actor.user_id` (повторная отметка не меняет done_at)."""
    st, _ = await _state_for(s, actor, state_id)
    if st.done_at is None:
        st.done_at = now
        st.done_by = actor.user_id
        await s.flush()
    return st


async def undo(s: AsyncSession, actor: Actor, state_id: int) -> None:
    """Снять отметку: те же права, что mark_done. `done_at=None`, `done_by=None`."""
    st, _ = await _state_for(s, actor, state_id)
    st.done_at = None
    st.done_by = None
    await s.flush()


async def snooze(s: AsyncSession, actor: Actor, state_id: int, now: datetime) -> datetime:
    """Только `state.user_id`. До 20:00 МСК того же дня, если сейчас (МСК) < 20:00,
    иначе до 09:00 МСК следующего дня. Пишет `snoozed_until`, возвращает его."""
    st = await s.get(ActionState, state_id)
    if st is None:
        raise NotFound("Отметка не найдена")
    if st.user_id != actor.user_id:
        raise Forbidden("Отложить может только сам человек")
    local = to_msk(now)
    if local.time() < time(20, 0):
        until = datetime.combine(local.date(), time(20, 0), tzinfo=MSK)
    else:
        until = datetime.combine(local.date() + timedelta(days=1), time(9, 0), tzinfo=MSK)
    st.snoozed_until = until
    await s.flush()
    return until


async def my_actions(s: AsyncSession, actor: Actor, now: datetime) -> list[MyAction]:
    """Незакрытые ActionState человека: участие в `participating`/`finished`,
    ивент не отменён, `opens_at IS NULL OR opens_at <= now`. Просроченные — тоже.
    Сортировка: due_at по возрастанию, null в конце; затем state_id."""
    stmt = (
        select(ActionState, TeamEvent, Participation, Team, Hackathon)
        .join(TeamEvent, TeamEvent.id == ActionState.team_event_id)
        .join(Participation, Participation.id == TeamEvent.participation_id)
        .join(Team, Team.id == Participation.team_id)
        .join(Hackathon, Hackathon.id == Participation.hackathon_id)
        .join(Stage, Stage.id == TeamEvent.stage_id)
        .where(
            ActionState.user_id == actor.user_id,
            ActionState.done_at.is_(None),
            TeamEvent.cancelled_at.is_(None),
            or_(TeamEvent.opens_at.is_(None), TeamEvent.opens_at <= now),
            or_(
                Participation.status == PartStatus.participating,
                and_(
                    Participation.status == PartStatus.finished,
                    Stage.is_post_results.is_(True),
                ),
            ),
        )
        .order_by(TeamEvent.due_at.asc().nulls_last(), ActionState.id)
    )
    return [
        MyAction(
            state_id=st.id,
            participation_id=part.id,
            team_name=team.name,
            hack_title=hack.title,
            event_title=te.title,
            kind=te.kind,
            due_at=te.due_at,
            action_url=te.action_url,
            snoozed_until=st.snoozed_until,
        )
        for st, te, part, team, hack in (await s.execute(stmt)).all()
    ]
