"""Схемы API. Доменные pydantic-DTO (`ParticipationView`, `Showcase`, `HackathonDraft`…)
используются как есть; dataclass-DTO и ORM-объекты отображаются в модели ниже."""

from datetime import datetime
from typing import Literal

from pydantic import AwareDatetime, BaseModel, Field

from hackit.domain.types import (  # noqa: F401
    CaseDraft,
    DuplicateOut,
    EventKind,
    HackathonDraft,
    HackSummary,
    ImageKind,
    ImportStatus,
    ImportStep,
    InviteStatus,
    LinkDraft,
    NoteKind,
    PartStatus,
    ProposalStatus,
    StageDraft,
    TeamRef,
    UserOut,
)

# --- me / users ---


class TeamBrief(BaseModel):
    id: int
    name: str
    is_captain: bool
    color: int  # индекс палитры команд (`teams.TEAM_COLORS`)
    members_count: int = 0
    active_count: int = 0  # участия considering/proposed/participating


class MeOut(BaseModel):
    user: UserOut
    is_superadmin: bool
    teams: list[TeamBrief]


class MyActionOut(BaseModel):
    state_id: int
    participation_id: int
    team_name: str
    hack_title: str
    event_title: str
    kind: EventKind
    due_at: datetime | None
    action_url: str | None
    snoozed_until: datetime | None


class ActionStateOut(BaseModel):
    state_id: int
    done_at: datetime | None
    snoozed_until: datetime | None


class SnoozeOut(BaseModel):
    snoozed_until: datetime


# --- хакатоны ---


class HackathonDetail(HackSummary):
    """Хакатон целиком в форме черновика (id этапов/ивентов/кейсов — для правки и предложений)."""

    submitted_by: int
    # собственное поле хака (`YYYY-MM-DDTHH:MM` МСК), не эффективный дедлайн
    registration_closes_at: str | None
    links: list[LinkDraft]
    cases: list[CaseDraft]
    stages: list[StageDraft]


class ImportIn(BaseModel):
    url: str


class ImportOut(BaseModel):
    draft: HackathonDraft
    duplicates: list[DuplicateOut]


class ImportStartOut(BaseModel):
    id: int


class ImportJobOut(BaseModel):
    """Задача разбора ссылки: шаги по факту, итог — когда `status == done`."""

    status: ImportStatus
    step: ImportStep | None  # текущий шаг (у failed — на котором упало)
    steps_done: list[ImportStep]
    draft: HackathonDraft | None
    duplicates: list[DuplicateOut]
    registration_closed: bool  # эффективный дедлайн черновика уже прошёл
    # замечания разбора: событие завершилось, даты не со страницы, не командный хакатон,
    # нет ссылки регистрации у организатора (без неё хак не попадёт в каталог)
    warnings: list[str]
    error: str


class SubmitIn(BaseModel):
    draft: HackathonDraft
    source_url: str


class UpdateHackathonIn(BaseModel):
    draft: HackathonDraft


class ReviewIn(BaseModel):
    approve: bool


# --- команды ---


class TeamListItem(TeamRef):
    """Строка «Все команды» (`listTeams`): `TeamRef` и счётчики, как у `TeamBrief`."""

    members_count: int = 0
    active_count: int = 0  # участия considering/proposed/participating


class CreateTeamIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)


class RenameTeamIn(BaseModel):
    """Пустое и из пробелов отвергает домен — своим текстом, а не ошибкой валидации."""

    name: str = Field(max_length=200)


class InviteIn(BaseModel):
    user_id: int


class InvitationCreated(BaseModel):
    id: int
    team_id: int
    user_id: int
    status: InviteStatus


class AnswerInvitationIn(BaseModel):
    accept: bool


class TransferCaptainIn(BaseModel):
    user_id: int


class TakeHackathonIn(BaseModel):
    hackathon_id: int


# --- участие ---


class UpdateParticipationIn(BaseModel):
    """Передайте только то, что меняете."""

    roster: list[int] | None = None  # user_id; ровно этот состав
    case_ids: list[int] | None = None  # ровно эти кейсы


class SetStatusIn(BaseModel):
    status: PartStatus


class FinishIn(BaseModel):
    """Ровно одно из place / stage_id."""

    place: int | None = Field(default=None, ge=1)
    stage_id: int | None = None


class AddTeamEventIn(BaseModel):
    """Даты — с часовым поясом (ISO 8601 со смещением); начало не позже дедлайна."""

    stage_id: int
    title: str = Field(min_length=1, pattern=r"\S")
    kind: EventKind
    opens_at: AwareDatetime | None = None
    due_at: AwareDatetime | None = None
    action_url: str | None = None
    assignee_id: int | None = None


class UpdateTeamEventIn(BaseModel):
    """Частичная правка: не переданное не меняется, null очищает. Даты — с поясом."""

    title: str | None = None
    opens_at: AwareDatetime | None = None
    due_at: AwareDatetime | None = None
    action_url: str | None = None
    assignee_id: int | None = None


class AddNoteIn(BaseModel):
    kind: NoteKind
    url: str | None = None
    title: str | None = None
    text: str | None = None
    important: bool = False


class UpdateNoteIn(BaseModel):
    url: str | None = None
    title: str | None = None
    text: str | None = None
    important: bool | None = None


# --- предложения дат ---


class ProposeDateIn(BaseModel):
    """Ровно одна цель: team_event_id или base_event_id."""

    team_event_id: int | None = None
    base_event_id: int | None = None
    new_opens_at: AwareDatetime | None = None
    new_due_at: AwareDatetime | None = None
    comment: str = ""


class ProposalOut(BaseModel):
    id: int
    team_event_id: int | None
    base_event_id: int | None
    new_opens_at: datetime | None
    new_due_at: datetime | None
    comment: str
    status: ProposalStatus


class DecideProposalIn(BaseModel):
    accept: bool


# --- посты ---


class MakePostDraftIn(BaseModel):
    image_kind: ImageKind


class RegeneratePostIn(BaseModel):
    what: Literal["text", "image"]


class EditPostIn(BaseModel):
    text: str


class PostDraftOut(BaseModel):
    id: int
    participation_id: int
    text: str
    image_kind: ImageKind
    has_image: bool  # есть сгенерированная картинка (getPostImage)
    status: Literal["draft", "published"]


# --- админка ---


class AddUserIn(BaseModel):
    username: str


class InviteLinkOut(BaseModel):
    url: str


# --- материалы к сдаче ---


class SubmissionRevisionIn(BaseModel, extra="forbid"):
    revision: int = Field(strict=True, ge=0)


class SubmissionAssigneeIn(SubmissionRevisionIn):
    assignee_id: int = Field(strict=True, gt=0)


class SubmissionItemIn(SubmissionAssigneeIn):
    title: str


class SubmissionLinkIn(SubmissionRevisionIn):
    url: str
