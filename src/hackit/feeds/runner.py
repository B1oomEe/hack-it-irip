"""Раз в 6 часов: новые записи лент → черновики → каталог и рассылка (§13)."""

import logging
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from datetime import date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.ai.provider import LLM, AIError
from hackit.clock import to_msk
from hackit.db.models import FeedFailure, Hackathon, User
from hackit.db.models import FeedItem as FeedRow
from hackit.domain import pool
from hackit.domain.errors import Conflict
from hackit.domain.pool import normalize_url, submit
from hackit.domain.registration import draft_deadline, is_closed
from hackit.domain.types import Actor, HackathonDraft, HackStatus
from hackit.feeds.base import Feed, FeedItem
from hackit.importer import quality
from hackit.importer.extract import (
    NotActionable,
    extract_checked,  # noqa: F401  (тесты патчат runner.)
)
from hackit.importer.fetch import fetch  # noqa: F401  (тесты патчат runner.fetch)

log = logging.getLogger(__name__)

SessionMaker = Callable[[], AbstractAsyncContextManager[AsyncSession]]

MAX_NEW_PER_RUN = 10  # новых записей (с вызовом extract) за проход; остальные — в следующий
MAX_EXTRACT_FAILURES = 3  # столько неудач extract — и запись запоминается без хака
FAR_AHEAD = timedelta(days=183)  # дата ленты дальше — условная (закреплённый пост), не дедлайн
RECHECK_PREFIX = "https://hacklist.ru/itevents/"  # чьи страницы перепроверяются (`recheck_sources`)
RECHECK_MASS_DEAD = 3  # столько «потерявших» кнопку и дату за проход — уже подозрительно


async def run_feeds(
    sessionmaker: SessionMaker, feeds: list[Feed], llm: LLM, now: datetime, superadmin_user_id: int
) -> int:
    """Для каждой ленты `feed.fetch()`; запись, чей URL (normalize_url) уже есть в
    таблице `FeedItem`, пропускается; новая → `extract(url, llm)` → `pool.submit` от
    имени суперадмина (`Actor(superadmin_user_id, True)`, `superadmin_tg_id` берётся из
    `User.tg_id`) → строка `FeedItem(source,url,title,hackathon_id)`. Ошибка ленты или
    записи логируется и не прерывает остальные; запись с ошибкой в `FeedItem` не
    попадает (повтор в следующий проход). Исключение (R29): Conflict от `submit` (хак уже в
    пуле/ревью) — `FeedItem` всё равно пишется, `hackathon_id` = найденный хак по
    `source_url` или None, в счёт не идёт. Возвращает число поданных.

    Транзакции: каждая запись — свои короткие сессии с коммитом. Сеть (`fetch` ленты,
    `extract`: страница, Playwright, ИИ) идёт без открытой сессии/транзакции — проход в
    минуты не держит соединение и блокировку уникального `source_url`, а остановка или
    сбой посреди прохода теряет только текущую запись.

    Записи с `until` раньше сегодняшнего дня (МСК) пропускаются. Разбор строгий
    (`extract_checked(strict=True)`): анонс, который не годится для каталога (событие
    завершилось, нет «Участвовать» или даты на странице hacklist, даты не со страницы, не
    командный хакатон/соревнование — `importer.quality`), не подаётся — `FeedItem` пишется с
    `hackathon_id = None`, как и у черновика, у которого эффективный дедлайн регистрации
    (`registration.draft_deadline`) уже прошёл. Черновику без своего дедлайна достаётся
    `FeedItem.registration_closes` ленты (не дальше `FAR_AHEAD`). За проход разбирается
    не больше `MAX_NEW_PER_RUN` новых записей (остальные — в следующий раз). Неудачи
    `extract` считаются в `FeedFailure`; после `MAX_EXTRACT_FAILURES` запись пишется в
    `FeedItem` с `hackathon_id = None` и больше не повторяется."""
    async with sessionmaker() as s:
        superadmin_tg_id = await s.scalar(select(User.tg_id).where(User.id == superadmin_user_id))
    if superadmin_tg_id is None:
        raise ValueError("суперадмин не найден")
    actor = Actor(superadmin_user_id, True)
    today = to_msk(now).date()
    submitted = attempted = 0
    seen: set[str] = set()
    for feed in feeds:
        if attempted >= MAX_NEW_PER_RUN:
            break
        try:
            items = await feed.fetch()
        except Exception:
            log.exception("лента %s не открылась", getattr(feed, "name", "?"))
            continue
        for item in items:
            if item.until is not None and item.until < today:
                continue  # хакатон уже прошёл
            if attempted >= MAX_NEW_PER_RUN:
                log.info("ленты: лимит %s новых записей за проход", MAX_NEW_PER_RUN)
                break
            try:
                # При сбое в БД ещё нет FeedItem. Дубль в другой ленте не должен
                # тратить следующую попытку того же URL в этом проходе.
                url = normalize_url(item.url)
                if url in seen:
                    continue
                seen.add(url)
                result = await _item(sessionmaker, item, url, llm, now, actor, superadmin_tg_id)
            except Exception as e:
                attempted += 1
                log.error("запись %s (%s) не обработана: %s", attempted, item.source, _failure(e))
                continue
            if result is not None:
                attempted += 1
                submitted += result
    return submitted


def _failure(error: Exception) -> str:
    """Без текста исключений и адресов: они могут содержать данные запроса."""
    cause = error.__cause__ or error
    if isinstance(cause, AIError):
        return f"ИИ: {cause.kind}"
    return type(cause).__name__


async def _item(
    sessionmaker: SessionMaker,
    item: FeedItem,
    url: str,
    llm: LLM,
    now: datetime,
    actor: Actor,
    superadmin_tg_id: int,
) -> bool | None:
    """Одна запись ленты. None — уже известна (extract не звали), True — подана, False —
    не подана (уже в пуле/ревью или регистрация по черновику закрыта)."""
    async with sessionmaker() as s:
        if await s.scalar(select(FeedRow.id).where(FeedRow.url == url)):
            return None
    try:
        checked = await extract_checked(item.url, llm, strict=True)  # сеть — вне транзакции
    except NotActionable as e:
        log.info("запись %s не для каталога: %s", item.url, "; ".join(e.reasons))
        await _remember(sessionmaker, item, url)
        return False
    except Exception as e:
        await _record_failure(sessionmaker, item, url, e)
        raise
    draft = with_feed_deadline(checked.draft, item, to_msk(now).date())
    if is_closed(draft_deadline(draft), now):
        # регистрация уже закрыта — в каталог не подаём (без досье и рассылки), но запись
        # запоминаем, чтобы не гонять extract каждые 6 часов
        log.info("запись %s: регистрация закрыта, хак не подан", item.url)
        await _remember(sessionmaker, item, url)
        return False
    async with sessionmaker() as s:
        try:
            hack = await submit(s, actor, draft, item.url, now, superadmin_tg_id=superadmin_tg_id)
            s.add(FeedRow(source=item.source, url=url, title=item.title, hackathon_id=hack.id))
            await s.commit()
            return True
        except Conflict:
            await s.rollback()
        except BaseException:
            await s.rollback()
            raise
        # R29: уже в пуле/ревью — запоминаем, чтобы не гонять extract каждые 6 часов.
        log.info("запись %s уже есть в пуле или на ревью", item.url)
        try:
            hid = await s.scalar(select(Hackathon.id).where(Hackathon.source_url == url))
            s.add(FeedRow(source=item.source, url=url, title=item.title, hackathon_id=hid))
            await s.commit()
        except Exception:
            await s.rollback()
            log.exception("запись %s не сохранена после Conflict", item.url)
        return False


def with_feed_deadline(draft: HackathonDraft, item: FeedItem, today: date) -> HackathonDraft:
    """Черновику без своего дедлайна — дедлайн ленты (`registration_closes`, день → 23:59
    МСК), если он не дальше `FAR_AHEAD` от `today`. Явная дата со страницы побеждает."""
    closes = item.registration_closes
    if draft.registration_closes_at or closes is None or closes > today + FAR_AHEAD:
        return draft
    return draft.model_copy(update={"registration_closes_at": closes.isoformat()})


async def _remember(sessionmaker: SessionMaker, item: FeedItem, url: str) -> None:
    """Запись без хака: extract по ней больше не зовётся."""
    async with sessionmaker() as s:
        try:
            s.add(FeedRow(source=item.source, url=url, title=item.title, hackathon_id=None))
            await s.commit()
        except BaseException:
            await s.rollback()
            raise


async def recheck_sources(sessionmaker: SessionMaker, superadmin_user_id: int) -> list[int]:
    """Хаки каталога со страницей hacklist (`RECHECK_PREFIX`): страница стала «уже
    завершился» или потеряла и «Участвовать», и дату начала (`quality.page_problems`) — хак
    в архив (`pool.archive`, без сообщений). Одной пропавшей кнопки мало: смена вёрстки
    hacklist не должна вычистить каталог. Если «потерявших» больше половины открывшихся
    страниц (и их не меньше `RECHECK_MASS_DEAD`), это похоже на заглушку/антибот или новую
    вёрстку, а не на завершившиеся хаки: по этому признаку никто не архивируется (плашка
    «уже завершился» работает всегда). Страница не открылась — хак не трогаем. Сеть — вне
    транзакции, каждое архивирование — своя короткая транзакция. Ids заархивированных."""
    async with sessionmaker() as s:
        rows = await s.execute(
            select(Hackathon.id, Hackathon.source_url).where(
                Hackathon.status == HackStatus.pool,
                Hackathon.source_url.startswith(RECHECK_PREFIX),
            )
        )
        hacks = list(rows.all())
    finished: list[tuple[int, list[str]]] = []
    dead: list[tuple[int, list[str]]] = []
    opened = 0
    for hack_id, url in hacks:
        try:
            page = await fetch(url)
        except Exception as e:
            log.info("перепроверка %s: страница не открылась (%s)", url, e)
            continue
        opened += 1
        problems = quality.page_problems(page.final_url, page.html)
        if quality.FINISHED in problems:
            finished.append((hack_id, problems))
        elif {quality.NO_TAKE_PART, quality.NO_START} <= set(problems):
            dead.append((hack_id, problems))
    if len(dead) >= RECHECK_MASS_DEAD and len(dead) * 2 > opened:
        log.warning(
            "перепроверка: без «Участвовать» и даты %s из %s страниц — похоже на сбой hacklist, "
            "по этому признаку не архивируем",
            len(dead),
            opened,
        )
        dead = []
    actor = Actor(superadmin_user_id, True)
    gone: list[int] = []
    for hack_id, problems in finished + dead:
        async with sessionmaker() as s:
            try:
                if await pool.archive(s, actor, hack_id):
                    gone.append(hack_id)
                    log.info("хак %s в архив: %s", hack_id, "; ".join(problems))
                await s.commit()
            except Exception:
                await s.rollback()
                log.exception("хак %s не заархивирован", hack_id)
    return gone


async def _record_failure(
    sessionmaker: SessionMaker, item: FeedItem, url: str, error: Exception
) -> None:
    """+1 неудача extract; на `MAX_EXTRACT_FAILURES`-й — FeedItem без хака (стоп повторам)."""
    async with sessionmaker() as s:
        try:
            stmt = insert(FeedFailure).values(url=url, attempts=1, last_error=_failure(error)[:500])
            stmt = stmt.on_conflict_do_update(
                index_elements=[FeedFailure.url],
                set_={
                    "attempts": FeedFailure.attempts + 1,
                    "last_error": stmt.excluded.last_error,
                    "updated_at": stmt.excluded.updated_at,
                },
            ).returning(FeedFailure.attempts)
            attempts = (await s.execute(stmt)).scalar_one()
            if attempts >= MAX_EXTRACT_FAILURES:
                log.warning("запись (%s): %s неудач — больше не пробуем", item.source, attempts)
                s.add(FeedRow(source=item.source, url=url, title=item.title, hackathon_id=None))
            await s.commit()
        except Exception:
            await s.rollback()
            log.exception("неудача записи %s не сохранена", url)
