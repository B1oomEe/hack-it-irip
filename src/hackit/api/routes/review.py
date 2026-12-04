from fastapi import APIRouter

from hackit.api.deps import ActorDep, NowDep, SessionDep
from hackit.domain import briefs
from hackit.domain.types import ReviewCard

router = APIRouter(tags=["review"])


@router.get("/review", operation_id="listReview", response_model=list[ReviewCard])
async def list_review(s: SessionDep, actor: ActorDep, now: NowDep):
    return await briefs.review_cards(s, actor, now)


@router.post("/hackathons/{hack_id}/brief", operation_id="regenerateBrief", status_code=202)
async def regenerate_brief(hack_id: int, s: SessionDep, actor: ActorDep, now: NowDep):
    await briefs.regenerate(s, actor, hack_id, now)
