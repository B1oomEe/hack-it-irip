from fastapi import APIRouter, Response

from hackit.api import schemas as sc
from hackit.api.deps import ActorDep, NowDep, SessionDep
from hackit.domain import participation
from hackit.domain.types import UNSET, ParticipationView

router = APIRouter(tags=["participations"])


@router.get(
    "/participations/{part_id}", operation_id="getParticipation", response_model=ParticipationView
)
async def get_participation(part_id: int, s: SessionDep, actor: ActorDep):
    return await participation.get_view(s, actor, part_id)


@router.patch(
    "/participations/{part_id}",
    operation_id="updateParticipation",
    response_model=ParticipationView,
)
async def update_participation(
    part_id: int, body: sc.UpdateParticipationIn, s: SessionDep, actor: ActorDep, now: NowDep
):
    if body.roster is not None:
        await participation.set_roster(s, actor, part_id, body.roster, now=now)
    if body.case_ids is not None:
        await participation.set_cases(s, actor, part_id, body.case_ids)
    return await participation.get_view(s, actor, part_id)


@router.post(
    "/participations/{part_id}/status",
    operation_id="setParticipationStatus",
    response_model=ParticipationView,
)
async def set_participation_status(
    part_id: int, body: sc.SetStatusIn, s: SessionDep, actor: ActorDep, now: NowDep
):
    await participation.set_status(s, actor, part_id, body.status, now)
    return await participation.get_view(s, actor, part_id)


@router.post(
    "/participations/{part_id}/finish",
    operation_id="finishParticipation",
    response_model=ParticipationView,
)
async def finish_participation(
    part_id: int, body: sc.FinishIn, s: SessionDep, actor: ActorDep, now: NowDep
):
    await participation.finish(s, actor, part_id, place=body.place, stage_id=body.stage_id, now=now)
    return await participation.get_view(s, actor, part_id)


@router.post(
    "/participations/{part_id}/events",
    operation_id="addTeamEvent",
    response_model=ParticipationView,
    tags=["team-events"],
)
async def add_team_event(
    part_id: int, body: sc.AddTeamEventIn, s: SessionDep, actor: ActorDep, now: NowDep
):
    await participation.add_team_event(
        s,
        actor,
        part_id,
        body.stage_id,
        body.title,
        body.kind,
        opens_at=body.opens_at,
        due_at=body.due_at,
        action_url=body.action_url,
        assignee_id=body.assignee_id,
        now=now,
    )
    return await participation.get_view(s, actor, part_id)


@router.patch(
    "/team-events/{event_id}",
    operation_id="updateTeamEvent",
    response_model=ParticipationView,
    tags=["team-events"],
)
async def update_team_event(
    event_id: int, body: sc.UpdateTeamEventIn, s: SessionDep, actor: ActorDep, now: NowDep
):
    sent = body.model_fields_set
    fields = {
        k: getattr(body, k) if k in sent else UNSET for k in sc.UpdateTeamEventIn.model_fields
    }
    te = await participation.update_team_event(s, actor, event_id, now=now, **fields)
    return await participation.get_view(s, actor, te.participation_id)


@router.delete(
    "/team-events/{event_id}",
    operation_id="deleteTeamEvent",
    status_code=204,
    tags=["team-events"],
)
async def delete_team_event(event_id: int, s: SessionDep, actor: ActorDep):
    await participation.delete_team_event(s, actor, event_id)
    return Response(status_code=204)
