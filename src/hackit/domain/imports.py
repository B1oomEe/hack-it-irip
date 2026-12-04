"""Задачи разбора ссылки (`import_job`): создание, шаги, итог, доступ, очистка.

Разбор идёт в web-процессе фоном (`importer.jobs.run_job`), фронт опрашивает задачу.
Шаг пишется в момент начала; прошлый уходит в `steps_done`. Если web перезапустился
посреди разбора, задача навсегда `running` — фронт сдаётся по своему таймауту, а
`start` через `ACTIVE_FOR` перестаёт её переиспользовать.

Одна свежая `running`-задача на пользователя: `active` берёт транзакционную advisory-
блокировку по пользователю, так что два параллельных «Загрузить» не создадут две задачи
(и два Playwright) — второй запрос ждёт коммита первого и видит его задачу.
"""

from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.db.models import ImportJob
from hackit.domain.errors import Conflict, NotFound
from hackit.domain.pool import normalize_url
from hackit.domain.types import Actor, ImportStatus, ImportStep

ACTIVE_FOR = timedelta(seconds=90)  # столько ждёт фронт; дольше — задача считается зависшей
KEEP_FOR = timedelta(days=1)
_LOCK_NS = 0x1A0B  # первый ключ pg_advisory_xact_lock(ns, user_id) — задачи импорта
BUSY_TEXT = "Прошлая ссылка ещё разбирается — подождите минуту"


async def active(s: AsyncSession, actor: Actor) -> ImportJob | None:
    """Свежая (моложе `ACTIVE_FOR` по часам БД) `running`-задача пользователя, если есть.
    Держит до конца транзакции блокировку «старт импорта» этого пользователя."""
    await s.execute(select(func.pg_advisory_xact_lock(_LOCK_NS, actor.user_id)))
    return await s.scalar(
        select(ImportJob)
        .where(
            ImportJob.user_id == actor.user_id,
            ImportJob.status == ImportStatus.running,
            ImportJob.created_at > func.now() - ACTIVE_FOR,
        )
        .order_by(ImportJob.id.desc())
        .limit(1)
    )


def _same_url(a: str, b: str) -> bool:
    try:
        return normalize_url(a) == normalize_url(b)
    except ValueError:  # urlsplit на кривой ссылке («http://[») — сравнить как есть
        return a.strip() == b.strip()


async def start(s: AsyncSession, actor: Actor, url: str) -> ImportJob:
    """Новая `running`-задача. Уже есть свежая `running` у пользователя — вернуть её (новую
    не создавать: каждая задача может поднимать Playwright в web-процессе с лимитом 1 ГБ),
    если ссылка та же (`normalize_url`); другая ссылка → Conflict (иначе фронт получил бы
    черновик чужой ссылки). Запускать разбор вызывающему — только для новой (см. `active`)."""
    job = await active(s, actor)
    if job is not None:
        if not _same_url(job.url, url):
            raise Conflict(BUSY_TEXT)
        return job
    job = ImportJob(user_id=actor.user_id, url=url, status=ImportStatus.running, steps_done=[])
    s.add(job)
    await s.flush()
    return job


async def _locked(s: AsyncSession, job_id: int) -> ImportJob | None:
    return await s.scalar(
        select(ImportJob)
        .where(ImportJob.id == job_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def _close_step(job: ImportJob) -> None:
    if job.step is not None:
        job.steps_done = [*job.steps_done, str(job.step)]


async def set_step(s: AsyncSession, job_id: int, step: ImportStep) -> None:
    """Начался `step`: прошлый шаг — в `steps_done`. Задачи нет или она уже не `running` —
    ничего."""
    job = await _locked(s, job_id)
    if job is None or job.status != ImportStatus.running:
        return
    _close_step(job)
    job.step = step
    await s.flush()


async def finish(s: AsyncSession, job_id: int, result: dict[str, Any]) -> None:
    """Готово: последний шаг — в `steps_done`, `step = None`, `status = done`."""
    job = await _locked(s, job_id)
    if job is None or job.status != ImportStatus.running:
        return
    _close_step(job)
    job.step = None
    job.status = ImportStatus.done
    job.result = result
    await s.flush()


async def fail(s: AsyncSession, job_id: int, error: str) -> None:
    """Сбой: `status = failed`, `step` остаётся тем, на котором упало."""
    job = await _locked(s, job_id)
    if job is None or job.status != ImportStatus.running:
        return
    job.status = ImportStatus.failed
    job.error = error
    await s.flush()


async def get(s: AsyncSession, actor: Actor, job_id: int) -> ImportJob:
    """Своя задача; чужая (и суперадмину) или несуществующая — `NotFound`."""
    job = await s.get(ImportJob, job_id, populate_existing=True)
    if job is None or job.user_id != actor.user_id:
        raise NotFound("Задача импорта не найдена")
    return job


async def cleanup(s: AsyncSession, now: datetime) -> int:
    """Шаг воркера: удалить задачи старше `KEEP_FOR`. Возвращает число удалённых."""
    res = await s.execute(delete(ImportJob).where(ImportJob.created_at < now - KEEP_FOR))
    return res.rowcount or 0
