"""Факты досье, посчитанные кодом (надёжная часть досье): регистрация, даты,
таймлайн ключевых дат и детерминированные флажки. Чистая функция; время — по Москве."""

from datetime import datetime

from hackit import clock
from hackit.db.models import BaseEvent, Hackathon, Stage
from hackit.domain.registration import (
    has_registration,
    is_aggregator,
    is_registration_title,
    registration_event,
)
from hackit.domain.types import ReviewFacts, TimelinePoint

TIMELINE_MAX = 8
SHORT_DESCRIPTION = 40
_KEY_KINDS = ("registration", "start", "end")

FLAG_NO_REGISTRATION = "Нет даты окончания регистрации"
FLAG_REGISTRATION_CLOSED = "Регистрация уже закрыта"
FLAG_STARTED = "Хакатон уже начался"
FLAG_PAST = "Хакатон уже прошёл"
FLAG_NO_DATES = "Нет дат проведения"
FLAG_NO_REGISTRATION_URL = "Нет ссылки на регистрацию"
FLAG_AGGREGATOR_REGISTRATION = "Регистрация ведёт на агрегатор, а не к организатору"
FLAG_EMPTY_DESCRIPTION = "Пустое описание"


def _iso_dt(dt: datetime) -> str:
    return clock.to_msk(dt).strftime("%Y-%m-%dT%H:%M")


def _registration(
    hack: Hackathon, events: list[BaseEvent], ai_reg: str | None
) -> tuple[str | None, str | None, BaseEvent | None]:
    """(ISO-строка, источник, ивент-источник). Цепочка `domain.registration` без фолбэка
    «день старта»: в досье только факты со страницы."""
    if hack.registration_closes_at is not None:
        return _iso_dt(hack.registration_closes_at), "hack", None
    ev = registration_event(events)
    if ev is not None and ev.due_at is not None:
        return _iso_dt(ev.due_at), "event", ev
    if ai_reg and ai_reg.strip():
        try:
            clock.parse_local(ai_reg)
        except ValueError:
            return None, None, None
        return clock.canonical_date_str(ai_reg), "ai", None
    return None, None, None


def _moment(p: TimelinePoint) -> datetime:
    """Момент точки для сортировки: дата без времени — начало дня у старта/этапа,
    конец дня у остальных."""
    if "T" in p.at:
        return clock.parse_local(p.at)
    dt = clock.parse_local(p.at)  # 23:59 МСК
    return dt.replace(hour=0, minute=0) if p.kind in ("start", "stage") else dt


def _timeline(
    hack: Hackathon,
    stages: list[Stage],
    events: list[BaseEvent],
    reg: str | None,
    reg_event: BaseEvent | None,
    now: datetime,
) -> list[TimelinePoint]:
    points: list[TimelinePoint] = []
    if reg:
        points.append(TimelinePoint(label="Конец регистрации", at=reg, kind="registration"))
    if hack.starts_on:
        points.append(TimelinePoint(label="Старт", at=hack.starts_on.isoformat(), kind="start"))
    if hack.ends_on:
        points.append(TimelinePoint(label="Финиш", at=hack.ends_on.isoformat(), kind="end"))
    for e in events:
        if e.due_at is None or e is reg_event:
            continue
        at = _iso_dt(e.due_at)
        if reg and is_registration_title(e.title) and at[:10] == reg[:10]:
            continue  # та же регистрация, что «Конец регистрации» (из ивента, хака или ИИ)
        points.append(TimelinePoint(label=e.title, at=at, kind="deadline"))
    ordered = sorted(stages, key=lambda st: (st.sort, st.id or 0))
    for st in ordered[1:]:
        if st.starts_on:
            points.append(TimelinePoint(label=st.title, at=st.starts_on.isoformat(), kind="stage"))

    seen: set[tuple[str, str]] = set()
    unique: list[TimelinePoint] = []
    for p in points:
        key = (p.at[:10], p.label)
        if key not in seen:
            seen.add(key)
            unique.append(p)

    key_points = [p for p in unique if p.kind in _KEY_KINDS]
    rest = [p for p in unique if p.kind not in _KEY_KINDS]
    rest.sort(key=lambda p: (_moment(p) < now, abs(_moment(p) - now)))  # ближайшие впереди
    chosen = key_points + rest[: max(0, TIMELINE_MAX - len(key_points))]
    return sorted(chosen, key=_moment)


def review_facts(
    hack: Hackathon,
    stages: list[Stage],
    events: list[BaseEvent],
    ai_reg: str | None,
    now: datetime,
) -> ReviewFacts:
    """Регистрация: собственное поле хака (`hack`), иначе ивент со словом «регистрац»
    в названии и самым ранним `due_at` (`event`), иначе разборчивая дата от ИИ (`ai`),
    иначе None. Таймлайн: регистрация,
    старт, ивенты с дедлайном, начала этапов кроме первого, финиш; без повторов
    (дата, подпись) и без ивента регистрации в день «Конца регистрации»; не больше 8
    (регистрация, старт и финиш — всегда, затем ближайшие к `now`); по времени.
    Флажки — тексты `FLAG_*` в порядке объявления."""
    today = clock.to_msk(now).date()
    reg, source, reg_event = _registration(hack, events, ai_reg)
    starts, ends = hack.starts_on, hack.ends_on
    duration = (ends - starts).days + 1 if starts and ends and ends >= starts else None

    flags: list[str] = []
    if reg is None:
        flags.append(FLAG_NO_REGISTRATION)
    elif clock.parse_local(reg) < now:
        flags.append(FLAG_REGISTRATION_CLOSED)
    if starts and ends and starts < today <= ends:
        flags.append(FLAG_STARTED)
    if ends and ends < today:
        flags.append(FLAG_PAST)
    if starts is None and ends is None:
        flags.append(FLAG_NO_DATES)
    if is_aggregator(hack.registration_url or ""):
        flags.append(FLAG_AGGREGATOR_REGISTRATION)
    elif not has_registration(hack.registration_url):  # пусто или не http(s)-адрес
        flags.append(FLAG_NO_REGISTRATION_URL)
    if len((hack.description or "").strip()) < SHORT_DESCRIPTION:
        flags.append(FLAG_EMPTY_DESCRIPTION)

    return ReviewFacts(
        registration_closes_at=reg,
        registration_source=source,
        starts_on=starts,
        ends_on=ends,
        duration_days=duration,
        timeline=_timeline(hack, stages, events, reg, reg_event, now),
        flags=flags,
    )
