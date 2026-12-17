"""Публичная проекция. Читаем только поля анонса, без акторов и досье."""

import re
from datetime import date, datetime
from typing import Literal
from urllib.parse import unquote, urlsplit

from pydantic import BaseModel, Field, HttpUrl, field_validator
from sqlalchemy import func, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.db.models import BaseEvent, Case, Hackathon, Stage
from hackit.domain import registration
from hackit.domain.types import HackFormat, HackStatus

Sort = Literal["deadline", "title"]


class SdoSummary(BaseModel):
    id: int
    title: str
    organizer: str
    format: HackFormat | None
    location: str
    starts_on: date | None
    ends_on: date | None
    registration_deadline: datetime | None = Field(
        description="Конец регистрации по анонсу или событию, МСК. Неизвестный срок — null."
    )

    @field_validator("registration_deadline")
    @classmethod
    def to_moscow(cls, value: datetime | None) -> datetime | None:
        return clock.to_msk(value) if value else None


class SdoCase(BaseModel):
    title: str
    description: str
    track: str
    prize: str


class SdoStage(BaseModel):
    title: str
    starts_on: date | None
    ends_on: date | None


class SdoDetail(SdoSummary):
    description: str
    prize: str
    team_size: str
    website: str | None
    registration_url: str | None
    cases: list[SdoCase]
    stages: list[SdoStage]


class SdoPage(BaseModel):
    items: list[SdoSummary]
    total: int
    limit: int
    offset: int


# Не публикуем параметры, фрагменты, ссылки с учётными данными, адреса локальной
# сети или пути авторизации. Не переходим по ссылке и не разрешаем DNS.
_PRIVATE_PATH = re.compile(
    r"(?:^|[/._-])(?:invite|joinchat|private|access|auth|token|key|secret|password|session|"
    r"signature|apikey|authtoken|accesstoken|oauth|login|jwt)(?:$|[/._-])"
    r"|/eyJ[\w-]*\.[\w-]+\.[\w-]+|[a-z0-9_]{32,}",
    re.I,
)


def _public_link(raw: str) -> str | None:
    if not raw or not re.match(r"^https?://[^/]", raw, re.I):
        return None
    if any(c.isspace() or c in "\\@" or ord(c) < 32 for c in raw):
        return None
    try:
        url = HttpUrl(raw)
        # Проверяем исходный путь до нормализации HttpUrl (в частности, до свёртки ../).
        path = unquote(urlsplit(raw).path)
    except ValueError:
        return None
    host = (url.host or "").rstrip(".")
    if not re.fullmatch(r"(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*", host):
        return None
    if host.endswith((".localhost", ".internal", ".local", ".lan", ".home", ".onion")):
        return None
    if url.query is not None or url.fragment is not None or url.username or url.password:
        return None
    if ".." in path.split("/") or registration.is_aggregator(raw):
        return None
    if not re.fullmatch(r"[/\w.~-]*", path) or _PRIVATE_PATH.search(path):
        return None
    return raw


# Для Postgres с локалью C lower/ILIKE недостаточно: заглавные русские буквы
# нужно преобразовать явно, в том числе в названиях событий регистрации.
_UPPER = "АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ"


def _lower(column):
    return func.lower(func.translate(column, _UPPER, _UPPER.lower()))


def _visible(now: datetime, *extra):
    # Приоритет как в registration.effective_deadline, но без предположений
    # из досье и даты старта. Равенство допустимо (registration.is_closed).
    events = (
        select(BaseEvent.hackathon_id, func.min(BaseEvent.due_at).label("deadline"))
        .where(
            BaseEvent.due_at.is_not(None),
            func.strpos(_lower(BaseEvent.title), registration.REGISTRATION_STEM) > 0,
        )
        .group_by(BaseEvent.hackathon_id)
        .subquery()
    )
    deadline = func.coalesce(Hackathon.registration_closes_at, events.c.deadline)
    return (
        select(
            Hackathon.id,
            Hackathon.title,
            Hackathon.organizer,
            Hackathon.format,
            Hackathon.location,
            Hackathon.starts_on,
            Hackathon.ends_on,
            deadline.label("registration_deadline"),
            *extra,
        )
        .outerjoin(events, events.c.hackathon_id == Hackathon.id)
        .where(Hackathon.status == HackStatus.pool, or_(deadline.is_(None), deadline >= now))
    )


async def catalog(
    s: AsyncSession,
    now: datetime,
    *,
    q: str,
    format: HackFormat | None,
    sort: Sort,
    limit: int,
    offset: int,
) -> SdoPage:
    query = _visible(now)
    if word := q.strip().lower():
        query = query.where(
            or_(
                func.strpos(_lower(Hackathon.title), word) > 0,
                func.strpos(_lower(Hackathon.organizer), word) > 0,
            )
        )
    if format is not None:
        query = query.where(Hackathon.format == format)
    visible = query.cte()

    def order(columns):
        key = _lower(columns.title) if sort == "title" else columns.registration_deadline
        return key.asc().nulls_last(), columns.id

    # Счётчик и страница из одного снимка БД. LEFT JOIN сохраняет total и за концом списка.
    count = select(func.count().label("total")).select_from(visible).subquery()
    page = (
        select(visible)
        .order_by(*order(visible.c))
        .limit(limit)
        .offset(min(offset, 2**31 - 1))
        .subquery()
    )
    rows = (
        (await s.execute(select(count, page).outerjoin(page, true()).order_by(*order(page.c))))
        .mappings()
        .all()
    )
    return SdoPage(
        items=[SdoSummary.model_validate(r) for r in rows if r.id is not None],
        total=rows[0].total,
        limit=limit,
        offset=offset,
    )


async def detail(s: AsyncSession, now: datetime, hack_id: int) -> SdoDetail | None:
    query = _visible(
        now,
        Hackathon.description,
        Hackathon.prize,
        Hackathon.team_size,
        Hackathon.website,
        Hackathon.registration_url,
    )
    row = (await s.execute(query.where(Hackathon.id == hack_id))).mappings().one_or_none()
    if row is None:
        return None
    cases = await s.execute(
        select(Case.title, Case.description, Case.track, Case.prize)
        .where(Case.hackathon_id == hack_id)
        .order_by(Case.sort, Case.id)
    )
    stages = await s.execute(
        select(Stage.title, Stage.starts_on, Stage.ends_on)
        .where(Stage.hackathon_id == hack_id, Stage.is_post_results.is_(False))
        .order_by(Stage.sort, Stage.id)
    )
    data = dict(row)
    data["website"] = _public_link(row.website)
    form = _public_link(row.registration_url)
    data["registration_url"] = form if registration.has_registration(form) else None
    return SdoDetail(**data, cases=cases.mappings().all(), stages=stages.mappings().all())
