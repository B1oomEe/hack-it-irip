from fastapi import APIRouter

from hackit.api.deps import ActorDep, SessionDep
from hackit.domain import showcase
from hackit.domain.types import Showcase, TeamCard

router = APIRouter(prefix="/showcase", tags=["showcase"])


@router.get("/teams", operation_id="showcaseTeams", response_model=list[TeamCard])
async def showcase_teams(s: SessionDep, actor: ActorDep):
    return await showcase.all_teams(s)


@router.get("/teams/{team_id}", operation_id="showcaseTeam", response_model=Showcase)
async def showcase_team(team_id: int, s: SessionDep, actor: ActorDep):
    return await showcase.team_showcase(s, team_id)


@router.get("/users/{user_id}", operation_id="showcaseUser", response_model=Showcase)
async def showcase_user(user_id: int, s: SessionDep, actor: ActorDep):
    return await showcase.user_showcase(s, user_id)
