from datetime import date

from fastapi import APIRouter, Response

from hackit.api import schemas as sc
from hackit.api.deps import ActorDep, NowDep, SessionDep
from hackit.api.mappers import user_out
from hackit.db.models import User
from hackit.domain import actions, calendar, people, teams
from hackit.domain.errors import NotFound
from hackit.domain.types import CalendarView

router = APIRouter(tags=["me"])


@router.get("/me", operation_id="getMe", response_model=sc.MeOut)
async def get_me(s: SessionDep, actor: ActorDep):
    user = await s.get(User, actor.user_id)
    if user is None:
        raise NotFound("Пользователь не найден")
    my_teams = await teams.teams_of(s, actor.user_id)
    counts = await teams.counts(s, [t.id for t in my_teams])
    return sc.MeOut(
        user=user_out(user),
        is_superadmin=actor.is_superadmin,
        teams=[
            sc.TeamBrief(
                id=t.id,
                name=t.name,
                is_captain=t.captain_id == actor.user_id,
                color=t.color,
                members_count=counts[t.id][0],
                active_count=counts[t.id][1],
            )
            for t in my_teams
        ],
    )


@router.get("/me/actions", operation_id="getMyActions", response_model=list[sc.MyActionOut])
async def get_my_actions(s: SessionDep, actor: ActorDep, now: NowDep):
    items = await actions.my_actions(s, actor, now)
    return [sc.MyActionOut(**vars(a)) for a in items]


@router.get("/me/calendar", operation_id="getMyCalendar", response_model=CalendarView)
async def get_my_calendar(start: date, end: date, s: SessionDep, actor: ActorDep):
    """Хаки и сроки дел команд пользователя в `[start, end]` (≤ 62 дней, иначе 422)."""
    return await calendar.my_calendar(s, actor, start, end)


@router.post(
    "/actions/{state_id}/done",
    operation_id="markDone",
    response_model=sc.ActionStateOut,
    tags=["actions"],
)
async def mark_done(state_id: int, s: SessionDep, actor: ActorDep, now: NowDep):
    st = await actions.mark_done(s, actor, state_id, now)
    return sc.ActionStateOut(state_id=st.id, done_at=st.done_at, snoozed_until=st.snoozed_until)


@router.post("/actions/{state_id}/undo", operation_id="undoMark", status_code=204, tags=["actions"])
async def undo_mark(state_id: int, s: SessionDep, actor: ActorDep):
    await actions.undo(s, actor, state_id)
    return Response(status_code=204)


@router.post(
    "/actions/{state_id}/snooze",
    operation_id="snooze",
    response_model=sc.SnoozeOut,
    tags=["actions"],
)
async def snooze(state_id: int, s: SessionDep, actor: ActorDep, now: NowDep):
    until = await actions.snooze(s, actor, state_id, now)
    return sc.SnoozeOut(snoozed_until=until)


@router.get("/users", operation_id="listUsers", response_model=list[sc.UserOut], tags=["users"])
async def list_users(s: SessionDep, actor: ActorDep):
    return [user_out(u) for u in await people.list_users(s, actor)]
