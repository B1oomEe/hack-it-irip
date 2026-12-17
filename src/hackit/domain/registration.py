"""Регистрация хака: дедлайн и ссылка.

Эффективный дедлайн регистрации — одна цепочка для досье, каталога, архивации,
публикации и лент. Порядок, первое непустое: собственное поле хака → самое раннее событие
со словом «регистрац» и `due_at` → дата из готового досье → день старта 23:59 МСК → None.
Результат всегда в МСК (из БД asyncpg отдаёт UTC).

Ссылка на регистрацию (`has_registration`) — обязательное условие каталога: адрес
http(s) не на агрегаторе анонсов (`AGGREGATOR_HOSTS`, единственный список на весь код —
ленты, импорт, публикация, досье). Ссылка агрегатора (в т.ч. нераскрытый редирект
`hackrus.ru/…`) регистрацией не считается: хак с ней остаётся на ревью у суперадмина."""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.db.models import BaseEvent, Hackathon, ReviewBrief
from hackit.domain.types import BriefStatus, HackathonDraft, RegSource

REGISTRATION_STEM = "регистрац"
_END_OF_DAY = time(23, 59)

# Каталоги анонсов, редиректы и сокращалки: ссылка на них — не регистрация. Хосты в IDNA
# (кириллица → punycode), сравнение — с поддоменами (`www.` и прочие).
AGGREGATOR_HOSTS: frozenset[str] = frozenset(
    {
        "hacklist.ru",
        "xn--80aa3anexr8c.xn--p1acf",  # хакатоны.рус
        "xn--80auseji.xn--p1acf",  # хакрус.рус
        "hackrus.ru",  # редиректы хакатоны.рус (hackrus.ru/137401 → сайт организатора)
        "t.me",
        "telegram.me",
        "clck.ru",  # сокращалка Яндекса
    }
)


def _idna_host(url: str) -> str | None:
    """Хост ссылки в нижнем регистре и IDNA; не http(s), без хоста или кривой → None."""
    try:
        parts = urlsplit(url.strip())
        host = (parts.hostname or "").rstrip(".")
    except ValueError:
        return None
    if parts.scheme.lower() not in ("http", "https") or not host:
        return None
    try:
        return host.encode("idna").decode("ascii").lower()
    except UnicodeError:
        return host.lower()


def _aggregator_host(host: str) -> bool:
    return any(host == h or host.endswith(f".{h}") for h in AGGREGATOR_HOSTS)


def is_aggregator(url: str) -> bool:
    """Ссылка ведёт на агрегатор анонсов/редирект/сокращалку (`AGGREGATOR_HOSTS`)."""
    host = _idna_host(url)
    return host is not None and _aggregator_host(host)


def has_registration(url: str | None) -> bool:
    """Настоящая ссылка на регистрацию: http(s) с хостом и не на агрегаторе."""
    host = _idna_host(url or "")
    return host is not None and not _aggregator_host(host)


@dataclass(frozen=True)
class Deadline:
    at: datetime
    source: RegSource


def summary_fields(dl: Deadline | None) -> dict[str, object]:
    """Поля `HackSummary.registration_deadline`/`registration_source` по дедлайну."""
    return {
        "registration_deadline": dl.at if dl is not None else None,
        "registration_source": dl.source if dl is not None else None,
    }


def is_registration_title(title: str) -> bool:
    """Событие регистрации — по слову «регистрац» в названии (одно правило на весь домен)."""
    return REGISTRATION_STEM in title.lower()


def registration_event(events: Iterable[BaseEvent]) -> BaseEvent | None:
    """Самое раннее событие регистрации с `due_at` (событие — источник `event`)."""
    regs = [e for e in events if e.due_at is not None and is_registration_title(e.title)]
    return min(regs, key=lambda e: e.due_at) if regs else None


def _end_of_day(d: date) -> datetime:
    return datetime.combine(d, _END_OF_DAY, tzinfo=clock.MSK)


def _parse(value: str | None) -> datetime | None:
    """Строка даты черновика/досье → момент МСК; пустое или неразборчивое → None."""
    if not value or not value.strip():
        return None
    try:
        return clock.to_msk(clock.parse_local(value))
    except ValueError:
        return None


def effective_deadline(
    h: Hackathon, events: Sequence[BaseEvent], brief_reg: str | None
) -> Deadline | None:
    """Дедлайн хака по его событиям (`events` — любые, фильтр внутри) и дате из готового
    досье (`brief_reg`, `BriefAI.registration_closes_at`). Не бросает."""
    if h.registration_closes_at is not None:
        return Deadline(clock.to_msk(h.registration_closes_at), "hack")
    ev = registration_event(events)
    if ev is not None and ev.due_at is not None:
        return Deadline(clock.to_msk(ev.due_at), "event")
    at = _parse(brief_reg)
    if at is not None:
        return Deadline(at, "brief")
    if h.starts_on is not None:
        return Deadline(_end_of_day(h.starts_on), "start")
    return None


def draft_deadline(d: HackathonDraft) -> datetime | None:
    """То же по черновику: поле → событие «регистрац» с `due_at` → `starts_on`.
    Неразборчивые даты пропускаются; результат в МСК; не бросает."""
    at = _parse(d.registration_closes_at)
    if at is not None:
        return at
    regs = [
        parsed
        for st in d.stages
        for e in st.events
        if is_registration_title(e.title) and (parsed := _parse(e.due_at)) is not None
    ]
    if regs:
        return min(regs)
    return _parse(d.starts_on)


def is_closed(at: datetime | None, now: datetime) -> bool:
    return at is not None and at < now


async def deadlines(s: AsyncSession, hacks: Sequence[Hackathon]) -> dict[int, Deadline | None]:
    """Дедлайны пачкой: один запрос событий с `due_at` по всем хакам без своего поля, один —
    дат готовых досье у тех, кому не хватило событий. Слово «регистрац» ищется в Python
    (`lower()` в PG по кириллице зависит от локали БД)."""
    result: dict[int, Deadline | None] = {}
    need_events = [h for h in hacks if h.registration_closes_at is None]
    for h in hacks:
        if h.registration_closes_at is not None:
            result[h.id] = effective_deadline(h, (), None)
    if not need_events:
        return result

    events: dict[int, list[BaseEvent]] = {h.id: [] for h in need_events}
    rows = await s.scalars(
        select(BaseEvent).where(BaseEvent.hackathon_id.in_(events), BaseEvent.due_at.is_not(None))
    )
    for ev in rows:
        events[ev.hackathon_id].append(ev)

    need_brief = [h.id for h in need_events if registration_event(events[h.id]) is None]
    brief_regs: dict[int, str | None] = {}
    if need_brief:
        brief_rows = await s.execute(
            select(ReviewBrief.hackathon_id, ReviewBrief.data).where(
                ReviewBrief.hackathon_id.in_(need_brief),
                ReviewBrief.status == BriefStatus.ready,
            )
        )
        for hack_id, data in brief_rows.all():
            reg = (data or {}).get("registration_closes_at")
            brief_regs[hack_id] = reg if isinstance(reg, str) else None

    for h in need_events:
        result[h.id] = effective_deadline(h, events[h.id], brief_regs.get(h.id))
    return result
