from datetime import date, datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import (
    ARRAY,
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from hackit.db.base import Base
from hackit.domain.types import (
    BriefStatus,
    EventKind,
    HackFormat,
    HackStatus,
    ImageKind,
    ImportStatus,
    ImportStep,
    InviteStatus,
    NoteKind,
    OutboxStatus,
    PartStatus,
    ProposalStatus,
)

TS = DateTime(timezone=True)


def enum_col(e: type[StrEnum]) -> Enum:
    """Enum как VARCHAR + CHECK (без нативных типов PG)."""
    return Enum(
        e, native_enum=False, create_constraint=True, length=32, name=f"ck_{e.__name__.lower()}"
    )


def _now():
    return mapped_column(TS, server_default=func.now())


def fk(target: str, *, cascade: bool = False, ondelete: str | None = None):
    return ForeignKey(target, ondelete="CASCADE" if cascade else ondelete)


class User(Base):
    __tablename__ = "user"

    id: Mapped[int] = mapped_column(primary_key=True)
    tg_id: Mapped[int | None] = mapped_column(BigInteger, unique=True)
    username: Mapped[str | None] = mapped_column(String(64), unique=True)  # lower-case
    display_name: Mapped[str] = mapped_column(String(200))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=sql_text("true"))
    created_at: Mapped[datetime] = _now()


class InviteLink(Base):
    __tablename__ = "invite_link"

    token: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_by: Mapped[int] = mapped_column(fk("user.id"))
    used_by: Mapped[int | None] = mapped_column(fk("user.id"))
    used_at: Mapped[datetime | None] = mapped_column(TS)
    expires_at: Mapped[datetime] = mapped_column(TS)


class Team(Base):
    __tablename__ = "team"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(200), unique=True)
    captain_id: Mapped[int] = mapped_column(fk("user.id"))
    chat_id: Mapped[int | None] = mapped_column(BigInteger)
    # индекс палитры 0..TEAM_COLORS-1 (domain.teams); ставит create_team
    color: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    created_at: Mapped[datetime] = _now()


class TeamMember(Base):
    __tablename__ = "team_member"

    team_id: Mapped[int] = mapped_column(fk("team.id", cascade=True), primary_key=True)
    user_id: Mapped[int] = mapped_column(fk("user.id"), primary_key=True)
    joined_at: Mapped[datetime] = _now()


class TeamInvitation(Base):
    __tablename__ = "team_invitation"

    id: Mapped[int] = mapped_column(primary_key=True)
    team_id: Mapped[int] = mapped_column(fk("team.id", cascade=True))
    user_id: Mapped[int] = mapped_column(fk("user.id"))
    invited_by: Mapped[int] = mapped_column(fk("user.id"))
    status: Mapped[InviteStatus] = mapped_column(
        enum_col(InviteStatus), default=InviteStatus.pending
    )
    created_at: Mapped[datetime] = _now()


class Hackathon(Base):
    __tablename__ = "hackathon"

    id: Mapped[int] = mapped_column(primary_key=True)
    status: Mapped[HackStatus] = mapped_column(enum_col(HackStatus), default=HackStatus.review)
    submitted_by: Mapped[int] = mapped_column(fk("user.id"))
    reviewed_by: Mapped[int | None] = mapped_column(fk("user.id"))
    source_url: Mapped[str] = mapped_column(Text, unique=True)  # нормализованный
    title: Mapped[str] = mapped_column(Text)
    organizer: Mapped[str] = mapped_column(Text, default="", server_default="")
    description: Mapped[str] = mapped_column(Text, default="", server_default="")
    format: Mapped[HackFormat | None] = mapped_column(enum_col(HackFormat))
    location: Mapped[str] = mapped_column(Text, default="", server_default="")
    website: Mapped[str] = mapped_column(Text, default="", server_default="")
    registration_url: Mapped[str] = mapped_column(Text, default="", server_default="")
    starts_on: Mapped[date | None] = mapped_column(Date)
    ends_on: Mapped[date | None] = mapped_column(Date)
    prize: Mapped[str] = mapped_column(Text, default="", server_default="")
    team_size: Mapped[str] = mapped_column(Text, default="", server_default="")
    tags: Mapped[list[str]] = mapped_column(
        ARRAY(Text), default=list, server_default=sql_text("'{}'")
    )
    banner_url: Mapped[str] = mapped_column(Text, default="", server_default="")
    # собственный конец регистрации (черновик/правка); эффективный — domain.registration
    registration_closes_at: Mapped[datetime | None] = mapped_column(TS)
    created_at: Mapped[datetime] = _now()
    updated_at: Mapped[datetime] = mapped_column(TS, server_default=func.now(), onupdate=func.now())


class ReviewBrief(Base):
    """Досье хака на ревью (domain.briefs): ответ ИИ, дубликаты, попытки, уведомление."""

    __tablename__ = "review_brief"

    hackathon_id: Mapped[int] = mapped_column(fk("hackathon.id", cascade=True), primary_key=True)
    status: Mapped[BriefStatus] = mapped_column(enum_col(BriefStatus), default=BriefStatus.pending)
    data: Mapped[dict[str, Any] | None] = mapped_column(JSONB)  # BriefAI.model_dump(mode="json")
    duplicates: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, default=list, server_default=sql_text("'[]'::jsonb")
    )  # [{id, title}]
    attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # растёт при каждом сбросе (reset_brief): результат ИИ, начатый до сброса, отбрасывается
    generation: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    error: Mapped[str] = mapped_column(Text, default="", server_default="")
    source_updated_at: Mapped[datetime | None] = mapped_column(TS)  # hackathon.updated_at
    notified_at: Mapped[datetime | None] = mapped_column(TS)
    created_at: Mapped[datetime] = _now()
    updated_at: Mapped[datetime] = mapped_column(TS, server_default=func.now())


class HackLink(Base):
    __tablename__ = "hack_link"

    id: Mapped[int] = mapped_column(primary_key=True)
    hackathon_id: Mapped[int] = mapped_column(fk("hackathon.id", cascade=True))
    label: Mapped[str] = mapped_column(Text)
    url: Mapped[str] = mapped_column(Text)
    sort: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


class Case(Base):
    __tablename__ = "case"

    id: Mapped[int] = mapped_column(primary_key=True)
    hackathon_id: Mapped[int] = mapped_column(fk("hackathon.id", cascade=True))
    title: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(Text, default="", server_default="")
    track: Mapped[str] = mapped_column(Text, default="", server_default="")
    prize: Mapped[str] = mapped_column(Text, default="", server_default="")
    sort: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


class Stage(Base):
    __tablename__ = "stage"

    id: Mapped[int] = mapped_column(primary_key=True)
    hackathon_id: Mapped[int] = mapped_column(fk("hackathon.id", cascade=True))
    title: Mapped[str] = mapped_column(Text)
    starts_on: Mapped[date | None] = mapped_column(Date)
    ends_on: Mapped[date | None] = mapped_column(Date)
    sort: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    is_post_results: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=sql_text("false")
    )


class BaseEvent(Base):
    __tablename__ = "base_event"

    id: Mapped[int] = mapped_column(primary_key=True)
    hackathon_id: Mapped[int] = mapped_column(fk("hackathon.id", cascade=True))
    stage_id: Mapped[int] = mapped_column(fk("stage.id", cascade=True))
    title: Mapped[str] = mapped_column(Text)
    kind: Mapped[EventKind] = mapped_column(enum_col(EventKind), default=EventKind.team)
    opens_at: Mapped[datetime | None] = mapped_column(TS)
    due_at: Mapped[datetime | None] = mapped_column(TS)
    action_url: Mapped[str | None] = mapped_column(Text)
    sort: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


class Participation(Base):
    __tablename__ = "participation"
    __table_args__ = (
        UniqueConstraint("team_id", "hackathon_id", name="uq_participation_team_hack"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    team_id: Mapped[int] = mapped_column(fk("team.id", cascade=True))
    hackathon_id: Mapped[int] = mapped_column(fk("hackathon.id", cascade=True))
    status: Mapped[PartStatus] = mapped_column(enum_col(PartStatus), default=PartStatus.considering)
    participating_since: Mapped[datetime | None] = mapped_column(TS)
    outcome_place: Mapped[int | None] = mapped_column(Integer)
    outcome_stage_id: Mapped[int | None] = mapped_column(fk("stage.id", ondelete="SET NULL"))
    finished_at: Mapped[datetime | None] = mapped_column(TS)
    created_at: Mapped[datetime] = _now()


class RosterEntry(Base):
    __tablename__ = "roster_entry"

    participation_id: Mapped[int] = mapped_column(
        fk("participation.id", cascade=True), primary_key=True
    )
    user_id: Mapped[int] = mapped_column(fk("user.id"), primary_key=True)


class ParticipationCase(Base):
    __tablename__ = "participation_case"

    participation_id: Mapped[int] = mapped_column(
        fk("participation.id", cascade=True), primary_key=True
    )
    case_id: Mapped[int] = mapped_column(fk("case.id", cascade=True), primary_key=True)


class Submission(Base):
    __tablename__ = "submission"
    __table_args__ = (UniqueConstraint("participation_id", "case_id", name="uq_submission_case"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    participation_id: Mapped[int] = mapped_column(fk("participation.id", cascade=True))
    case_id: Mapped[int] = mapped_column(fk("case.id"))
    revision: Mapped[int] = mapped_column(default=0, server_default="0")
    confirmed_at: Mapped[datetime | None] = mapped_column(TS)
    confirmed_by: Mapped[int | None] = mapped_column(fk("user.id"))


class SubmissionItem(Base):
    __tablename__ = "submission_item"
    __table_args__ = (UniqueConstraint("submission_id", "title_key", name="uq_submission_title"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    submission_id: Mapped[int] = mapped_column(fk("submission.id", cascade=True))
    title: Mapped[str] = mapped_column(String(120))
    title_key: Mapped[str] = mapped_column(Text)
    assignee_id: Mapped[int | None] = mapped_column(fk("user.id"))
    url: Mapped[str | None] = mapped_column(Text)


class TeamEvent(Base):
    __tablename__ = "team_event"
    __table_args__ = (
        CheckConstraint("system IN ('reg', 'ask', 'add')", name="ck_team_event_system"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    participation_id: Mapped[int] = mapped_column(fk("participation.id", cascade=True))
    base_event_id: Mapped[int | None] = mapped_column(fk("base_event.id", ondelete="SET NULL"))
    stage_id: Mapped[int] = mapped_column(fk("stage.id", cascade=True))
    title: Mapped[str] = mapped_column(Text)
    kind: Mapped[EventKind] = mapped_column(enum_col(EventKind))
    opens_at: Mapped[datetime | None] = mapped_column(TS)
    due_at: Mapped[datetime | None] = mapped_column(TS)
    action_url: Mapped[str | None] = mapped_column(Text)
    assignee_id: Mapped[int | None] = mapped_column(fk("user.id"))
    overridden: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=sql_text("false")
    )
    cancelled_at: Mapped[datetime | None] = mapped_column(TS)
    sort: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # системное дело новичка (domain.participation): 'reg' — своё «Зарегистрироваться»,
    # 'ask' — «попроси капитана добавить тебя», 'add' — «добавь новичка»; иначе None
    system: Mapped[str | None] = mapped_column(String(8))
    # о ком дело 'ask' / 'add' (новичок)
    subject_user_id: Mapped[int | None] = mapped_column(fk("user.id"))


class ActionState(Base):
    __tablename__ = "action_state"
    __table_args__ = (UniqueConstraint("team_event_id", "user_id", name="uq_action_state"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    team_event_id: Mapped[int] = mapped_column(fk("team_event.id", cascade=True))
    user_id: Mapped[int] = mapped_column(fk("user.id"))
    done_at: Mapped[datetime | None] = mapped_column(TS)
    done_by: Mapped[int | None] = mapped_column(fk("user.id"))
    snoozed_until: Mapped[datetime | None] = mapped_column(TS)
    last_slot_at: Mapped[datetime | None] = mapped_column(TS)
    tg_message_id: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = _now()


class Note(Base):
    __tablename__ = "note"

    id: Mapped[int] = mapped_column(primary_key=True)
    participation_id: Mapped[int] = mapped_column(fk("participation.id", cascade=True))
    author_id: Mapped[int] = mapped_column(fk("user.id"))
    kind: Mapped[NoteKind] = mapped_column(enum_col(NoteKind))
    url: Mapped[str | None] = mapped_column(Text)
    title: Mapped[str | None] = mapped_column(Text)
    text: Mapped[str | None] = mapped_column(Text)
    important: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=sql_text("false")
    )
    created_at: Mapped[datetime] = _now()
    updated_at: Mapped[datetime] = mapped_column(TS, server_default=func.now(), onupdate=func.now())


class DateProposal(Base):
    __tablename__ = "date_proposal"
    __table_args__ = (
        CheckConstraint(
            "(team_event_id IS NOT NULL) <> (base_event_id IS NOT NULL)",
            name="ck_date_proposal_one_target",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    team_event_id: Mapped[int | None] = mapped_column(fk("team_event.id", cascade=True))
    base_event_id: Mapped[int | None] = mapped_column(fk("base_event.id", cascade=True))
    proposer_id: Mapped[int] = mapped_column(fk("user.id"))
    new_opens_at: Mapped[datetime | None] = mapped_column(TS)
    new_due_at: Mapped[datetime | None] = mapped_column(TS)
    comment: Mapped[str] = mapped_column(Text, default="", server_default="")
    status: Mapped[ProposalStatus] = mapped_column(
        enum_col(ProposalStatus), default=ProposalStatus.pending
    )
    decided_by: Mapped[int | None] = mapped_column(fk("user.id"))
    created_at: Mapped[datetime] = _now()


class Poll(Base):
    __tablename__ = "poll"

    id: Mapped[int] = mapped_column(primary_key=True)
    participation_id: Mapped[int] = mapped_column(fk("participation.id", cascade=True))
    tg_poll_id: Mapped[str] = mapped_column(String(64), unique=True)
    tg_message_id: Mapped[int] = mapped_column(BigInteger)
    kind: Mapped[str] = mapped_column(String(16))  # interest | case
    options: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)  # [{label, case_id|null}]

    __table_args__ = (CheckConstraint("kind IN ('interest', 'case')", name="ck_poll_kind"),)


class PollVote(Base):
    __tablename__ = "poll_vote"

    poll_id: Mapped[int] = mapped_column(fk("poll.id", cascade=True), primary_key=True)
    user_id: Mapped[int] = mapped_column(fk("user.id"), primary_key=True)
    option_ids: Mapped[list[int]] = mapped_column(ARRAY(Integer))


class PostDraft(Base):
    __tablename__ = "post_draft"
    __table_args__ = (
        CheckConstraint("status IN ('draft', 'published')", name="ck_post_draft_status"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    participation_id: Mapped[int] = mapped_column(fk("participation.id", cascade=True))
    text: Mapped[str] = mapped_column(Text)
    image_kind: Mapped[ImageKind] = mapped_column(enum_col(ImageKind), default=ImageKind.banner)
    image_bytes: Mapped[bytes | None] = mapped_column(LargeBinary)
    status: Mapped[str] = mapped_column(String(16), default="draft", server_default="draft")
    published_message_id: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = _now()


class FeedItem(Base):
    __tablename__ = "feed_item"

    id: Mapped[int] = mapped_column(primary_key=True)
    source: Mapped[str] = mapped_column(String(64))
    url: Mapped[str] = mapped_column(Text, unique=True)
    title: Mapped[str] = mapped_column(Text)
    seen_at: Mapped[datetime] = mapped_column(TS, server_default=func.now())
    hackathon_id: Mapped[int | None] = mapped_column(fk("hackathon.id"))


class FeedFailure(Base):
    """Сколько раз запись ленты не разобралась; после 3 — FeedItem без хака (повторов нет)."""

    __tablename__ = "feed_failure"

    url: Mapped[str] = mapped_column(Text, primary_key=True)  # нормализованный
    attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    last_error: Mapped[str] = mapped_column(Text, default="", server_default="")
    updated_at: Mapped[datetime] = mapped_column(TS, server_default=func.now())


class ImportJob(Base):
    """Разбор ссылки фоновой задачей web-процесса (domain.imports, importer.jobs)."""

    __tablename__ = "import_job"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(fk("user.id", cascade=True), index=True)
    url: Mapped[str] = mapped_column(Text)
    status: Mapped[ImportStatus] = mapped_column(
        enum_col(ImportStatus), default=ImportStatus.running
    )
    step: Mapped[ImportStep | None] = mapped_column(enum_col(ImportStep))  # текущий шаг
    steps_done: Mapped[list[str]] = mapped_column(
        ARRAY(Text), default=list, server_default=sql_text("'{}'")
    )
    # {"draft": HackathonDraft (json), "duplicates": [{id, title}], "registration_closed",
    #  "warnings": [str]}
    result: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    error: Mapped[str] = mapped_column(Text, default="", server_default="")
    created_at: Mapped[datetime] = _now()


class Outbox(Base):
    __tablename__ = "outbox"
    __table_args__ = (
        CheckConstraint("method IN ('message', 'photo', 'poll', 'edit')", name="ck_outbox_method"),
        Index("ix_outbox_status_send_after", "status", "send_after"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    dedup_key: Mapped[str] = mapped_column(String(200), unique=True)
    chat_id: Mapped[int] = mapped_column(BigInteger)
    method: Mapped[str] = mapped_column(String(16))
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB)
    send_after: Mapped[datetime] = mapped_column(TS)
    status: Mapped[OutboxStatus] = mapped_column(
        enum_col(OutboxStatus), default=OutboxStatus.pending
    )
    sent_at: Mapped[datetime | None] = mapped_column(TS)
    tg_message_id: Mapped[int | None] = mapped_column(BigInteger)
    attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    last_error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _now()
