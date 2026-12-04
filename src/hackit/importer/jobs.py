"""Разбор ссылки фоновой задачей web-процесса (`POST /api/import-jobs` → `BackgroundTasks`).

Каждая запись в задачу — своя короткая сессия с коммитом (фронт видит шаги по мере хода).
Сеть (страница, Playwright, ИИ) идёт без открытой сессии — как `feeds.runner` и
`briefs._generate`: разбор в десятки секунд не держит соединение пула.

`extract` и `dedup.judge_duplicates` вызываются через модули — тесты подменяют их там.
"""

import logging
from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from hackit.ai.provider import LLM
from hackit.domain import imports, pool, registration
from hackit.domain.types import DuplicateOut, HackathonDraft, ImportStep
from hackit.importer import dedup, extract
from hackit.importer.dedup import DupCandidate

log = logging.getLogger(__name__)

SessionMaker = Callable[[], AbstractAsyncContextManager[AsyncSession]]
FAILED_TEXT = "Не удалось разобрать ссылку"


async def _tx[T](sessionmaker: SessionMaker, fn: Callable[[AsyncSession], Awaitable[T]]) -> T:
    async with sessionmaker() as s:
        try:
            result = await fn(s)
            await s.commit()
            return result
        except BaseException:
            await s.rollback()
            raise


async def _candidates(
    s: AsyncSession, draft: HackathonDraft, url: str
) -> tuple[list[DupCandidate], list[DupCandidate], list[DuplicateOut]]:
    """(точные в `review`/`pool`, кандидаты для ИИ, архивные с тем же URL)."""
    exact, cands = await dedup.duplicate_candidates(s, draft, url)
    h = await pool.archived_by_url(s, url)
    archived = [DuplicateOut(id=h.id, title=h.title)] if h is not None else []
    return exact, cands, archived


async def _duplicates(
    sessionmaker: SessionMaker, draft: HackathonDraft, url: str, llm: LLM
) -> list[DuplicateOut]:
    """Похожие хаки: архивный с тем же URL (спека: «уже в архиве» со ссылкой), затем
    точное совпадение URL в `review`/`pool` или вердикт ИИ по кандидатам. Сбой ИИ —
    без его вердикта: готовый черновик важнее."""
    exact, cands, archived = await _tx(sessionmaker, lambda s: _candidates(s, draft, url))
    if exact:
        ids = [c.id for c in exact]
    else:
        try:
            ids = await dedup.judge_duplicates(draft, url, cands, llm)  # без сессии
        except Exception:
            log.warning("импорт %s: дубли не сверены", url, exc_info=True)
            ids = []
    titles = {c.id: c.title for c in [*exact, *cands]}
    # кандидаты — только из `review`/`pool`, с архивными не пересекаются
    return [*archived, *(DuplicateOut(id=i, title=titles[i]) for i in ids)]


async def _run(
    sessionmaker: SessionMaker, job_id: int, url: str, llm: LLM, now: datetime
) -> dict[str, Any]:
    async def on_step(step: ImportStep) -> None:
        await _tx(sessionmaker, lambda s: imports.set_step(s, job_id, step))

    checked = await extract.extract_checked(url, llm, on_step=on_step)  # сеть — вне сессии
    draft = HackathonDraft.model_validate(checked.draft.model_dump())  # без полей ИИ-схемы
    await on_step(ImportStep.dups)
    dups = await _duplicates(sessionmaker, draft, url, llm)
    return {
        "draft": draft.model_dump(mode="json"),
        "duplicates": [d.model_dump() for d in dups],
        "registration_closed": registration.is_closed(registration.draft_deadline(draft), now),
        "warnings": checked.warnings,
    }


async def run_job(
    sessionmaker: SessionMaker, job_id: int, url: str, llm: LLM, now: datetime
) -> None:
    """Разбор `url` с шагами в задаче `job_id`: `extract` (fetch/render/ai/check) → `dups`.
    Итог — `{"draft", "duplicates": [{id, title}], "registration_closed", "warnings"}`
    (`imports.finish`; `warnings` — замечания `extract_checked`: событие завершилось, даты
    не со страницы, не командный хакатон, нет ссылки регистрации у организатора).
    `ExtractError` → `fail(текст ошибки)`, прочее → `fail("Не удалось разобрать ссылку")`
    и трассировка в лог. Не бросает: это фоновая задача после ответа."""
    try:
        try:
            result = await _run(sessionmaker, job_id, url, llm, now)
        except extract.ExtractError as e:
            log.info("импорт %s не удался: %s", url, e)
            error = str(e) or FAILED_TEXT
            await _tx(sessionmaker, lambda s: imports.fail(s, job_id, error))
            return
        except Exception:
            log.exception("импорт %s упал", url)
            await _tx(sessionmaker, lambda s: imports.fail(s, job_id, FAILED_TEXT))
            return
        await _tx(sessionmaker, lambda s: imports.finish(s, job_id, result))
    except Exception:
        log.exception("задача импорта %s не записалась", job_id)
