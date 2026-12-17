"""Процесс `worker`: планировщик напоминаний + отправка outbox раз в минуту, ленты —
раз в `feeds_interval_hours`.

Тик (`tick`): `plan_actions` → `plan_milestones` → `plan_summaries` → `archive_expired`
(хаки с прошедшей регистрацией — в архив) → `imports_cleanup` (задачи разбора ссылок старше
суток) → `drain` → `briefs` → `drain` для новых сообщений. Планировщики — функции
`(s, now)`, без лямбд.
Каждая часть — в своей сессии и транзакции (`briefs` — досье хаков на ревью — сама
открывает короткие сессии: ИИ идёт без открытой транзакции); планирование
коммитится до отправки (M-5), так что упавший `drain` не откатывает поставленное.
Исключение части логируется, тик идёт дальше. Ленты — отдельной задачей: долгий
проход (Playwright, ИИ) не задерживает напоминания. SIGTERM/SIGINT → drain бросает
очередь после текущего сообщения, тик доходит до конца, проход лент отменяется
(коммит у лент — по записи, теряется только текущая; она повторится в следующий
раз), выход.
"""

import asyncio
import logging
import signal
from collections.abc import Awaitable, Callable
from contextlib import suppress
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.ai.factory import make_llm
from hackit.ai.provider import LLM
from hackit.bot.app import SessionMaker, bot_for
from hackit.config import get_settings
from hackit.db.base import make_engine, make_sessionmaker
from hackit.db.models import User
from hackit.domain import imports, pool
from hackit.domain.briefs import generate_pending
from hackit.feeds.base import Feed
from hackit.feeds.changellenge import ChangellengeFeed
from hackit.feeds.hackathons_rus import HackathonsRusFeed
from hackit.feeds.hacklist import HacklistFeed
from hackit.feeds.runner import recheck_sources, run_feeds
from hackit.importer import fetch
from hackit.notify.sender import Sender, TelegramSender, drain
from hackit.reminders.planner import plan_actions, plan_milestones, plan_summaries

log = logging.getLogger(__name__)

TICK_SECONDS = 60.0


async def _part(
    name: str, sessionmaker: SessionMaker, fn: Callable[[AsyncSession], Awaitable[Any]]
) -> bool:
    """Часть тика в своей транзакции. True после commit, иначе лог и rollback."""
    try:
        async with sessionmaker() as s:
            try:
                result = await fn(s)
                await s.commit()
            except Exception:
                await s.rollback()
                raise
        if result:
            log.info("%s: %s", name, result)
        return True
    except Exception:
        log.exception("%s упал", name)
        return False


async def _part_free(name: str, fn: Callable[[], Awaitable[Any]]) -> None:
    """Часть тика вне общей транзакции (сама открывает сессии): исключение — в лог."""
    try:
        result = await fn()
        if result:
            log.info("%s: %s", name, result)
    except Exception:
        log.exception("%s упал", name)


async def tick(
    sessionmaker: SessionMaker,
    sender: Sender,
    now: datetime,
    *,
    should_stop: Callable[[], bool] | None = None,
    llm: LLM | None = None,
    superadmin_tg_id: int | None = None,
) -> None:
    """Без `llm` или `superadmin_tg_id` досье не собираются (тесты)."""
    planners = (
        ("plan_actions", plan_actions),
        ("plan_milestones", plan_milestones),
        ("plan_summaries", plan_summaries),
        ("archive_expired", pool.archive_expired),  # (s, now), без лямбды
        ("imports_cleanup", imports.cleanup),  # (s, now)
    )
    for name, planner in planners:
        await _part(name, sessionmaker, lambda s, p=planner: p(s, now))

    # Уже готовые напоминания не должны ждать ИИ. Сохраняем доставку новых
    # анонсов в том же тике, но не возобновляем прерванную пачку Telegram.
    paused = asyncio.Event()

    async def send_due(s: AsyncSession) -> int:
        return await drain(s, sender, now, should_stop=should_stop, on_retry_after=paused.set)

    drained = await _part("drain", sessionmaker, send_due)
    if llm is not None and superadmin_tg_id is not None:
        if should_stop is not None and should_stop():
            return
        await _part_free(
            "briefs",
            lambda: generate_pending(sessionmaker, llm, now, superadmin_tg_id=superadmin_tg_id),
        )
        if drained and not paused.is_set():
            await _part("drain", sessionmaker, send_due)


async def feeds_once(
    sessionmaker: SessionMaker, feeds: list[Feed], llm: LLM, now: datetime, superadmin_tg_id: int
) -> int:
    """Один проход лент от имени суперадмина, затем перепроверка страниц hacklist у хаков
    каталога (`recheck_sources`). Суперадмин ещё не запускал бота -> 0.
    Транзакции — по записи внутри `run_feeds`."""
    async with sessionmaker() as s:
        uid = await s.scalar(select(User.id).where(User.tg_id == superadmin_tg_id))
    if uid is None:
        log.warning("ленты пропущены: суперадмин ещё не запускал бота")
        return 0
    n = await run_feeds(sessionmaker, feeds, llm, now, uid)
    log.info("ленты: новых хаков %s", n)
    try:
        gone = await recheck_sources(sessionmaker, uid)
        if gone:
            log.info("перепроверка источников: в архив %s", gone)
    except Exception:
        log.exception("перепроверка источников упала")
    return n


async def _sleep(stop: asyncio.Event, seconds: float) -> None:
    with suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=seconds)


async def run(
    sessionmaker: SessionMaker,
    sender: Sender,
    *,
    llm: LLM,
    feeds: list[Feed],
    superadmin_tg_id: int,
    stop: asyncio.Event,
    tick_seconds: float = TICK_SECONDS,
    feeds_seconds: float,
    now: Callable[[], datetime] = clock.now,
) -> None:
    """Тики каждые `tick_seconds` и ленты каждые `feeds_seconds` (первый проход — сразу),
    пока не выставлен `stop`."""

    async def feeds_loop() -> None:
        while not stop.is_set():
            try:
                await feeds_once(sessionmaker, feeds, llm, now(), superadmin_tg_id)
            except Exception:
                log.exception("проход лент упал")
            await _sleep(stop, feeds_seconds)

    feeds_task = asyncio.create_task(feeds_loop())
    try:
        while not stop.is_set():
            try:
                await tick(
                    sessionmaker,
                    sender,
                    now(),
                    should_stop=stop.is_set,
                    llm=llm,
                    superadmin_tg_id=superadmin_tg_id,
                )
            except Exception:
                log.exception("тик упал")
            await _sleep(stop, tick_seconds)
    finally:
        feeds_task.cancel()
        with suppress(asyncio.CancelledError):
            await feeds_task


def stop_on_signals(loop: asyncio.AbstractEventLoop, stop: asyncio.Event) -> None:
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)


async def amain() -> None:
    settings = get_settings()
    fetch.configure_proxy(settings.effective_link_proxy)
    engine = make_engine(settings.database_url)
    bot = bot_for(settings)
    stop = asyncio.Event()
    stop_on_signals(asyncio.get_running_loop(), stop)
    log.info("worker запущен")
    try:
        await run(
            make_sessionmaker(engine),
            TelegramSender(bot),
            llm=make_llm(settings),
            feeds=[HacklistFeed(), HackathonsRusFeed(), ChangellengeFeed()],
            superadmin_tg_id=settings.superadmin_tg_id,
            stop=stop,
            feeds_seconds=settings.feeds_interval_hours * 3600,
        )
    finally:
        await bot.session.close()
        await engine.dispose()
        log.info("worker остановлен")


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    asyncio.run(amain())


if __name__ == "__main__":
    main()
