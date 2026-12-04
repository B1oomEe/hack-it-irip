"""Витрина достижений (§12). Считается только из участий в статусе `finished`.

- hackathons — число завершённых участий;
- finals — «дошли до финала»: есть `outcome_place` либо `outcome_stage` — этап с
  максимальным `sort` среди этапов хака с `is_post_results=False`;
- prizes — участия с местом 1–3 (R12);
- medals — места 1/2/3 → gold/silver/bronze; всегда все три ключа.
Для человека — участия, где он в составе (медаль — каждому из состава), по всем командам.
Витрины видны всем из вайтлиста (права проверяет вызывающий слой).
"""

from dataclasses import dataclass

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.clock import to_msk
from hackit.db.models import Hackathon, Participation, RosterEntry, Stage, Team, User
from hackit.domain.errors import NotFound
from hackit.domain.types import HistoryItem, Medal, PartStatus, Showcase, TeamCard

_MEDALS: dict[int, Medal] = {1: "gold", 2: "silver", 3: "bronze"}


@dataclass
class _Row:
    item: HistoryItem
    pid: int


async def _finished_rows(s: AsyncSession, *where) -> list[_Row]:
    final_sort = (
        select(func.max(Stage.sort))
        .where(Stage.hackathon_id == Hackathon.id, Stage.is_post_results.is_(False))
        .correlate(Hackathon)
        .scalar_subquery()
    )
    stmt = (
        select(Participation, Hackathon, Team, Stage, final_sort)
        .join(Hackathon, Hackathon.id == Participation.hackathon_id)
        .join(Team, Team.id == Participation.team_id)
        .outerjoin(Stage, Stage.id == Participation.outcome_stage_id)
        .where(Participation.status == PartStatus.finished, *where)
    )
    out: list[_Row] = []
    for part, hack, team, stage, fsort in (await s.execute(stmt)).all():
        if hack.ends_on is not None:
            day = hack.ends_on
        elif part.finished_at is not None:
            day = to_msk(part.finished_at).date()
        else:
            day = to_msk(part.created_at).date()
        reached = part.outcome_place is not None or (
            stage is not None and not stage.is_post_results and stage.sort == fsort
        )
        out.append(
            _Row(
                HistoryItem(
                    hack_id=hack.id,
                    team_id=team.id,
                    participation_id=part.id,
                    hack_title=hack.title,
                    team_name=team.name,
                    date=day,
                    place=part.outcome_place,
                    stage_title=stage.title if stage is not None else None,
                    reached_final=reached,
                ),
                part.id,
            )
        )
    return out


def _build(rows: list[_Row], title: str = "") -> Showcase:
    medals: dict[Medal, int] = {"gold": 0, "silver": 0, "bronze": 0}
    for r in rows:
        m = _MEDALS.get(r.item.place) if r.item.place is not None else None
        if m:
            medals[m] += 1
    rows = sorted(rows, key=lambda r: (r.item.date, r.pid), reverse=True)
    return Showcase(
        title=title,
        hackathons=len(rows),
        finals=sum(r.item.reached_final for r in rows),
        prizes=sum(medals.values()),
        medals=medals,
        history=[r.item for r in rows],
    )


__all__ = ["HistoryItem", "Showcase", "TeamCard", "all_teams", "team_showcase", "user_showcase"]


async def team_showcase(s: AsyncSession, team_id: int) -> Showcase:
    """Витрина команды (NotFound, если команды нет)."""
    team = await s.get(Team, team_id)
    if team is None:
        raise NotFound("Команда не найдена")
    return _build(await _finished_rows(s, Participation.team_id == team_id), team.name)


async def user_showcase(s: AsyncSession, user_id: int) -> Showcase:
    """Витрина человека (NotFound, если его нет)."""
    user = await s.get(User, user_id)
    if user is None:
        raise NotFound("Человек не найден")
    in_roster = (
        select(RosterEntry.participation_id).where(RosterEntry.user_id == user_id).scalar_subquery()
    )
    return _build(await _finished_rows(s, Participation.id.in_(in_roster)), user.display_name)


async def all_teams(s: AsyncSession) -> list[TeamCard]:
    """Карточка на каждую команду (в т.ч. без участий), по имени."""
    teams = list((await s.scalars(select(Team).order_by(Team.name, Team.id))).all())
    by_team: dict[int, list[_Row]] = {}
    for r in await _finished_rows(s):
        by_team.setdefault(r.item.team_id, []).append(r)
    cards = []
    for t in teams:
        sc = _build(by_team.get(t.id, []))
        cards.append(
            TeamCard(
                team_id=t.id,
                name=t.name,
                hackathons=sc.hackathons,
                prizes=sc.prizes,
                medals=sc.medals,
            )
        )
    return cards
