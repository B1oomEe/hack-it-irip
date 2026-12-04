from fastapi import APIRouter, Response

from hackit.api import schemas as sc
from hackit.api.deps import ActorDep, NowDep, SessionDep, SettingsDep
from hackit.api.mappers import note_view
from hackit.domain import notes, proposals
from hackit.domain.types import NoteView

router = APIRouter()


@router.post(
    "/participations/{part_id}/notes",
    operation_id="addNote",
    response_model=NoteView,
    tags=["notes"],
)
async def add_note(part_id: int, body: sc.AddNoteIn, s: SessionDep, actor: ActorDep, now: NowDep):
    n = await notes.add(
        s,
        actor,
        part_id,
        body.kind,
        url=body.url,
        title=body.title,
        text=body.text,
        important=body.important,
        now=now,
    )
    return await note_view(s, n)


@router.patch(
    "/notes/{note_id}", operation_id="updateNote", response_model=NoteView, tags=["notes"]
)
async def update_note(note_id: int, body: sc.UpdateNoteIn, s: SessionDep, actor: ActorDep):
    n = await notes.update(s, actor, note_id, **body.model_dump(exclude_unset=True))
    return await note_view(s, n)


@router.delete("/notes/{note_id}", operation_id="deleteNote", status_code=204, tags=["notes"])
async def delete_note(note_id: int, s: SessionDep, actor: ActorDep):
    await notes.delete(s, actor, note_id)
    return Response(status_code=204)


@router.post(
    "/proposals", operation_id="proposeDate", response_model=sc.ProposalOut, tags=["proposals"]
)
async def propose_date(
    body: sc.ProposeDateIn, s: SessionDep, actor: ActorDep, now: NowDep, settings: SettingsDep
):
    p = await proposals.propose(
        s,
        actor,
        team_event_id=body.team_event_id,
        base_event_id=body.base_event_id,
        new_opens_at=body.new_opens_at,
        new_due_at=body.new_due_at,
        comment=body.comment,
        now=now,
        superadmin_tg_id=settings.superadmin_tg_id,
    )
    return sc.ProposalOut(
        id=p.id,
        team_event_id=p.team_event_id,
        base_event_id=p.base_event_id,
        new_opens_at=p.new_opens_at,
        new_due_at=p.new_due_at,
        comment=p.comment,
        status=p.status,
    )


@router.post(
    "/proposals/{proposal_id}/decision",
    operation_id="decideProposal",
    status_code=204,
    tags=["proposals"],
)
async def decide_proposal(
    proposal_id: int, body: sc.DecideProposalIn, s: SessionDep, actor: ActorDep, now: NowDep
):
    await proposals.decide(s, actor, proposal_id, body.accept, now)
    return Response(status_code=204)
