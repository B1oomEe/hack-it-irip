"""ORM → схемы API (ORM-объекты наружу не отдаются)."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.api import schemas as sc
from hackit.db.models import (
    BaseEvent,
    Case,
    Hackathon,
    HackLink,
    Note,
    PostDraft,
    Stage,
    Team,
    User,
)
from hackit.domain import participation, registration
from hackit.domain.errors import NotFound
from hackit.domain.registration import Deadline
from hackit.domain.types import (
    Actor,
    CaseDraft,
    EventDraft,
    HackSummary,
    LinkDraft,
    NoteView,
    StageDraft,
    TeamParticipation,
    TeamRef,
    UserRef,
)


def user_out(u: User) -> sc.UserOut:
    return sc.UserOut(
        id=u.id,
        display_name=u.display_name,
        username=u.username,
        has_started_bot=u.tg_id is not None,
    )


def team_ref(t: Team) -> TeamRef:
    return TeamRef(id=t.id, name=t.name, captain_id=t.captain_id, has_chat=t.chat_id is not None)


def hack_summary(
    h: Hackathon, dl: Deadline | None, parts: list[TeamParticipation] | None = None
) -> HackSummary:
    """Карточка хака; `dl` — его дедлайн из `registration.deadlines`, `parts` — участия
    команд смотрящего из `participation.mine_for_hacks` (у списка — пачкой)."""
    return HackSummary.model_validate(h, from_attributes=True).model_copy(
        update={**registration.summary_fields(dl), "my_participations": parts or []}
    )


def _local(dt) -> str | None:
    return clock.to_msk(dt).strftime("%Y-%m-%dT%H:%M") if dt is not None else None


async def hack_detail(s: AsyncSession, actor: Actor, h: Hackathon) -> sc.HackathonDetail:
    links = await s.scalars(
        select(HackLink).where(HackLink.hackathon_id == h.id).order_by(HackLink.sort, HackLink.id)
    )
    cases = await s.scalars(
        select(Case).where(Case.hackathon_id == h.id).order_by(Case.sort, Case.id)
    )
    stages = list(
        await s.scalars(
            select(Stage).where(Stage.hackathon_id == h.id).order_by(Stage.sort, Stage.id)
        )
    )
    events = list(
        await s.scalars(
            select(BaseEvent)
            .where(BaseEvent.hackathon_id == h.id)
            .order_by(BaseEvent.sort, BaseEvent.id)
        )
    )
    dl = (await registration.deadlines(s, [h]))[h.id]
    return sc.HackathonDetail(
        **hack_summary(h, dl, await participation.mine_for_hack(s, actor, h.id)).model_dump(
            exclude={"links"}
        ),
        submitted_by=h.submitted_by,
        registration_closes_at=_local(h.registration_closes_at),
        links=[LinkDraft(label=x.label, url=x.url) for x in links],
        cases=[
            CaseDraft(
                id=c.id, title=c.title, description=c.description, track=c.track, prize=c.prize
            )
            for c in cases
        ],
        stages=[
            StageDraft(
                id=st.id,
                title=st.title,
                starts_on=st.starts_on.isoformat() if st.starts_on else None,
                ends_on=st.ends_on.isoformat() if st.ends_on else None,
                is_post_results=st.is_post_results,
                events=[
                    EventDraft(
                        id=e.id,
                        title=e.title,
                        kind=e.kind,
                        opens_at=_local(e.opens_at),
                        due_at=_local(e.due_at),
                        action_url=e.action_url,
                    )
                    for e in events
                    if e.stage_id == st.id
                ],
            )
            for st in stages
        ],
    )


async def note_view(s: AsyncSession, n: Note) -> NoteView:
    author = await s.get(User, n.author_id)
    if author is None:
        raise NotFound("Автор заметки не найден")
    return NoteView(
        id=n.id,
        kind=n.kind,
        url=n.url,
        title=n.title,
        text=n.text,
        important=n.important,
        author=UserRef(id=author.id, display_name=author.display_name, username=author.username),
        created_at=n.created_at,
        updated_at=n.updated_at,
    )


def post_draft_out(d: PostDraft) -> sc.PostDraftOut:
    return sc.PostDraftOut(
        id=d.id,
        participation_id=d.participation_id,
        text=d.text,
        image_kind=d.image_kind,
        has_image=bool(d.image_bytes),
        status=d.status,  # type: ignore[arg-type]
    )
