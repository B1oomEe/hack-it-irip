import datetime as _dt
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from hackit import clock


class HackStatus(StrEnum):
    review = "review"
    pool = "pool"
    rejected = "rejected"
    archived = "archived"  # регистрация закрыта: не в ленте, взять нельзя


class PartStatus(StrEnum):
    considering = "considering"
    proposed = "proposed"
    participating = "participating"
    declined = "declined"
    finished = "finished"


class EventKind(StrEnum):
    personal = "personal"
    team = "team"
    milestone = "milestone"


class HackFormat(StrEnum):
    online = "online"
    offline = "offline"
    hybrid = "hybrid"


class InviteStatus(StrEnum):
    pending = "pending"
    accepted = "accepted"
    declined = "declined"


class ProposalStatus(StrEnum):
    pending = "pending"
    accepted = "accepted"
    rejected = "rejected"


class NoteKind(StrEnum):
    link = "link"
    note = "note"


class ImageKind(StrEnum):
    banner = "banner"
    generated = "generated"


class OutboxStatus(StrEnum):
    pending = "pending"
    sent = "sent"
    failed = "failed"
    skipped = "skipped"


class PollKind(StrEnum):
    interest = "interest"
    case = "case"


class PostStatus(StrEnum):
    draft = "draft"
    published = "published"


class OutboxMethod(StrEnum):
    message = "message"
    photo = "photo"
    poll = "poll"
    edit = "edit"


class BriefStatus(StrEnum):
    pending = "pending"
    ready = "ready"
    failed = "failed"


class BriefVerdict(StrEnum):
    take = "take"
    maybe = "maybe"
    skip = "skip"


class ImportStatus(StrEnum):
    running = "running"
    done = "done"
    failed = "failed"


class ImportStep(StrEnum):
    """Шаги разбора ссылки (`importer.extract` + дубли в `importer.jobs`), по порядку."""

    fetch = "fetch"
    render = "render"  # только если статика без дат
    ai = "ai"
    check = "check"  # ссылки и даты сверяются со страницей
    dups = "dups"


# Источник эффективного дедлайна регистрации (`domain.registration.Deadline.source`)
RegSource = Literal["hack", "event", "brief", "start"]


def _reg_date(v: str | None) -> str | None:
    """Дата конца регистрации от ИИ/формы: каноническая строка или None, если не разобрать."""
    if not v or not v.strip():
        return None
    try:
        clock.parse_local(v)
    except ValueError:
        return None
    return clock.canonical_date_str(v)


@dataclass(frozen=True)
class Actor:
    user_id: int
    is_superadmin: bool


# Черновик хакатона: он же JSON-схема для ИИ и тело API.
# Даты — строки YYYY-MM-DD или YYYY-MM-DDTHH:MM (МСК); id задаётся только при правке.
class EventDraft(BaseModel):
    title: str
    kind: EventKind
    opens_at: str | None = None
    due_at: str | None = None
    action_url: str | None = None
    id: int | None = None


class StageDraft(BaseModel):
    title: str
    starts_on: str | None = None
    ends_on: str | None = None
    is_post_results: bool = False
    events: list[EventDraft] = Field(default_factory=list)
    id: int | None = None


class CaseDraft(BaseModel):
    title: str
    description: str | None = None
    track: str | None = None
    prize: str | None = None
    id: int | None = None


class LinkDraft(BaseModel):
    label: str
    url: str


class HackathonDraft(BaseModel):
    title: str
    organizer: str = ""
    description: str = ""
    format: HackFormat | None = None
    location: str = ""
    website: str = ""
    registration_url: str = ""
    starts_on: str
    ends_on: str
    prize: str = ""
    team_size: str = ""
    tags: list[str] = Field(default_factory=list)
    banner_url: str | None = None
    links: list[LinkDraft] = Field(default_factory=list)
    cases: list[CaseDraft] = Field(default_factory=list)
    stages: list[StageDraft] = Field(default_factory=list)
    # Конец регистрации — в формате дат ивентов; только явно указанный на странице.
    # Неразборчивое значение (ИИ) превращается в None.
    registration_closes_at: str | None = None

    @field_validator("registration_closes_at")
    @classmethod
    def _reg(cls, v: str | None) -> str | None:
        return _reg_date(v)


class EventType(StrEnum):
    """Что за событие на странице анонса (ответ ИИ при импорте)."""

    hackathon = "hackathon"
    competition = "competition"  # чемпионат, CTF, олимпиада, ML-конкурс
    conference = "conference"  # конференция, митап, форум
    course = "course"  # курс, школа, интенсив, магистратура, стажировка
    report = "report"  # исследование, отчёт, статья
    other = "other"


class AIDraft(HackathonDraft):
    """Схема ответа ИИ при разборе анонса: черновик + что за событие. Не уходит в API:
    `event_type` и `team_participation` нужны только проверкам импорта (`importer.quality`)."""

    event_type: EventType = Field(
        description="hackathon — хакатон; competition — соревнование, чемпионат, CTF, "
        "олимпиада, ML-конкурс; conference — конференция, митап, форум; course — курс, "
        "школа, интенсив, магистратура, стажировка, акселератор; report — исследование, "
        "отчёт, статья; other — прочее"
    )
    team_participation: bool = Field(
        description="true — участвовать можно командой (в т.ч. «лично или в команде»); "
        "false — только лично или участия нет вовсе"
    )

    @field_validator("prize", "team_size", mode="before")
    @classmethod
    def _optional_text(cls, value: Any) -> Any:
        # Только в ответе ИИ явный null равнозначен пропущенному полю.
        return "" if value is None else value


@dataclass(frozen=True)
class MyAction:
    state_id: int
    participation_id: int
    team_name: str
    hack_title: str
    event_title: str
    kind: EventKind
    due_at: datetime | None
    action_url: str | None
    snoozed_until: datetime | None


# --- Не задано (для частичных правок: update_team_event и т. п.) ---


class _Unset:
    _inst = None

    def __new__(cls):
        if cls._inst is None:
            cls._inst = super().__new__(cls)
        return cls._inst

    def __repr__(self) -> str:
        return "UNSET"

    def __bool__(self) -> bool:
        return False


UNSET: Any = _Unset()
"""Значение по умолчанию «поле не меняется» (отличается от None = «очистить»)."""


# --- Страница участия (participation.get_view) ---


class UserRef(BaseModel):
    id: int
    display_name: str
    username: str | None


class SubmissionPerson(BaseModel):
    id: int
    display_name: str


class SubmissionItemView(BaseModel):
    id: int
    title: str
    assignee: SubmissionPerson | None
    url: str | None
    can_edit_link: bool


class SubmissionView(BaseModel):
    revision: int
    items: list[SubmissionItemView]
    total: int
    ready_count: int
    confirmed_at: datetime | None
    confirmed_by: int | None
    can_manage: bool
    can_confirm: bool
    assignees: list[SubmissionPerson]
    read_only_reason: str | None


class RosterItem(BaseModel):
    user: UserRef
    has_started_bot: bool  # у человека есть tg_id (нажал /start)


class EventStatusItem(BaseModel):
    """Галочка одного человека по ивенту (строка ActionState)."""

    state_id: int
    user: UserRef
    done_at: datetime | None
    has_started_bot: bool


class TeamEventView(BaseModel):
    id: int
    base_event_id: int | None
    stage_id: int
    title: str
    kind: EventKind
    opens_at: datetime | None
    due_at: datetime | None
    action_url: str | None
    assignee: UserRef | None
    overridden: bool
    cancelled_at: datetime | None
    sort: int
    # personal — по строке на каждого из состава; team — ответственный; milestone — пусто.
    # Порядок — по display_name.
    statuses: list[EventStatusItem]


class StageView(BaseModel):
    id: int
    title: str
    starts_on: _dt.date | None
    ends_on: _dt.date | None
    sort: int
    is_post_results: bool
    events: list[TeamEventView]  # ивенты команды этого этапа, по (sort, id); отменённые тоже


class TeamRef(BaseModel):
    id: int
    name: str
    captain_id: int
    has_chat: bool


class TeamParticipation(BaseModel):
    """Участие команды человека в хаке (`participation.mine_for_hacks`): «уже взят» в Пуле
    и «Уже в работе — открыть участие» у хака. Имя и цвет команды — из `/me`."""

    participation_id: int
    team_id: int
    status: PartStatus


class HackSummary(BaseModel):
    id: int
    status: HackStatus
    title: str
    organizer: str
    description: str
    format: HackFormat | None
    location: str
    website: str
    registration_url: str
    starts_on: _dt.date | None
    ends_on: _dt.date | None
    prize: str
    team_size: str
    tags: list[str]
    banner_url: str
    links: list[LinkDraft] = Field(default_factory=list)  # ссылки хака, по sort
    # эффективный дедлайн регистрации (`registration.deadlines`, МСК) и его источник;
    # дефолты — чтобы `model_validate(orm, from_attributes=True)` не падал без них
    registration_deadline: datetime | None = None
    registration_source: RegSource | None = None
    # участия в хаке команд, где состоит смотрящий (`participation.mine_for_hacks`), по id
    # команды; заполняют список Пула и деталь хака, в остальных местах пусто
    my_participations: list[TeamParticipation] = Field(default_factory=list)


class CaseItem(BaseModel):
    id: int
    title: str
    description: str
    track: str
    prize: str
    selected: bool  # выбран командой (ParticipationCase)


class NoteView(BaseModel):
    id: int
    kind: NoteKind
    url: str | None
    title: str | None
    text: str | None
    important: bool
    author: UserRef
    created_at: datetime
    updated_at: datetime


class PollOptionView(BaseModel):
    index: int  # номер варианта (PollVote.option_ids)
    label: str
    case_id: int | None
    voters: list[UserRef]


class PollView(BaseModel):
    id: int
    kind: PollKind
    options: list[PollOptionView]


class ParticipationChoice(BaseModel):
    """Участие, к которому можно прикрепить ссылку/заметку (выбор в боте)."""

    participation_id: int
    team_name: str
    hack_title: str


class ParticipationView(BaseModel):
    id: int
    status: PartStatus
    participating_since: datetime | None
    finished_at: datetime | None
    outcome_place: int | None
    outcome_stage_id: int | None
    team: TeamRef
    hackathon: HackSummary
    can_manage: bool  # смотрящий — капитан команды или суперадмин
    roster: list[RosterItem]  # по display_name
    cases: list[CaseItem]  # все кейсы хака, по (sort, id), с флагом selected
    stages: list[StageView]  # по (sort, id)
    notes: list[NoteView]  # новые сверху (created_at desc, id desc)
    polls: list[PollView]  # по id
    # разрешённые переходы статуса (порядок таблицы, без `finished` — он через finish);
    # пусто, если смотрящий не может управлять
    next_statuses: list[PartStatus] = Field(default_factory=list)
    # смотрящий в составе «участвуем» и вступил в команду после конца регистрации
    # (эффективный дедлайн) — на платформу хакатона его добавляет капитан
    late_joiner: bool = False


# --- Витрина (showcase) ---

Medal = Literal["gold", "silver", "bronze"]


class HistoryItem(BaseModel):
    hack_id: int
    team_id: int
    participation_id: int
    hack_title: str
    team_name: str
    date: _dt.date  # hackathon.ends_on, иначе дата finished_at по МСК
    place: int | None
    stage_title: str | None  # этап исхода (outcome_stage), если завершено на этапе
    reached_final: bool


class Showcase(BaseModel):
    title: str = ""  # имя команды / `display_name` человека
    hackathons: int
    finals: int
    prizes: int
    medals: dict[Medal, int]  # всегда все три ключа
    history: list[HistoryItem]  # по date desc


class TeamCard(BaseModel):
    team_id: int
    name: str
    hackathons: int
    prizes: int
    medals: dict[Medal, int]  # всегда все три ключа


# --- Команда (teams.get_detail) ---


class UserOut(UserRef):
    has_started_bot: bool  # у человека есть tg_id (нажал /start)


class ParticipationBrief(BaseModel):
    id: int
    hackathon_id: int
    hack_title: str
    status: PartStatus


class InvitationOut(BaseModel):
    id: int
    user: UserOut
    status: InviteStatus


class MyInvitation(BaseModel):
    """Приглашение в команду, ждущее ответа смотрящего (listMyInvitations)."""

    id: int
    team_id: int
    team_name: str
    captain: UserRef
    created_at: datetime


class TeamDetail(TeamRef):
    members: list[UserOut]  # по display_name
    participations: list[ParticipationBrief]  # по id
    invitations: list[InvitationOut]  # pending, по id; пусто, если смотрящий не капитан/суперадмин
    # ссылка «добавить бота в группу» (t.me/<bot>?startgroup=bind-<id>): только капитану
    # и суперадмину, иначе None
    bind_url: str | None = None


# --- Досье хака для ревью (domain.briefs, domain.review_facts) ---


def _cut(value: str, limit: int) -> str:
    value = " ".join(value.split())
    return value if len(value) <= limit else value[: limit - 1].rstrip() + "…"


def _cut_list(values: list[str], limit: int, item_limit: int) -> list[str]:
    out = [_cut(v, item_limit) for v in values if v and v.strip()]
    return out[:limit]


class BriefAI(BaseModel):
    """Ответ ИИ для досье (схема `llm.structured`). Валидаторы обрезают длинное, а не
    падают; неразборчивая дата регистрации превращается в null."""

    summary: str = Field(description="2–3 предложения: о чём хакатон (до 400 символов)")
    audience: str = Field(description="Кому зайдёт, одной фразой (до 160 символов)")
    highlights: list[str] = Field(
        default_factory=list, description="До 4 сильных сторон, каждая до 90 символов"
    )
    red_flags: list[str] = Field(
        default_factory=list, description="До 4 качественных рисков, каждый до 90 символов"
    )
    verdict: BriefVerdict = Field(description="take — брать, maybe — подумать, skip — мимо")
    verdict_reason: str = Field(description="Причина вердикта (до 200 символов)")
    registration_closes_at: str | None = Field(
        default=None,
        description="Конец регистрации: ГГГГ-ММ-ДД или ГГГГ-ММ-ДДTЧЧ:ММ (МСК), только если "
        "явно указан в тексте; иначе null",
    )

    @field_validator("summary")
    @classmethod
    def _summary(cls, v: str) -> str:
        return _cut(v, 400)

    @field_validator("audience")
    @classmethod
    def _audience(cls, v: str) -> str:
        return _cut(v, 160)

    @field_validator("verdict_reason")
    @classmethod
    def _reason(cls, v: str) -> str:
        return _cut(v, 200)

    @field_validator("highlights", "red_flags")
    @classmethod
    def _lists(cls, v: list[str]) -> list[str]:
        return _cut_list(v, 4, 90)

    @field_validator("verdict", mode="before")
    @classmethod
    def _verdict(cls, v: Any) -> Any:
        return v.strip().lower() if isinstance(v, str) else v

    @field_validator("registration_closes_at")
    @classmethod
    def _reg(cls, v: str | None) -> str | None:
        return _reg_date(v)


class TimelinePoint(BaseModel):
    label: str
    at: str  # ISO: ГГГГ-ММ-ДД или ГГГГ-ММ-ДДTЧЧ:ММ (МСК)
    kind: Literal["registration", "start", "end", "deadline", "stage"]


class ReviewFacts(BaseModel):
    """Факты досье, посчитанные кодом (`review_facts`)."""

    registration_closes_at: str | None  # ISO, как в TimelinePoint.at
    registration_source: Literal["hack", "event", "ai"] | None
    starts_on: _dt.date | None
    ends_on: _dt.date | None
    duration_days: int | None
    timeline: list[TimelinePoint]  # по времени, не больше 8
    flags: list[str]


class DuplicateOut(BaseModel):
    """Похожий хак (строка `review_brief.duplicates`)."""

    id: int
    title: str


class ReviewCard(BaseModel):
    """Карточка очереди ревью: хак, досье и факты (`briefs.review_cards`)."""

    hack: HackSummary
    source_url: str
    submitted_by: UserRef | None
    brief_status: BriefStatus
    brief: BriefAI | None
    brief_error: str
    facts: ReviewFacts
    flags: list[str]
    duplicates: list[DuplicateOut]
    stage_count: int
    case_count: int


# --- Календарь команд пользователя (calendar.my_calendar) ---


class CalendarTeam(BaseModel):
    id: int
    name: str
    color: int  # индекс палитры команд


class CalendarStage(BaseModel):
    title: str
    starts_on: _dt.date | None
    ends_on: _dt.date | None


class CalendarHack(BaseModel):
    """Хак, взятый командой: даты — настоящие даты хака (сетка рисует по ним или не рисует)."""

    participation_id: int
    team_id: int
    hack_id: int
    title: str
    status: PartStatus
    starts_on: _dt.date | None
    ends_on: _dt.date | None
    stages: list[CalendarStage]  # этапы хака по sort


class CalendarEvent(BaseModel):
    team_event_id: int
    participation_id: int
    team_id: int
    title: str
    kind: EventKind
    opens_at: datetime | None
    due_at: datetime
    action_url: str | None


class CalendarView(BaseModel):
    teams: list[CalendarTeam]  # все команды пользователя, по имени
    hacks: list[CalendarHack]  # пересекают диапазон или с событием в нём
    events: list[CalendarEvent]  # due_at в диапазоне (МСК), не отменённые; по due_at
