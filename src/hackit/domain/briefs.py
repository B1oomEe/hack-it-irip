"""Досье нового хака (статус `review`): ИИ-сводка, дубликаты, публикация и рассылка.

`generate_pending` гоняет воркер каждый тик. Транзакции короткие: снять задания →
(без открытой сессии) ИИ и проверка дублей → записать результат и опубликовать. Хак без
досье получает строку `pending`; готовое досье пересобирается, когда хак правили
(`hackathon.updated_at` ≠ `source_updated_at`); неудача повторяется через
`RETRY_AFTER`, всего `MAX_ATTEMPTS` раз. Публикация хака и рассылка всем (`pool.publish`)
делается один раз: с досье, когда оно готово, без досье — после `MAX_ATTEMPTS` неудач или
если хак ждёт дольше `NOTIFY_FALLBACK_AFTER` (страховка: воркер или ИИ лежат). Дубль из
каталога — суперадмину: хак остаётся в `review`, уходит `review_request` (dedup
`review:{id}` через `pool._enqueue_unique`) с пометкой «уже в каталоге».
"""

import asyncio
import logging
import time
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, replace
from datetime import datetime, timedelta

from sqlalchemy import and_, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.ai.provider import LLM, AIError
from hackit.db.models import BaseEvent, Case, Hackathon, ReviewBrief, Stage, User
from hackit.domain import pool, registration
from hackit.domain.brief_prompt import BRIEF_SYSTEM, brief_user_prompt
from hackit.domain.errors import Conflict, Forbidden, NotFound
from hackit.domain.review_facts import review_facts
from hackit.domain.types import (
    Actor,
    BriefAI,
    BriefStatus,
    BriefVerdict,
    DuplicateOut,
    HackathonDraft,
    HackStatus,
    HackSummary,
    ReviewCard,
    ReviewFacts,
    UserRef,
)
from hackit.importer.dedup import DupCandidate, duplicate_candidates, judge_duplicates
from hackit.notify.messages import BriefText, fmt_day, fmt_days, msg_to_payload, review_request

log = logging.getLogger(__name__)

SessionMaker = Callable[[], AbstractAsyncContextManager[AsyncSession]]

MAX_ATTEMPTS = 3
RETRY_AFTER = timedelta(minutes=10)
NOTIFY_FALLBACK_AFTER = timedelta(minutes=15)
ERROR_LIMIT = 500
BROKEN_ERROR = "сбой обработки"  # упал снимок или запись, а не ИИ
BRIEF_CALL_TIMEOUT = 90.0  # сек на генерацию одного хака (сводка + сверка дублей)
STEP_BUDGET = 150.0  # сек на шаг тика: дальше новые хаки не берутся (напоминания ждут)

NO_REGISTRATION_NOTE = (
    "Не опубликован: нет ссылки на регистрацию на сайте организатора (агрегатор или "
    "нераскрытый редирект). Найдите регистрацию, поправьте хак и одобрите — или отклоните."
)

VERDICT_TEXT = {
    BriefVerdict.take: "Брать",
    BriefVerdict.maybe: "Подумать",
    BriefVerdict.skip: "Мимо",
}


@dataclass(frozen=True)
class _Job:
    """Снимок хака для генерации вне транзакции."""

    hack_id: int
    generation: int  # review_brief.generation на момент снятия
    updated_at: datetime  # hackathon.updated_at на момент снятия
    prompt: str
    draft: HackathonDraft  # для проверки дублей: название, организатор, даты
    source_url: str
    exact: list[DupCandidate]
    cands: list[DupCandidate]


def merged_flags(facts: ReviewFacts, ai: BriefAI | None) -> list[str]:
    """Флажки фактов и `red_flags` ИИ без повторов, в этом порядке."""
    return list(dict.fromkeys([*facts.flags, *(ai.red_flags if ai else [])]))


def registration_text(closes_at: str | None, now: datetime) -> str | None:
    """«до 10 ноя, через 3 дн.» / «до 10 ноя, завтра» / «до 10 ноя, сегодня» / «закрыта»."""
    if not closes_at:
        return None
    closes = clock.parse_local(closes_at)
    if closes < now:
        return "закрыта"
    day = clock.to_msk(closes).date()
    days = (day - clock.to_msk(now).date()).days
    left = "сегодня" if days == 0 else "завтра" if days == 1 else f"через {days} дн."
    return f"до {fmt_day(day)}, {left}"


def brief_text(facts: ReviewFacts, ai: BriefAI, now: datetime) -> BriefText:
    return BriefText(
        dates=fmt_days(facts.starts_on, facts.ends_on),
        registration=registration_text(facts.registration_closes_at, now),
        verdict=VERDICT_TEXT[ai.verdict],
        verdict_reason=ai.verdict_reason,
        summary=ai.summary,
        flags=merged_flags(facts, ai),
    )


async def load_children(
    s: AsyncSession, hack_id: int
) -> tuple[list[Stage], list[BaseEvent], list[Case]]:
    """Этапы, базовые ивенты и кейсы хака по (sort, id)."""
    stages = await s.scalars(
        select(Stage).where(Stage.hackathon_id == hack_id).order_by(Stage.sort, Stage.id)
    )
    events = await s.scalars(
        select(BaseEvent)
        .join(Stage, Stage.id == BaseEvent.stage_id)
        .where(BaseEvent.hackathon_id == hack_id)
        .order_by(Stage.sort, Stage.id, BaseEvent.sort, BaseEvent.id)
    )
    cases = await s.scalars(
        select(Case).where(Case.hackathon_id == hack_id).order_by(Case.sort, Case.id)
    )
    return list(stages), list(events), list(cases)


def _eligible(now: datetime):
    """Хак ждёт генерации: нет досье / `pending` / `ready`, но хак правили / `failed`
    с оставшимися попытками и выдержанной паузой."""
    stale = and_(
        ReviewBrief.status == BriefStatus.ready,
        ReviewBrief.source_updated_at.is_distinct_from(Hackathon.updated_at),
    )
    retry = and_(
        ReviewBrief.status == BriefStatus.failed,
        ReviewBrief.attempts < MAX_ATTEMPTS,
        ReviewBrief.updated_at <= now - RETRY_AFTER,
    )
    return or_(
        ReviewBrief.hackathon_id.is_(None),
        ReviewBrief.status == BriefStatus.pending,
        stale,
        retry,
    )


async def _candidate_ids(s: AsyncSession, now: datetime, limit: int) -> list[int]:
    stmt = (
        select(Hackathon.id)
        .outerjoin(ReviewBrief, ReviewBrief.hackathon_id == Hackathon.id)
        .where(Hackathon.status == HackStatus.review, _eligible(now))
        .order_by(Hackathon.created_at, Hackathon.id)
        .limit(limit)
    )
    return list(await s.scalars(stmt))


async def _claim_one(s: AsyncSession, hack_id: int, now: datetime) -> _Job | None:
    """Снимок одного хака для генерации; нет строки досье — создаётся `pending`."""
    h = await s.get(Hackathon, hack_id, populate_existing=True)
    if h is None or h.status != HackStatus.review:
        return None
    await s.execute(
        insert(ReviewBrief)
        .values(hackathon_id=h.id, status=BriefStatus.pending, created_at=now, updated_at=now)
        .on_conflict_do_nothing(index_elements=[ReviewBrief.hackathon_id])
    )
    b = await s.get(ReviewBrief, h.id, populate_existing=True)
    assert b is not None
    stages, events, cases = await load_children(s, h.id)
    draft = HackathonDraft(
        title=h.title,
        organizer=h.organizer,
        starts_on=h.starts_on.isoformat() if h.starts_on else "",
        ends_on=h.ends_on.isoformat() if h.ends_on else "",
    )
    exact, cands = await duplicate_candidates(s, draft, h.source_url, exclude_id=h.id)
    return _Job(
        hack_id=h.id,
        generation=b.generation,
        updated_at=h.updated_at,
        prompt=brief_user_prompt(h, stages, events, cases, clock.to_msk(now).date()),
        draft=draft,
        source_url=h.source_url,
        exact=exact,
        cands=cands,
    )


async def _generate(job: _Job, llm: LLM) -> tuple[BriefAI, list[dict]]:
    """ИИ-сводка и дубликаты. Без сессии: вызывается вне транзакции."""
    ai = await llm.structured(system=BRIEF_SYSTEM, user=job.prompt, schema=BriefAI)
    if not isinstance(ai, BriefAI):
        raise AIError("ответ не по схеме досье")
    ids = [c.id for c in job.exact] or await judge_duplicates(
        job.draft, job.source_url, job.cands, llm
    )
    titles = {c.id: c.title for c in [*job.exact, *job.cands]}
    dups = [DuplicateOut(id=i, title=titles[i]).model_dump() for i in ids]
    return ai, dups


async def _publish(
    s: AsyncSession, b: ReviewBrief, ai: BriefAI | None, now: datetime, superadmin_tg_id: int
) -> None:
    """Публикация хака и рассылка всем (`pool.publish`, с досье, если `ai`),
    `notified_at=now`. Готовое досье нашло дубль, который сейчас в каталоге, — хак остаётся
    в `review`, суперадмину прежний `review_request` с первым флагом «Похоже на «X» — уже в
    каталоге» (решает он). Без досье дубли не проверяются. Хак уже не на ревью — молча
    ничего. Регистрация уже закрыта — `publish` уводит хак в архив без анонса, `notified_at`
    остаётся пустым (анонс уйдёт, если суперадмин вернёт хак из архива правкой). Нет
    настоящей ссылки на регистрацию — `publish` оставляет хак в `review`; суперадмину
    `review_request` с пометкой `NO_REGISTRATION_NOTE` (он правит ссылку и одобряет сам)."""
    h = await s.get(Hackathon, b.hackathon_id, populate_existing=True)
    if h is None or h.status != HackStatus.review:
        return
    brief = None
    if ai is not None:
        stages, events, _ = await load_children(s, h.id)
        facts = review_facts(h, stages, events, ai.registration_closes_at, now)
        brief = brief_text(facts, ai, now)
        dup = await _pool_duplicate(s, [d["id"] for d in b.duplicates or []])
        if dup is not None:
            flagged = replace(brief, flags=[f"Похоже на «{dup}» — уже в каталоге", *brief.flags])
            await _ask_superadmin(s, h, flagged, superadmin_tg_id, now)
            b.notified_at = now
            return
    await pool.publish(s, h.id, now, brief=brief, superadmin_tg_id=superadmin_tg_id)
    if h.status == HackStatus.review:  # publish перечитал хак (populate_existing)
        # не опубликован: нет ссылки на регистрацию — решает суперадмин
        await _ask_superadmin(s, h, brief, superadmin_tg_id, now, note=NO_REGISTRATION_NOTE)
    if h.status != HackStatus.archived:
        b.notified_at = now


async def _ask_superadmin(
    s: AsyncSession,
    h: Hackathon,
    brief: BriefText | None,
    superadmin_tg_id: int,
    now: datetime,
    *,
    note: str | None = None,
) -> None:
    """Суперадмину `review_request` по хаку, оставшемуся в `review` (dedup `review:{id}`)."""
    author = await s.get(User, h.submitted_by)
    name = author.display_name if author is not None else ""
    msg = review_request(h.id, h.title, name, source_url=h.source_url, brief=brief, note=note)
    await pool._enqueue_unique(s, f"review:{h.id}", superadmin_tg_id, msg_to_payload(msg), now)


async def stored_brief(s: AsyncSession, h: Hackathon, now: datetime) -> BriefText | None:
    """Готовое досье хака текстом для анонса, когда хак публикует суперадмин (дубль, который
    он счёл не дублем, или хак, лежавший в `review`). Досье нет, не готово или хак правили
    после сборки (`source_updated_at` ≠ `updated_at`) → None."""
    ai = await fresh_ai(s, h)
    return None if ai is None else await current_text(s, h, ai, now)


async def fresh_ai(s: AsyncSession, h: Hackathon) -> BriefAI | None:
    """Ответ ИИ готового досье, если хак не правили после сборки (см. `stored_brief`)."""
    b = await s.get(ReviewBrief, h.id, populate_existing=True)
    if b is None or b.status != BriefStatus.ready or not b.data:
        return None
    if b.source_updated_at != h.updated_at:
        return None
    return BriefAI.model_validate(b.data)


async def current_text(s: AsyncSession, h: Hackathon, ai: BriefAI, now: datetime) -> BriefText:
    """Текст досье: ответ ИИ + факты по нынешним полям и ивентам хака."""
    stages, events, _ = await load_children(s, h.id)
    return brief_text(review_facts(h, stages, events, ai.registration_closes_at, now), ai, now)


async def _pool_duplicate(s: AsyncSession, ids: list[int]) -> str | None:
    """Название первого (в порядке `ids`) дубля, который сейчас в каталоге, или None.
    Дубль ещё в `review` не держит: второй хак увидит первый в каталоге при своей сборке."""
    if not ids:
        return None
    rows = await s.execute(
        select(Hackathon.id, Hackathon.title).where(
            Hackathon.id.in_(ids), Hackathon.status == HackStatus.pool
        )
    )
    titles = {i: t for i, t in rows.all()}
    return next((titles[i] for i in ids if i in titles), None)


async def _store(
    s: AsyncSession,
    job: _Job,
    result: tuple[BriefAI, list[dict]] | Exception,
    now: datetime,
    superadmin_tg_id: int,
) -> None:
    b = await s.get(ReviewBrief, job.hack_id, with_for_update=True, populate_existing=True)
    h = await s.get(Hackathon, job.hack_id, populate_existing=True)
    if (
        b is None
        or h is None
        or b.generation != job.generation  # досье сбросили во время генерации
        or h.updated_at != job.updated_at  # хак правили во время генерации
        or h.status != HackStatus.review  # хак уже рассмотрели
    ):
        log.info("досье хака %s: результат устарел, отброшен", job.hack_id)
        return
    ai: BriefAI | None = None
    if isinstance(result, Exception):
        b.status = BriefStatus.failed
        b.attempts += 1
        b.error = (str(result) or type(result).__name__)[:ERROR_LIMIT]
    else:
        ai, dups = result
        b.status = BriefStatus.ready
        b.data = ai.model_dump(mode="json")
        b.duplicates = dups
        b.source_updated_at = job.updated_at
        b.attempts = 0
        b.error = ""
    b.updated_at = now
    if b.notified_at is None and (b.status == BriefStatus.ready or b.attempts >= MAX_ATTEMPTS):
        await _publish(s, b, ai, now, superadmin_tg_id)
    await s.flush()


async def _mark_broken(
    s: AsyncSession, hack_id: int, now: datetime, generation: int | None = None
) -> None:
    """Снимок или запись упали — это тоже попытка: `failed`, `attempts+1`, «сбой обработки».
    Иначе «отравленный» хак вечно стоял бы первым в выборке и занимал место в `limit`.
    `generation` — токен снятого задания: досье сбросили после снятия — не трогаем."""
    await s.execute(
        insert(ReviewBrief)
        .values(hackathon_id=hack_id, status=BriefStatus.pending, created_at=now, updated_at=now)
        .on_conflict_do_nothing(index_elements=[ReviewBrief.hackathon_id])
    )
    b = await s.get(ReviewBrief, hack_id, with_for_update=True, populate_existing=True)
    if b is None or (generation is not None and b.generation != generation):
        return
    b.status = BriefStatus.failed
    b.attempts += 1
    b.error = BROKEN_ERROR
    b.updated_at = now
    await s.flush()


async def _safety_net(s: AsyncSession, now: datetime, superadmin_tg_id: int) -> None:
    """Хак в `review` дольше `NOTIFY_FALLBACK_AFTER`, а рассылки ещё не было —
    публикация хака и рассылка всем без досье (`_publish`)."""
    stmt = (
        select(ReviewBrief)
        .join(Hackathon, Hackathon.id == ReviewBrief.hackathon_id)
        .where(
            Hackathon.status == HackStatus.review,
            ReviewBrief.notified_at.is_(None),
            ReviewBrief.created_at <= now - NOTIFY_FALLBACK_AFTER,
        )
        .order_by(ReviewBrief.created_at, ReviewBrief.hackathon_id)
        .with_for_update(of=ReviewBrief, skip_locked=True)
        .execution_options(populate_existing=True)
    )
    for b in list(await s.scalars(stmt)):
        await _publish(s, b, None, now, superadmin_tg_id)
    await s.flush()


async def _in_tx(sessionmaker: SessionMaker, fn) -> object:
    async with sessionmaker() as s:
        try:
            result = await fn(s)
            await s.commit()
        except Exception:
            await s.rollback()
            raise
    return result


async def _count_broken(
    sessionmaker: SessionMaker, hack_id: int, now: datetime, generation: int | None = None
) -> None:
    """`_mark_broken` в своей транзакции; её сбой только логируется."""
    try:
        await _in_tx(sessionmaker, lambda s: _mark_broken(s, hack_id, now, generation))
    except Exception:
        log.exception("досье хака %s: не удалось записать сбой", hack_id)


async def generate_pending(
    sessionmaker: SessionMaker,
    llm: LLM,
    now: datetime,
    *,
    superadmin_tg_id: int,
    limit: int = 3,
) -> int:
    """Один проход генератора досье (см. docstring модуля). До `limit` хаков `review`
    (старые первыми): нет досье / `pending` / `ready`, но хак правили / `failed` с
    попытками и паузой `RETRY_AFTER`. Каждый хак — своё снятие, генерация вне транзакции
    (не дольше `BRIEF_CALL_TIMEOUT`, таймаут — обычная неудача «таймаут ИИ») и запись;
    сбой одного хака на любом шаге не мешает остальным, а упавшие снятие или запись
    считаются попыткой («сбой обработки»). Результат, начатый до сброса
    досье, правки или ревью хака, отбрасывается. После `STEP_BUDGET` секунд новые хаки
    не берутся. Страховка рассылки выполняется всегда, даже если всё остальное
    упало. Возвращает число хаков, по которым звали ИИ."""
    started = time.monotonic()
    done = 0
    try:
        try:
            ids = await _in_tx(sessionmaker, lambda s: _candidate_ids(s, now, limit))
        except Exception:
            log.exception("досье: выборка хаков упала")
            ids = []
        for hack_id in ids:
            if time.monotonic() - started > STEP_BUDGET:
                log.info("досье: бюджет шага исчерпан, остальное — в следующий тик")
                break
            try:
                job = await _in_tx(sessionmaker, lambda s, i=hack_id: _claim_one(s, i, now))
            except Exception:
                log.exception("досье хака %s: снимок не собрался", hack_id)
                await _count_broken(sessionmaker, hack_id, now)
                continue
            if job is None:
                continue
            done += 1
            result: tuple[BriefAI, list[dict]] | Exception
            try:
                result = await asyncio.wait_for(_generate(job, llm), BRIEF_CALL_TIMEOUT)
            except TimeoutError:
                result = AIError("таймаут ИИ")
            except Exception as e:
                result = e
            if isinstance(result, Exception):
                log.warning("досье хака %s не собралось: %s", job.hack_id, result)
            try:
                await _in_tx(
                    sessionmaker,
                    lambda s, j=job, r=result: _store(s, j, r, now, superadmin_tg_id),
                )
            except Exception:
                log.exception("досье хака %s не записалось", job.hack_id)
                await _count_broken(sessionmaker, job.hack_id, now, job.generation)
    finally:
        try:
            await _in_tx(sessionmaker, lambda s: _safety_net(s, now, superadmin_tg_id))
        except Exception:
            log.exception("досье: страховка рассылки упала")
    return done


async def review_cards(s: AsyncSession, actor: Actor, now: datetime) -> list[ReviewCard]:
    """Очередь ревью: хаки `review`, старые первыми, с досье и фактами. Только
    суперадмин (иначе Forbidden). Запросов — шесть, сколько бы хаков ни было: дедлайн
    регистрации считается `registration.effective_deadline` по уже загруженным событиям и
    досье (та же цепочка, что у `registration.deadlines`, без повторных запросов).
    Готовое досье хака, который правили после сборки, отдаётся как `pending` вместе со
    старыми данными: воркер его пересоберёт."""
    if not actor.is_superadmin:
        raise Forbidden("Только суперадмин")
    hacks = list(
        await s.scalars(
            select(Hackathon)
            .where(Hackathon.status == HackStatus.review)
            .order_by(Hackathon.created_at, Hackathon.id)
        )
    )
    if not hacks:
        return []
    ids = [h.id for h in hacks]
    briefs = {
        b.hackathon_id: b
        for b in await s.scalars(select(ReviewBrief).where(ReviewBrief.hackathon_id.in_(ids)))
    }
    stages: dict[int, list[Stage]] = {i: [] for i in ids}
    for st in await s.scalars(
        select(Stage).where(Stage.hackathon_id.in_(ids)).order_by(Stage.sort, Stage.id)
    ):
        stages[st.hackathon_id].append(st)
    events: dict[int, list[BaseEvent]] = {i: [] for i in ids}
    for ev in await s.scalars(
        select(BaseEvent)
        .join(Stage, Stage.id == BaseEvent.stage_id)
        .where(BaseEvent.hackathon_id.in_(ids))
        .order_by(Stage.sort, Stage.id, BaseEvent.sort, BaseEvent.id)
    ):
        events[ev.hackathon_id].append(ev)
    case_rows = await s.execute(
        select(Case.hackathon_id, func.count())
        .where(Case.hackathon_id.in_(ids))
        .group_by(Case.hackathon_id)
    )
    case_counts = {hack_id: n for hack_id, n in case_rows.all()}
    users = {
        u.id: u
        for u in await s.scalars(select(User).where(User.id.in_({h.submitted_by for h in hacks})))
    }
    cards = []
    for h in hacks:
        b = briefs.get(h.id)
        ai = BriefAI.model_validate(b.data) if b is not None and b.data else None
        facts = review_facts(
            h, stages[h.id], events[h.id], ai.registration_closes_at if ai else None, now
        )
        u = users.get(h.submitted_by)
        ready = b is not None and b.status == BriefStatus.ready
        brief_reg = ai.registration_closes_at if ai is not None and ready else None
        dl = registration.effective_deadline(h, events[h.id], brief_reg)
        status = b.status if b is not None else BriefStatus.pending
        if status == BriefStatus.ready and b is not None and b.source_updated_at != h.updated_at:
            # хак правили — воркер пересоберёт досье; старый текст отдаём для приглушённого показа
            status = BriefStatus.pending
        cards.append(
            ReviewCard(
                hack=HackSummary.model_validate(h, from_attributes=True).model_copy(
                    update=registration.summary_fields(dl)
                ),
                source_url=h.source_url,
                submitted_by=UserRef(id=u.id, display_name=u.display_name, username=u.username)
                if u
                else None,
                brief_status=status,
                brief=ai,
                brief_error=b.error if b is not None else "",
                facts=facts,
                flags=merged_flags(facts, ai),
                duplicates=[DuplicateOut.model_validate(d) for d in (b.duplicates if b else [])],
                stage_count=len(stages[h.id]),
                case_count=case_counts.get(h.id, 0),
            )
        )
    return cards


async def regenerate(s: AsyncSession, actor: Actor, hack_id: int, now: datetime) -> None:
    """Пересобрать досье: только суперадмин (Forbidden), хак есть (NotFound) и на
    `review` (Conflict). Досье — в `pending`, повторно суперадмину не пишем."""
    if not actor.is_superadmin:
        raise Forbidden("Только суперадмин")
    h = await s.get(Hackathon, hack_id)
    if h is None:
        raise NotFound("Хакатон не найден")
    if h.status != HackStatus.review:
        raise Conflict("Хакатон не на ревью")
    await pool.reset_brief(s, hack_id, now, renotify=False)
