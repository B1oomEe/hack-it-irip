"""Импорт по ссылке (§9).

Модульные имена `fetch`, `render`, `clean`, `keep_real_links` импортируются сюда
напрямую (`from hackit.importer.fetch import fetch` …) — тесты подменяют их как
`hackit.importer.extract.<имя>`.
"""

import logging
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime
from zoneinfo import ZoneInfo

from hackit.ai.provider import LLM, AIError
from hackit.clock import canonical_date_str
from hackit.domain.types import AIDraft, HackathonDraft, ImportStep
from hackit.importer import quality
from hackit.importer.clean import clean  # noqa: F401
from hackit.importer.fetch import ImportFailed, fetch  # noqa: F401
from hackit.importer.links import keep_real_links  # noqa: F401
from hackit.importer.prompt import SYSTEM_PROMPT, user_prompt
from hackit.importer.render import render  # noqa: F401

log = logging.getLogger(__name__)
MSK = ZoneInfo("Europe/Moscow")


class ExtractError(Exception):
    """Импорт не удался (страница не открылась, ответ модели не по схеме). Текст — по-русски."""


class NotActionable(ExtractError):
    """Строгий разбор (ленты): анонс не годится для каталога — `reasons` (`importer.quality`)."""

    def __init__(self, reasons: list[str]):
        super().__init__("; ".join(reasons))
        self.reasons = reasons


@dataclass(frozen=True)
class Checked:
    """Черновик и замечания к нему (ручной импорт показывает их как предупреждения)."""

    draft: AIDraft
    warnings: list[str] = field(default_factory=list)


def _canon(value: str | None) -> str | None:
    return canonical_date_str(value) if value else value


_CANON = re.compile(r"^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$")


def _canon_day(value: str | None) -> str | None:
    """Поля *_on — дни: время, если модель его дописала, отбрасываем."""
    c = _canon(value)
    return c[:10] if c and _CANON.match(c) else c


def canonicalize_dates(draft: HackathonDraft) -> HackathonDraft:
    """Модель пишет даты с юникод-дефисами, секундами, пробелом вместо T — приводим к
    'YYYY-MM-DD' / 'YYYY-MM-DDTHH:MM', иначе черновик не примут ни сервер, ни редактор."""
    draft.starts_on = _canon_day(draft.starts_on) or draft.starts_on
    draft.ends_on = _canon_day(draft.ends_on) or draft.ends_on
    draft.registration_closes_at = _canon(draft.registration_closes_at)
    for st in draft.stages:
        st.starts_on = _canon_day(st.starts_on)
        st.ends_on = _canon_day(st.ends_on)
        for ev in st.events:
            ev.opens_at = _canon(ev.opens_at)
            ev.due_at = _canon(ev.due_at)
    return draft


OnStep = Callable[[ImportStep], Awaitable[None]]


async def _noop(_step: ImportStep) -> None:
    return None


async def extract_checked(
    url: str, llm: LLM, on_step: OnStep | None = None, *, strict: bool = False
) -> Checked:
    """fetch → проверка страницы (`quality.page_problems`) → clean → если `not has_dates`:
    render → clean → `llm.structured(SYSTEM_PROMPT, user_prompt(cleaned, today), AIDraft)` →
    `keep_real_links` (page_links = ссылки очищенной страницы) → `banner_url = og_image` →
    проверки черновика: даты есть в тексте (`quality.ungrounded_dates`), командный
    хакатон или соревнование (`quality.kind_problems`).

    `strict` (ленты): любая проблема → `NotActionable`; проблемы страницы — сразу, без
    рендера и ИИ. Иначе (ручной импорт) проблемы — `warnings`, плюс замечание о ссылке
    регистрации (`quality.registration_problems`).

    `on_step` (фоновый импорт) зовётся в начале шага: `fetch` — сразу, `render` — только
    перед рендером, `ai` — перед ИИ, `check` — перед `keep_real_links`. Без него (бот,
    ленты) поведение прежнее."""
    step = on_step or _noop
    await step(ImportStep.fetch)
    try:
        page = await fetch(url)
    except ImportFailed as e:
        raise ExtractError(str(e)) from e
    problems = quality.page_problems(page.final_url, page.html)
    if strict and problems:
        raise NotActionable(problems)
    cleaned = clean(page.html, page.final_url)
    if not cleaned.has_dates:
        await step(ImportStep.render)
        try:
            cleaned = clean(await render(page.final_url), page.final_url)
        except Exception:
            log.warning("render failed for %s", url, exc_info=True)  # остаёмся на статике
    await step(ImportStep.ai)
    try:
        draft = await llm.structured(
            system=SYSTEM_PROMPT,
            user=user_prompt(cleaned, datetime.now(MSK).date()),
            schema=AIDraft,
        )
    except AIError as e:
        raise ExtractError("Не удалось разобрать страницу: ИИ не ответил") from e
    if not isinstance(draft, AIDraft):
        raise ExtractError("Не удалось разобрать страницу: ответ ИИ не по схеме")
    await step(ImportStep.check)
    page_links = {u for u, _ in cleaned.links} | {page.final_url, url}
    draft = canonicalize_dates(await keep_real_links(draft, page_links))
    assert isinstance(draft, AIDraft)
    draft.banner_url = cleaned.og_image
    problems += quality.ungrounded_dates(draft, cleaned.text) + quality.kind_problems(draft)
    if strict:
        if problems:
            raise NotActionable(problems)
        return Checked(draft)
    return Checked(draft, problems + quality.registration_problems(draft))


async def extract(url: str, llm: LLM, on_step: OnStep | None = None) -> HackathonDraft:
    """Черновик без замечаний (бот, старый синхронный импорт) — см. `extract_checked`."""
    return (await extract_checked(url, llm, on_step)).draft
