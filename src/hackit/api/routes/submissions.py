from fastapi import APIRouter

from hackit.api import schemas as sc
from hackit.api.deps import ActorDep, NowDep, SessionDep
from hackit.domain import submissions
from hackit.domain.types import SubmissionView

router = APIRouter(
    prefix="/participations/{part_id}/cases/{case_id}/submission", tags=["submissions"]
)


@router.get("", operation_id="getSubmission")
async def get_submission(
    part_id: int, case_id: int, s: SessionDep, actor: ActorDep
) -> SubmissionView:
    return await submissions.get_view(s, actor, part_id, case_id)


@router.post("/items", operation_id="addSubmissionItem")
async def add_item(
    part_id: int, case_id: int, body: sc.SubmissionItemIn, s: SessionDep, actor: ActorDep
) -> SubmissionView:
    return await submissions.add_item(s, actor, part_id, case_id, **body.model_dump())


@router.put("/items/{item_id}/assignee", operation_id="reassignSubmissionItem")
async def reassign(
    part_id: int,
    case_id: int,
    item_id: int,
    body: sc.SubmissionAssigneeIn,
    s: SessionDep,
    actor: ActorDep,
) -> SubmissionView:
    return await submissions.reassign(s, actor, part_id, case_id, item_id, **body.model_dump())


@router.put("/items/{item_id}/link", operation_id="setSubmissionLink")
async def set_link(
    part_id: int,
    case_id: int,
    item_id: int,
    body: sc.SubmissionLinkIn,
    s: SessionDep,
    actor: ActorDep,
) -> SubmissionView:
    return await submissions.set_link(s, actor, part_id, case_id, item_id, **body.model_dump())


@router.post("/confirm", operation_id="confirmSubmission")
async def confirm(
    part_id: int,
    case_id: int,
    body: sc.SubmissionRevisionIn,
    s: SessionDep,
    actor: ActorDep,
    now: NowDep,
) -> SubmissionView:
    return await submissions.confirm(s, actor, part_id, case_id, revision=body.revision, now=now)
