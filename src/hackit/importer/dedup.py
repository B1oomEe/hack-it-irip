"""Проверка дублей (§9)."""

from dataclasses import dataclass
from datetime import date, timedelta

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.ai.provider import LLM
from hackit.db.models import Hackathon
from hackit.domain.pool import normalize_url
from hackit.domain.types import HackathonDraft, HackStatus

DATE_WINDOW_DAYS = 14


class DupVerdict(BaseModel):
    same_ids: list[int] = []


@dataclass(frozen=True)
class DupCandidate:
    """Снимок хака-кандидата в дубли (без ORM: переживает закрытие сессии)."""

    id: int
    title: str
    organizer: str
    starts_on: date | None
    ends_on: date | None
    source_url: str


def _snap(h: Hackathon) -> DupCandidate:
    return DupCandidate(h.id, h.title, h.organizer, h.starts_on, h.ends_on, h.source_url)


async def duplicate_candidates(
    s: AsyncSession, draft: HackathonDraft, source_url: str, *, exclude_id: int | None = None
) -> tuple[list[DupCandidate], list[DupCandidate]]:
    """(точные, кандидаты) среди хаков `review`/`pool` (кроме `exclude_id`). Точное
    совпадение `normalize_url(source_url)` → ([хак], []). Иначе кандидаты — хаки, чьи даты
    пересекаются с датами черновика с запасом ±14 дней (даты черновика не разбираются → [])."""
    norm = normalize_url(source_url)
    stmt = select(Hackathon).where(Hackathon.status.in_([HackStatus.review, HackStatus.pool]))
    if exclude_id is not None:
        stmt = stmt.where(Hackathon.id != exclude_id)
    rows = (await s.scalars(stmt)).all()
    for h in rows:
        if normalize_url(h.source_url) == norm:
            return [_snap(h)], []

    try:
        start = date.fromisoformat(draft.starts_on[:10])
        end = date.fromisoformat(draft.ends_on[:10])
    except ValueError:
        return [], []
    win = timedelta(days=DATE_WINDOW_DAYS)
    cands = [
        _snap(h)
        for h in rows
        if h.starts_on is not None
        and h.ends_on is not None
        and h.starts_on <= end + win
        and h.ends_on >= start - win
    ]
    return [], cands


async def judge_duplicates(
    draft: HackathonDraft, source_url: str, cands: list[DupCandidate], llm: LLM
) -> list[int]:
    """Нет кандидатов → [] без вызова модели; иначе `llm.structured(..., DupVerdict)` и
    `same_ids` (только из кандидатов). Сессия не нужна — вызывать вне транзакции."""
    if not cands:
        return []
    listing = "\n".join(
        f"- id={h.id}: {h.title} ({h.organizer or 'организатор не указан'}), "
        f"{h.starts_on} — {h.ends_on}, {h.source_url}"
        for h in cands
    )
    user = (
        f"Новый хакатон: {draft.title} ({draft.organizer or 'организатор не указан'}), "
        f"{draft.starts_on} — {draft.ends_on}, {source_url}\n\n"
        f"Уже в базе:\n{listing}\n\n"
        "Какие из них — тот же самый хакатон? Верни same_ids (только id из списка)."
    )
    verdict = await llm.structured(
        system="Ты сверяешь анонсы хакатонов и находишь дубли: один и тот же хакатон под "
        "разными ссылками. Разные хакатоны одного организатора дублями не считай.",
        user=user,
        schema=DupVerdict,
    )
    assert isinstance(verdict, DupVerdict)
    ok = {h.id for h in cands}
    return [i for i in verdict.same_ids if i in ok]


async def find_duplicates(
    s: AsyncSession, draft: HackathonDraft, source_url: str, llm: LLM
) -> list[int]:
    """id хаков из `review`/`pool`, совпадающих с черновиком. Точное совпадение
    `normalize_url(source_url)` → `[id]` без вызова модели. Иначе кандидаты — хаки
    `review`/`pool`, чьи даты пересекаются с датами черновика с запасом ±14 дней;
    нет кандидатов → `[]` без вызова модели; иначе `llm.structured(..., DupVerdict)` и
    `same_ids` (только из кандидатов)."""
    exact, cands = await duplicate_candidates(s, draft, source_url)
    if exact:
        return [h.id for h in exact]
    return await judge_duplicates(draft, source_url, cands, llm)
