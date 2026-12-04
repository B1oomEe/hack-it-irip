"""Календарь команд пользователя: взятые командами хаки, их этапы и сроки дел (спека §2)."""

from datetime import date, datetime, time, timedelta

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.clock import MSK, to_msk
from hackit.db.models import Hackathon, Participation, Stage, TeamEvent
from hackit.domain import teams
from hackit.domain.errors import Invalid
from hackit.domain.types import (
    Actor,
    CalendarEvent,
    CalendarHack,
    CalendarStage,
    CalendarTeam,
    CalendarView,
    PartStatus,
)

MAX_RANGE_DAYS = 62

# хак «взят командой»: этапы появляются в календаре только после «Взять в команду»
TAKEN = (
    PartStatus.considering,
    PartStatus.proposed,
    PartStatus.participating,
    PartStatus.finished,
)


def _bounds(start: date, end: date) -> tuple[datetime, datetime]:
    """[start 00:00, end+1 00:00) по Москве — то же, что «до end 23:59:59 МСК»."""
    lo = datetime.combine(start, time(0, 0), tzinfo=MSK)
    hi = datetime.combine(end + timedelta(days=1), time(0, 0), tzinfo=MSK)
    return lo, hi


async def my_calendar(s: AsyncSession, actor: Actor, start: date, end: date) -> CalendarView:
    """Только команды, где пользователь член (суперадмину — тоже только свои).
    Хак попадает, если `[starts_on, ends_on or starts_on]` пересекает `[start, end]` или у его
    участия есть неотменённое событие со сроком в диапазоне. Четыре запроса пачкой:
    команды, участия+хаки, события, этапы. Диапазон: `end >= start`, не длиннее 62 дней."""
    if end < start:
        raise Invalid("Конец диапазона раньше начала")
    if (end - start).days > MAX_RANGE_DAYS:
        raise Invalid(f"Диапазон календаря — не больше {MAX_RANGE_DAYS} дней")

    my_teams = await teams.teams_of(s, actor.user_id)
    view = CalendarView(
        teams=[CalendarTeam(id=t.id, name=t.name, color=t.color) for t in my_teams],
        hacks=[],
        events=[],
    )
    if not my_teams:
        return view
    lo, hi = _bounds(start, end)

    in_range = and_(
        TeamEvent.cancelled_at.is_(None),
        TeamEvent.due_at >= lo,
        TeamEvent.due_at < hi,
    )
    hack_lo = func.coalesce(Hackathon.starts_on, Hackathon.ends_on)
    hack_hi = func.coalesce(Hackathon.ends_on, Hackathon.starts_on)
    with_event = select(TeamEvent.participation_id).where(in_range)
    parts = (
        await s.execute(
            select(Participation, Hackathon)
            .join(Hackathon, Hackathon.id == Participation.hackathon_id)
            .where(
                Participation.team_id.in_([t.id for t in my_teams]),
                Participation.status.in_(TAKEN),
                or_(
                    and_(hack_lo <= end, hack_hi >= start),
                    Participation.id.in_(with_event),
                ),
            )
            .order_by(hack_lo.asc().nulls_last(), Participation.id)
        )
    ).all()
    if not parts:
        return view
    team_of = {p.id: p.team_id for p, _ in parts}

    events = await s.scalars(
        select(TeamEvent)
        .where(TeamEvent.participation_id.in_(team_of), in_range)
        .order_by(TeamEvent.due_at, TeamEvent.sort, TeamEvent.id)
    )
    stages: dict[int, list[CalendarStage]] = {}
    for st in await s.scalars(
        select(Stage)
        .where(Stage.hackathon_id.in_({h.id for _, h in parts}))
        .order_by(Stage.hackathon_id, Stage.sort, Stage.id)
    ):
        stages.setdefault(st.hackathon_id, []).append(
            CalendarStage(title=st.title, starts_on=st.starts_on, ends_on=st.ends_on)
        )

    view.hacks = [
        CalendarHack(
            participation_id=p.id,
            team_id=p.team_id,
            hack_id=h.id,
            title=h.title,
            status=p.status,
            starts_on=h.starts_on,
            ends_on=h.ends_on,
            stages=stages.get(h.id, []),
        )
        for p, h in parts
    ]
    view.events = [
        CalendarEvent(
            team_event_id=te.id,
            participation_id=te.participation_id,
            team_id=team_of[te.participation_id],
            title=te.title,
            kind=te.kind,
            opens_at=to_msk(te.opens_at) if te.opens_at is not None else None,
            due_at=to_msk(te.due_at),
            action_url=te.action_url,
        )
        for te in events
    ]
    return view
