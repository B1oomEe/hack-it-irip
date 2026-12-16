"""Общий пул хакатонов: подача, публикация, ревью, правка, распространение дат (§6, §7).

Даты черновика (`HackathonDraft`) — строки МСК, переводятся `clock.parse_local`
(`YYYY-MM-DD` → 23:59 МСК); `starts_on`/`ends_on` этапов и хака — `date.fromisoformat`.

Распространение изменения дат базового ивента (`update_event_dates`, им же
пользуется `update`) — по всем TeamEvent с этим `base_event_id` и `cancelled_at IS NULL`:
- `overridden=False` → TeamEvent получает новые `opens_at`/`due_at`;
  если изменился `due_at` и участие в `participating`/`finished` — каждому из состава
  с tg_id сообщение `deadline_moved(team.name, hack.title, te.title, old_due, new_due)`,
  dedup_key `moved:{team_event_id}:{user_id}:{new_due_iso}`;
- `overridden=True` → даты команды не трогаются; если изменился `due_at` и участие
  в `participating`/`finished` и у капитана есть tg_id — капитану
  `override_question(te.id, hack.title, te.title, te.due_at, new_due)`,
  dedup_key `ovr:{team_event_id}:{new_due_iso}`.
`new_due_iso` = `clock.to_msk(new_due).isoformat()` (например
`2026-11-12T23:59:00+03:00`), `"none"`, если дедлайн снят. Участия в остальных
статусах получают даты молча. Все сообщения — method `message`, send_after = now.

Архив (`archived`): хак с прошедшим эффективным дедлайном регистрации
(`domain.registration`). Туда уводят шаг воркера `archive_expired` (из `pool`) и `publish`
(из `review`, без анонса); участия, ивенты команд и напоминания не трогаются. Архив видят
все, взять архивный хак нельзя, снять с каталога — по правилам `pool`. Возврат — правкой
суперадмина (`update`) с будущим дедлайном; анонс — только если хак ещё не анонсировали.
"""

import logging
from datetime import date, datetime
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from sqlalchemy import delete, select
from sqlalchemy import update as sql_update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.db.models import (
    BaseEvent,
    Case,
    FeedItem,
    Hackathon,
    HackLink,
    Outbox,
    Participation,
    ReviewBrief,
    RosterEntry,
    Stage,
    Team,
    TeamEvent,
    User,
)
from hackit.domain import participation, registration, submissions, teams
from hackit.domain.errors import Conflict, Forbidden, Invalid, NotFound
from hackit.domain.registration import Deadline
from hackit.domain.types import (
    Actor,
    BriefAI,
    BriefStatus,
    EventDraft,
    HackathonDraft,
    HackStatus,
    OutboxStatus,
    PartStatus,
    StageDraft,
)
from hackit.notify import outbox
from hackit.notify.messages import (
    BriefText,
    deadline_moved,
    hack_announce,
    msg_to_payload,
    override_question,
    review_result,
)

log = logging.getLogger(__name__)

_NOTIFY_STATUSES = (PartStatus.participating, PartStatus.finished)
MAIN_STAGE = "Основной этап"
ARCHIVE_LIST_LIMIT = 100  # архив в каталоге — столько свежих по дедлайну
NO_REGISTRATION_TEXT = (
    "Нет ссылки на регистрацию на сайте организатора (ссылка агрегатора не годится) — "
    "добавьте её правкой хака"
)


def _with_stage(d: HackathonDraft) -> HackathonDraft:
    """I5c: черновик без этапов получает один «Основной этап» — иначе командам некуда
    добавлять свои ивенты."""
    if d.stages:
        return d
    return d.model_copy(update={"stages": [StageDraft(title=MAIN_STAGE)]})


def _date(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(value)
    except ValueError as e:
        raise Invalid(f"Некорректная дата: {value}") from e


def _dt(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return clock.parse_local(value)
    except ValueError as e:
        raise Invalid(f"Некорректная дата: {value}") from e


def _due_iso(due: datetime | None) -> str:
    return "none" if due is None else clock.to_msk(due).isoformat()


async def _enqueue_unique(
    s: AsyncSession, key: str, chat_id: int, payload: dict, now: datetime
) -> None:
    """Если ключ уже занят (повторная подача/ревью того же хака) — ключ с меткой времени."""
    for k in (key, f"{key}:{now.isoformat()}"):
        if await outbox.enqueue(
            s, dedup_key=k, chat_id=chat_id, method="message", payload=payload, send_after=now
        ):
            return


def _apply_fields(h: Hackathon, d: HackathonDraft) -> None:
    h.title = d.title
    h.organizer = d.organizer
    h.description = d.description
    h.format = d.format
    h.location = d.location
    h.website = d.website
    h.registration_url = d.registration_url
    h.starts_on = _date(d.starts_on)
    h.ends_on = _date(d.ends_on)
    h.prize = d.prize
    h.team_size = d.team_size
    h.tags = list(d.tags)
    h.banner_url = d.banner_url or ""
    h.registration_closes_at = _dt(d.registration_closes_at)


def _check_drafts(d: HackathonDraft) -> None:
    """Все даты черновика разбираются, у каждого ивента начало не позже дедлайна."""
    _date(d.starts_on)
    _date(d.ends_on)
    _dt(d.registration_closes_at)
    for sd in d.stages:
        _date(sd.starts_on)
        _date(sd.ends_on)
        for e in sd.events:
            participation.check_window(_dt(e.opens_at), _dt(e.due_at))


def _new_event(h_id: int, stage_id: int, ev: EventDraft, sort: int) -> BaseEvent:
    return BaseEvent(
        hackathon_id=h_id,
        stage_id=stage_id,
        title=ev.title,
        kind=ev.kind,
        opens_at=_dt(ev.opens_at),
        due_at=_dt(ev.due_at),
        action_url=ev.action_url,
        sort=sort,
    )


async def _roster(s: AsyncSession, participation_id: int) -> list[User]:
    stmt = (
        select(User)
        .join(RosterEntry, RosterEntry.user_id == User.id)
        .where(RosterEntry.participation_id == participation_id)
        .order_by(User.id)
    )
    return list(await s.scalars(stmt))


async def _propagate(
    s: AsyncSession,
    hack: Hackathon,
    be: BaseEvent,
    old_due: datetime | None,
    now: datetime,
) -> None:
    """`be` уже имеет новые даты; раскладываем их по командам и шлём уведомления."""
    stmt = (
        select(TeamEvent, Participation, Team)
        .join(Participation, Participation.id == TeamEvent.participation_id)
        .join(Team, Team.id == Participation.team_id)
        .where(TeamEvent.base_event_id == be.id, TeamEvent.cancelled_at.is_(None))
        .order_by(TeamEvent.id)
    )
    new_due = be.due_at
    iso = _due_iso(new_due)
    touched: dict[int, Participation] = {}
    for te, part, team in (await s.execute(stmt)).all():
        touched[part.id] = part
        notify = part.status in _NOTIFY_STATUSES
        if not te.overridden:
            prev = te.due_at
            te.opens_at, te.due_at = be.opens_at, be.due_at
            if notify and prev != new_due:
                msg = msg_to_payload(deadline_moved(team.name, hack.title, te.title, prev, new_due))
                for u in await _roster(s, part.id):
                    if u.tg_id is not None:
                        await outbox.enqueue(
                            s,
                            dedup_key=f"moved:{te.id}:{u.id}:{iso}",
                            chat_id=u.tg_id,
                            method="message",
                            payload=msg,
                            send_after=now,
                        )
        elif notify and old_due != new_due and te.due_at != new_due:
            cap = await s.get(User, team.captain_id)
            if cap is not None and cap.tg_id is not None:
                msg = override_question(te.id, hack.title, te.title, te.due_at, new_due)
                await outbox.enqueue(
                    s,
                    dedup_key=f"ovr:{te.id}:{iso}",
                    chat_id=cap.tg_id,
                    method="message",
                    payload=msg_to_payload(msg),
                    send_after=now,
                )
    await s.flush()
    for part in touched.values():
        await participation.sync_states(s, part, now)


async def _copy_to_participations(
    s: AsyncSession, hack_id: int, be: BaseEvent, now: datetime
) -> None:
    parts = list(
        await s.scalars(
            select(Participation)
            .where(Participation.hackathon_id == hack_id)
            .order_by(Participation.id)
        )
    )
    for part in parts:
        te = TeamEvent(
            participation_id=part.id,
            base_event_id=be.id,
            stage_id=be.stage_id,
            title=be.title,
            kind=be.kind,
            opens_at=be.opens_at,
            due_at=be.due_at,
            action_url=be.action_url,
            overridden=False,
            sort=be.sort,
        )
        s.add(te)
        await s.flush()
        if participation.is_registration_event(te):
            # унаследованное дело регистрации заменяет своё «Зарегистрироваться» (§3.1)
            await participation.cancel_own_registration(s, part, now)
        # I9: галочки по общим правилам — и у завершённых (этап «после итогов»), и R38
        await participation.sync_states(s, part, now)
    await s.flush()


async def _write_children(s: AsyncSession, h: Hackathon, d: HackathonDraft) -> None:
    """Создаёт связанные сущности черновика для нового (или очищенного) хака. Событие со
    словом «регистрац» без своей `action_url` получает `registration_url` хака."""
    for i, ld in enumerate(d.links):
        s.add(HackLink(hackathon_id=h.id, label=ld.label, url=ld.url, sort=i))
    for i, cd in enumerate(d.cases):
        s.add(
            Case(
                hackathon_id=h.id,
                title=cd.title,
                description=cd.description or "",
                track=cd.track or "",
                prize=cd.prize or "",
                sort=i,
            )
        )
    for i, sd in enumerate(d.stages):
        st = Stage(
            hackathon_id=h.id,
            title=sd.title,
            starts_on=_date(sd.starts_on),
            ends_on=_date(sd.ends_on),
            is_post_results=sd.is_post_results,
            sort=i,
        )
        s.add(st)
        await s.flush()
        for j, ev in enumerate(sd.events):
            be = _new_event(h.id, st.id, ev, j)
            if (
                not be.action_url
                and h.registration_url
                and registration.is_registration_title(be.title)
            ):
                be.action_url = h.registration_url  # кнопка «Перейти ↗» ведёт на регистрацию
            s.add(be)
    await s.flush()


def normalize_url(url: str) -> str:
    """Нижний регистр схемы и хоста, без `www.`, без `utm_*`, фрагмента и хвостового `/`.

    `"https://www.Hacks-AI.ru/events/1/?utm_source=tg#reg"` → `"https://hacks-ai.ru/events/1"`.
    Прочие параметры запроса сохраняются в исходном порядке.
    """
    parts = urlsplit(url.strip())
    host = (parts.hostname or "").lower()
    if host.startswith("www."):
        host = host[4:]
    netloc = host if parts.port is None else f"{host}:{parts.port}"
    query = urlencode(
        [
            (k, v)
            for k, v in parse_qsl(parts.query, keep_blank_values=True)
            if not k.lower().startswith("utm_")
        ]
    )
    path = parts.path.rstrip("/")
    return urlunsplit((parts.scheme.lower(), netloc, path, query, ""))


async def archived_by_url(s: AsyncSession, source_url: str) -> Hackathon | None:
    """Архивный хак с этим URL (`normalize_url`): `submit` его не примет («уже есть в
    архиве»), так что звать ИИ на разбор ссылки незачем. Кривой URL → None."""
    try:
        url = normalize_url(source_url)
    except ValueError:
        return None
    return await s.scalar(
        select(Hackathon).where(
            Hackathon.source_url == url, Hackathon.status == HackStatus.archived
        )
    )


async def submit(
    s: AsyncSession,
    actor: Actor,
    draft: HackathonDraft,
    source_url: str,
    now: datetime,
    *,
    superadmin_tg_id: int,
) -> Hackathon:
    """Любой из вайтлиста. Создаёт хак (status `review`, `submitted_by=actor`,
    `source_url=normalize_url(source_url)`) со ссылками, кейсами, этапами и базовыми
    ивентами из черновика. Нормализованный URL уже есть у хака в `review`/`pool` →
    Conflict (у `rejected` — хак переиспользуется и возвращается в `review`). Досье хака
    (`review_brief`) — в `pending` с нуля (`reset_brief`); публикацию и рассылку сделает
    генератор досье (`briefs.generate_pending`) через `publish`. `superadmin_tg_id`
    оставлен для совместимости вызовов. URL архивного хака → Conflict «Этот хакатон уже есть
    в архиве: /hackathons/{id}» (строка не переиспользуется: каскад снёс бы ивенты команд)."""
    draft = _with_stage(draft)
    _check_drafts(draft)
    url = normalize_url(source_url)
    h = await s.scalar(select(Hackathon).where(Hackathon.source_url == url).with_for_update())
    if h is not None:
        if h.status == HackStatus.archived:
            raise Conflict(f"Этот хакатон уже есть в архиве: /hackathons/{h.id}")
        if h.status != HackStatus.rejected:
            raise Conflict("Этот хакатон уже предложен или есть в пуле")
        removed = set(await s.scalars(select(Case.id).where(Case.hackathon_id == h.id)))
        await submissions.protect_cases(s, removed)
        for model in (BaseEvent, Stage, Case, HackLink):
            await s.execute(delete(model).where(model.hackathon_id == h.id))
        h.status = HackStatus.review
        h.submitted_by = actor.user_id
        h.reviewed_by = None
        _apply_fields(h, draft)
    else:
        h = Hackathon(status=HackStatus.review, submitted_by=actor.user_id, source_url=url)
        _apply_fields(h, draft)
        try:
            async with s.begin_nested():  # savepoint: сессия остаётся рабочей
                s.add(h)
                await s.flush()
        except IntegrityError as e:
            raise Conflict("Этот хакатон уже предложен или есть в пуле") from e
    await s.flush()
    await _write_children(s, h, draft)
    await reset_brief(s, h.id, now)
    return h


async def reset_brief(
    s: AsyncSession, hack_id: int, now: datetime, *, renotify: bool = True
) -> None:
    """Досье хака — в `pending` (`attempts=0`, `error=''`); строки нет — создаётся.
    `generation` растёт: начатая до сброса генерация отбросит свой результат.
    `renotify` (новая подача): ещё и `notified_at=None`, `created_at=now` (отсчёт
    страховки), прежние `data`/`duplicates`/`source_updated_at` стираются. Без
    `renotify` (пересборка) — уведомление повторно не уйдёт, старое досье остаётся."""
    fresh = {
        "notified_at": None,
        "created_at": now,
        "data": None,
        "duplicates": [],
        "source_updated_at": None,
    }
    reset = {"status": BriefStatus.pending, "attempts": 0, "error": "", "updated_at": now}
    stmt = insert(ReviewBrief).values(hackathon_id=hack_id, generation=0, **reset, **fresh)
    stmt = stmt.on_conflict_do_update(
        index_elements=[ReviewBrief.hackathon_id],
        set_={
            **reset,
            **(fresh if renotify else {}),
            "generation": ReviewBrief.generation + 1,
        },
    )
    await s.execute(stmt)


async def publish(
    s: AsyncSession,
    hack_id: int,
    now: datetime,
    *,
    brief: BriefText | None = None,
    superadmin_tg_id: int | None = None,
) -> bool:
    """Хак из `review` — в `pool` и анонс всем: каждому активному пользователю с tg_id
    `hack_announce` (dedup `hack:{hack.id}:{user.id}`, через `_enqueue_unique` — повторная
    публикация после снятия рассылается снова). Кнопки «Берём» — по командам, где получатель
    капитан; копии суперадмина (`superadmin_tg_id`) — ещё «Снять с каталога». Автор в шапке —
    `display_name` подавшего, у хака из ленты (`FeedItem.hackathon_id`) — без имени.
    Хак берётся под FOR UPDATE: не в `review` (уже опубликован, отклонён, нет) → False,
    ничего не шлётся — так гонка «суперадмин одобрил ↔ досье дописалось» даёт одну рассылку.
    True — опубликован этим вызовом. Регистрация уже закрыта (эффективный дедлайн < now) —
    хак сразу в `archived`, ничего не шлётся, False. Нет настоящей ссылки на регистрацию
    (`registration.has_registration`: пусто или агрегатор) — хак остаётся в `review`,
    ничего не шлётся, False (суперадмину пишет `briefs`)."""
    h = await s.get(Hackathon, hack_id, with_for_update=True, populate_existing=True)
    if h is None or h.status != HackStatus.review:
        return False
    dl = (await registration.deadlines(s, [h]))[h.id]
    if registration.is_closed(dl.at if dl else None, now):
        h.status = HackStatus.archived
        # смена статуса не делает досье устаревшим: при возврате из архива (`update`)
        # анонс уйдёт с ним (`briefs.stored_brief` сверяет `updated_at`)
        h.updated_at = Hackathon.updated_at
        await s.flush()
        await s.refresh(h, ["updated_at"])
        log.info("хак %s: регистрация закрыта — в архив без анонса", h.id)
        return False
    if not registration.has_registration(h.registration_url):
        log.info(
            "хак %s: нет ссылки на регистрацию (%r) — остаётся на ревью", h.id, h.registration_url
        )
        return False
    h.status = HackStatus.pool
    await s.flush()
    await _announce_all(s, h, now, brief=brief, superadmin_tg_id=superadmin_tg_id)
    return True


async def _announce_all(
    s: AsyncSession,
    h: Hackathon,
    now: datetime,
    *,
    brief: BriefText | None,
    superadmin_tg_id: int | None,
) -> None:
    """Анонс хака всем (см. `publish`)."""
    submitter: str | None = None
    from_feed = await s.scalar(select(FeedItem.id).where(FeedItem.hackathon_id == h.id).limit(1))
    if from_feed is None:
        author = await s.get(User, h.submitted_by)
        submitter = author.display_name if author is not None else None
    users = await s.scalars(
        select(User).where(User.is_active.is_(True), User.tg_id.is_not(None)).order_by(User.id)
    )
    for u in list(users):
        captain_of = await teams.captain_teams(s, u.id)
        msg = hack_announce(
            h.id,
            h.title,
            submitter,
            source_url=h.source_url,
            brief=brief,
            captain_teams=[(t.id, t.name) for t in captain_of],
            has_team=bool(await teams.teams_of(s, u.id)),
            can_unpublish=superadmin_tg_id is not None and u.tg_id == superadmin_tg_id,
        )
        await _enqueue_unique(s, f"hack:{h.id}:{u.id}", u.tg_id, msg_to_payload(msg), now)


async def _announced(s: AsyncSession, hack_id: int) -> bool:
    """Хак уже анонсировали: в outbox (не чистится) есть `hack:{id}:…`, кроме погашенных
    (`skipped`: хак ушёл в архив, пока анонс ждал конца тихих часов, — его никто не получил).
    `notified_at` досье не годится — у старых хаков досье нет, ручное одобрение его не ставит."""
    row = await s.scalar(
        select(Outbox.id)
        .where(
            Outbox.dedup_key.like(f"hack:{hack_id}:%"),
            Outbox.status != OutboxStatus.skipped,
        )
        .limit(1)
    )
    return row is not None


async def archive_expired(s: AsyncSession, now: datetime) -> int:
    """Шаг воркера: `pool` → `archived` у хаков с эффективным дедлайном < now. Кандидаты
    ищутся без блокировки; FOR UPDATE SKIP LOCKED берутся только они (весь каталог раз в
    минуту не блокируется; занятые правкой/снятием — в следующий тик), дедлайны
    пересчитываются после блокировки; меняются только строки, ещё стоящие в `pool`. Без
    сообщений: ждущие анонсы `hack:` гасит `reminders.staleness`. Число заархивированных."""
    pool_hacks = list(await s.scalars(select(Hackathon).where(Hackathon.status == HackStatus.pool)))
    pre = await registration.deadlines(s, pool_hacks)
    due = [
        h.id
        for h in pool_hacks
        if registration.is_closed(dl.at if (dl := pre[h.id]) else None, now)
    ]
    if not due:
        return 0
    hacks = list(
        await s.scalars(
            select(Hackathon)
            .where(Hackathon.id.in_(due), Hackathon.status == HackStatus.pool)
            .order_by(Hackathon.id)
            .with_for_update(skip_locked=True)
            .execution_options(populate_existing=True)
        )
    )
    if not hacks:
        return 0
    dls = await registration.deadlines(s, hacks)
    gone: list[int] = []
    for h in hacks:
        dl = dls[h.id]
        if h.status == HackStatus.pool and registration.is_closed(dl.at if dl else None, now):
            h.status = HackStatus.archived
            gone.append(h.id)
    if gone:
        await s.flush()
        log.info("в архив (регистрация закрыта): %s", gone)
    return len(gone)


async def archive(s: AsyncSession, actor: Actor, hack_id: int) -> bool:
    """Только суперадмин: хак из `pool`/`review` — в `archived` без сообщений (прошлый
    выпуск, событие завершилось, это не хакатон). Как у `archive_expired`: участия, ивенты
    команд и напоминания не трогаются, ждущие анонсы гасит `reminders.staleness`. Хака
    нет → NotFound; уже в архиве или отклонён → False."""
    _require_superadmin(actor)
    h = await s.get(Hackathon, hack_id, with_for_update=True, populate_existing=True)
    if h is None:
        raise NotFound("Хакатон не найден")
    if h.status not in (HackStatus.pool, HackStatus.review):
        return False
    h.status = HackStatus.archived
    h.updated_at = Hackathon.updated_at  # не правка: досье остаётся свежим (см. `publish`)
    await s.flush()
    await s.refresh(h, ["updated_at"])
    log.info("хак %s: в архив вручную", h.id)
    return True


async def correct_registration(
    s: AsyncSession,
    actor: Actor,
    hack_id: int,
    now: datetime,
    *,
    registration_url: str,
    registration_closes_at: str | None,
    starts_on: str | None,
    ends_on: str | None,
) -> Hackathon:
    """Только суперадмин: точечная правка регистрации и дат хака (ссылка, дедлайн — строка
    черновика `ГГГГ-ММ-ДД[TЧЧ:ММ]` МСК или None, начало и конец). Ссылка должна быть
    настоящей (`registration.has_registration`), иначе Invalid. Ивенты со словом
    «регистрац», чья кнопка вела на прежнюю ссылку хака или на агрегатор, получают новую —
    и непереопределённые ивенты команд с той же старой ссылкой. Хак в `pool` остаётся в
    `pool` (прошедший дедлайн уведёт его в архив тик `archive_expired`); архивный с будущим
    дедлайном возвращается в `pool`, как после `update` (анонс — только если его не было)."""
    _require_superadmin(actor)
    h = await s.get(Hackathon, hack_id, with_for_update=True, populate_existing=True)
    if h is None:
        raise NotFound("Хакатон не найден")
    if not registration.has_registration(registration_url):
        raise Invalid(NO_REGISTRATION_TEXT)
    starts, ends = _date(starts_on), _date(ends_on)
    if starts and ends and ends < starts:
        raise Invalid("Конец хакатона раньше начала")
    closes = _dt(registration_closes_at)
    old_url = h.registration_url
    h.registration_url = registration_url
    h.registration_closes_at = closes
    h.starts_on, h.ends_on = starts, ends
    h.updated_at = now
    events = await s.scalars(select(BaseEvent).where(BaseEvent.hackathon_id == h.id))
    for be in list(events):
        old = be.action_url
        if not registration.is_registration_title(be.title) or old == registration_url:
            continue
        if old and (old == old_url or registration.is_aggregator(old)):
            be.action_url = registration_url
            await s.execute(
                sql_update(TeamEvent)
                .where(
                    TeamEvent.base_event_id == be.id,
                    TeamEvent.overridden.is_(False),
                    TeamEvent.action_url == old,
                )
                .values(action_url=registration_url)
            )
    await s.flush()
    if h.status == HackStatus.archived:
        await _unarchive(s, h, now, ai=None, superadmin_tg_id=None)
    return h


async def review(s: AsyncSession, actor: Actor, hack_id: int, approve: bool, now: datetime) -> None:
    """Только суперадмин (иначе Forbidden), хака нет → NotFound.
    - `review` + approve — публикация: `reviewed_by=actor`, дальше `publish` с готовым
      досье, если оно есть (`briefs.stored_brief`; копия суперадмина — с кнопкой снятия);
      `review_result` автору не шлётся — он получает анонс. Без настоящей ссылки на
      регистрацию (`registration.has_registration`) — Conflict: сначала правка хака.
    - `review` + reject, а также `pool`/`archived` + reject (снятие с каталога) —
      `rejected`, `reviewed_by=actor`, автору (если есть tg_id)
      `review_result(hack.title, False)`, dedup_key `review-result:{hack.id}`. Хак в
      `pool`/`archived`, который уже взяла хоть одна команда, снять нельзя — Conflict
      (иначе повторная подача URL каскадом снесёт ивенты команд).
    - всё прочее (в т.ч. approve хака в `pool`) — Conflict «Хакатон уже рассмотрен»."""
    _require_superadmin(actor)
    h = await s.get(Hackathon, hack_id, with_for_update=True, populate_existing=True)
    if h is None:
        raise NotFound("Хакатон не найден")
    if h.status == HackStatus.review and approve:
        if not registration.has_registration(h.registration_url):
            raise Conflict(NO_REGISTRATION_TEXT)
        # briefs импортирует pool — импорт здесь, чтобы не было цикла
        from hackit.domain import briefs

        # досье — до правки хака: flush сдвинет `updated_at`, и досье сочлось бы устаревшим
        brief = await briefs.stored_brief(s, h, now)
        h.reviewed_by = actor.user_id
        # не правка хака: досье остаётся свежим, если `publish` уведёт хак в архив
        # (при возврате из архива анонс уйдёт с досье)
        h.updated_at = Hackathon.updated_at
        await s.flush()
        sa = await s.get(User, actor.user_id)
        sa_tg_id = sa.tg_id if sa is not None else None
        await publish(s, h.id, now, brief=brief, superadmin_tg_id=sa_tg_id)
        return
    if approve or h.status not in (HackStatus.review, HackStatus.pool, HackStatus.archived):
        raise Conflict("Хакатон уже рассмотрен")
    if h.status in (HackStatus.pool, HackStatus.archived):
        taken = await s.scalar(
            select(Participation.id).where(Participation.hackathon_id == h.id).limit(1)
        )
        if taken is not None:
            raise Conflict("Команды уже взяли этот хакатон")
    h.status = HackStatus.rejected
    h.reviewed_by = actor.user_id
    await s.flush()
    author = await s.get(User, h.submitted_by)
    if author is not None and author.tg_id is not None:
        await _enqueue_unique(
            s,
            f"review-result:{h.id}",
            author.tg_id,
            msg_to_payload(review_result(h.title, False)),
            now,
        )


def _require_superadmin(actor: Actor) -> None:
    if not actor.is_superadmin:
        raise Forbidden("Только суперадмин")


def _own(items: list, ids: list[int | None], what: str) -> dict:
    by_id = {x.id: x for x in items}
    seen: set[int] = set()
    for i in ids:
        if i is None:
            continue
        if i not in by_id or i in seen:
            raise Invalid(f"Неизвестный или повторный id ({what}): {i}")
        seen.add(i)
    return by_id


async def update(
    s: AsyncSession,
    actor: Actor,
    hack_id: int,
    draft: HackathonDraft,
    now: datetime,
    *,
    superadmin_tg_id: int | None = None,
) -> Hackathon:
    """Только суперадмин. Поля хака — из черновика. Этапы/кейсы/события сопоставляются
    по `id` черновика: с `id` — обновляются, без `id` — создаются, отсутствующие —
    удаляются (Task 10). Изменённые даты базового ивента → `update_event_dates`.
    Новый базовый ивент копируется в TeamEvent каждого участия этого хака
    (`base_event_id`, этап, название, тип, даты, ссылка, sort; `overridden=False`), после
    чего галочки участия синхронизируются (`participation.sync_states`: participating и
    finished на этапе «после итогов», ответственный по умолчанию — R38). Смена типа
    базового ивента переносится в непереопределённые ивенты команд с пересчётом галочек.
    Черновик без этапов получает «Основной этап».

    Удаление: TeamEvent без `overridden` удаляется вместе с базовым, переопределённые
    остаются своими ивентами команды (`base_event_id=None`); при удалении этапа
    оставшиеся его ивенты команд переезжают на первый из оставшихся этапов.

    Архивный хак, у которого после правки дедлайн не прошёл, возвращается в `pool`; если
    его ещё не анонсировали (`_announced`) — анонс всем (с досье, если оно было готово до
    правки, — факты в нём уже по правке; копия суперадмина `superadmin_tg_id` — с кнопкой
    снятия) и `notified_at=now`. Иначе тихо."""
    _require_superadmin(actor)
    h = await s.get(Hackathon, hack_id, with_for_update=True)
    if h is None:
        raise NotFound("Хакатон не найден")
    draft = _with_stage(draft)
    ai: BriefAI | None = None
    if h.status == HackStatus.archived:
        # briefs импортирует pool — импорт здесь, чтобы не было цикла
        from hackit.domain import briefs

        # свежесть досье — до правки: `updated_at = now` ниже сделал бы его устаревшим;
        # текст — после правки (`_unarchive`), иначе в анонсе старый, закрытый дедлайн
        ai = await briefs.fresh_ai(s, h)

    stages = list(await s.scalars(select(Stage).where(Stage.hackathon_id == h.id)))
    events = list(await s.scalars(select(BaseEvent).where(BaseEvent.hackathon_id == h.id)))
    cases = list(await s.scalars(select(Case).where(Case.hackathon_id == h.id)))
    stage_by_id = _own(stages, [sd.id for sd in draft.stages], "этап")
    event_by_id = _own(events, [e.id for sd in draft.stages for e in sd.events], "ивент")
    case_by_id = _own(cases, [cd.id for cd in draft.cases], "кейс")
    kept_cases = {cd.id for cd in draft.cases if cd.id is not None}
    await submissions.protect_cases(s, {c.id for c in cases} - kept_cases)
    _check_drafts(draft)  # проверяем даты до любых изменений
    _apply_fields(h, draft)
    # Явно: правка только этапов/ивентов/кейсов тоже меняет updated_at — по нему
    # генератор досье (domain.briefs) видит, что досье устарело.
    h.updated_at = now

    # ссылки пересоздаются целиком
    await s.execute(delete(HackLink).where(HackLink.hackathon_id == h.id))
    for i, ld in enumerate(draft.links):
        s.add(HackLink(hackathon_id=h.id, label=ld.label, url=ld.url, sort=i))

    # кейсы
    for i, cd in enumerate(draft.cases):
        fields = {
            "title": cd.title,
            "description": cd.description or "",
            "track": cd.track or "",
            "prize": cd.prize or "",
            "sort": i,
        }
        if cd.id is None:
            s.add(Case(hackathon_id=h.id, **fields))
        else:
            for k, v in fields.items():
                setattr(case_by_id[cd.id], k, v)
    for c in cases:
        if c.id not in kept_cases:
            await s.delete(c)

    # этапы
    draft_stage: list[Stage] = []
    for i, sd in enumerate(draft.stages):
        if sd.id is None:
            st = Stage(hackathon_id=h.id)
            s.add(st)
        else:
            st = stage_by_id[sd.id]
        st.title, st.sort, st.is_post_results = sd.title, i, sd.is_post_results
        st.starts_on, st.ends_on = _date(sd.starts_on), _date(sd.ends_on)
        draft_stage.append(st)
    await s.flush()

    # удаляемые ивенты: TeamEvent без overridden — вместе с базовым, остальные отвязываются
    kept_events = {e.id for sd in draft.stages for e in sd.events if e.id is not None}
    gone = [e.id for e in events if e.id not in kept_events]
    if gone:
        await s.execute(
            delete(TeamEvent).where(
                TeamEvent.base_event_id.in_(gone), TeamEvent.overridden.is_(False)
            )
        )
        await s.execute(
            sql_update(TeamEvent)
            .where(TeamEvent.base_event_id.in_(gone))
            .values(base_event_id=None)
        )
        await s.execute(delete(BaseEvent).where(BaseEvent.id.in_(gone)))

    # ивенты: обновление / создание
    changed: list[tuple[BaseEvent, datetime | None]] = []
    created: list[BaseEvent] = []
    kind_changed = False
    for st, sd in zip(draft_stage, draft.stages, strict=True):
        for j, ev in enumerate(sd.events):
            if ev.id is None:
                be = _new_event(h.id, st.id, ev, j)
                s.add(be)
                created.append(be)
                continue
            be = event_by_id[ev.id]
            old_opens, old_due = be.opens_at, be.due_at
            kind_changed = kind_changed or be.kind != ev.kind
            be.title, be.kind, be.action_url = ev.title, ev.kind, ev.action_url
            be.stage_id, be.sort = st.id, j
            be.opens_at, be.due_at = _dt(ev.opens_at), _dt(ev.due_at)
            await s.flush()
            await s.execute(
                sql_update(TeamEvent)
                .where(
                    TeamEvent.base_event_id == be.id,
                    TeamEvent.overridden.is_(False),
                    TeamEvent.cancelled_at.is_(None),
                )
                .values(
                    title=ev.title, kind=ev.kind, action_url=ev.action_url, stage_id=st.id, sort=j
                )
            )
            if (old_opens, old_due) != (be.opens_at, be.due_at):
                changed.append((be, old_due))
    # удаляемые этапы — после переноса уцелевших ивентов (FK stage→base_event CASCADE)
    gone_stages = [st for st in stages if st.id not in {x.id for x in draft_stage}]
    if gone_stages:
        ids = [st.id for st in gone_stages]
        if draft_stage:
            await s.execute(
                sql_update(TeamEvent)
                .where(TeamEvent.stage_id.in_(ids))
                .values(stage_id=draft_stage[0].id)
            )
        for st in gone_stages:
            await s.delete(st)
        await s.flush()

    await s.flush()
    for be, old_due in changed:
        await _propagate(s, h, be, old_due, now)
    for be in created:
        await _copy_to_participations(s, h.id, be, now)
    if kind_changed:  # I5d: тип ивента сменился — галочки пересчитываются
        parts = select(Participation).where(Participation.hackathon_id == h.id)
        for part in list(await s.scalars(parts)):
            await participation.sync_states(s, part, now)
    await s.flush()
    if h.status == HackStatus.archived:
        await _unarchive(s, h, now, ai=ai, superadmin_tg_id=superadmin_tg_id)
    return h


async def _unarchive(
    s: AsyncSession,
    h: Hackathon,
    now: datetime,
    *,
    ai: BriefAI | None,
    superadmin_tg_id: int | None,
) -> None:
    """Архивный хак после правки: дедлайн не прошёл и есть ссылка на регистрацию → `pool`
    (+ анонс, если его не было; `ai` — ответ ИИ досье, свежего до правки)."""
    dl = (await registration.deadlines(s, [h]))[h.id]
    if registration.is_closed(dl.at if dl else None, now):
        return
    if not registration.has_registration(h.registration_url):
        log.info("хак %s: без ссылки на регистрацию из архива не возвращается", h.id)
        return
    h.status = HackStatus.pool
    await s.flush()
    log.info("хак %s: возвращён из архива", h.id)
    if await _announced(s, h.id):
        return
    brief: BriefText | None = None
    if ai is not None:
        from hackit.domain import briefs  # цикл импортов, см. `update`

        brief = await briefs.current_text(s, h, ai, now)
    await _announce_all(s, h, now, brief=brief, superadmin_tg_id=superadmin_tg_id)
    b = await s.get(ReviewBrief, h.id)
    if b is not None:
        b.notified_at = now
        await s.flush()


async def update_event_dates(
    s: AsyncSession,
    actor: Actor,
    base_event_id: int,
    opens_at: datetime | None,
    due_at: datetime | None,
    now: datetime,
) -> None:
    """Только суперадмин. Ставит базовому ивенту ровно эти даты (None = снять) и
    распространяет их по командам (см. docstring модуля)."""
    _require_superadmin(actor)
    be = await s.get(BaseEvent, base_event_id, with_for_update=True)
    if be is None:
        raise NotFound("Ивент не найден")
    participation.check_window(opens_at, due_at)
    h = await s.get(Hackathon, be.hackathon_id)
    assert h is not None
    old_due = be.due_at
    be.opens_at, be.due_at = opens_at, due_at
    await s.flush()
    await _propagate(s, h, be, old_due, now)


def _deadline_key(pair: tuple[Hackathon, Deadline | None]) -> tuple:
    h, dl = pair
    return (dl is None, dl.at if dl else None, h.starts_on is None, h.starts_on, h.id)


def _archive_key(pair: tuple[Hackathon, Deadline | None]) -> tuple:
    h, dl = pair
    return (dl is None, -dl.at.timestamp() if dl else 0.0, -h.id)


async def list_pool(
    s: AsyncSession, actor: Actor, status: HackStatus = HackStatus.pool
) -> list[tuple[Hackathon, Deadline | None]]:
    """Хаки в статусе `status` с эффективным дедлайном регистрации. `pool` (и
    `review`/`rejected`) — по дедлайну ↑ (без дедлайна в конце), затем `starts_on` ↑ (null
    в конце), id; `archived` — по дедлайну ↓, не больше `ARCHIVE_LIST_LIMIT`.
    `pool`/`archived` — всем, `review`/`rejected` — только суперадмину (иначе Forbidden)."""
    if status not in (HackStatus.pool, HackStatus.archived):
        _require_superadmin(actor)
    hacks = list(await s.scalars(select(Hackathon).where(Hackathon.status == status)))
    dls = await registration.deadlines(s, hacks)
    pairs = [(h, dls[h.id]) for h in hacks]
    if status == HackStatus.archived:
        return sorted(pairs, key=_archive_key)[:ARCHIVE_LIST_LIMIT]
    return sorted(pairs, key=_deadline_key)


async def get(s: AsyncSession, actor: Actor, hack_id: int) -> Hackathon:
    """Хак по id (NotFound). `pool` и `archived` видят все (архивный хак остаётся у команд,
    которые его взяли); `review`/`rejected` — суперадмин и автор, остальным — Forbidden."""
    h = await s.get(Hackathon, hack_id)
    if h is None:
        raise NotFound("Хакатон не найден")
    public = h.status in (HackStatus.pool, HackStatus.archived)
    if not public and not actor.is_superadmin and h.submitted_by != actor.user_id:
        raise Forbidden("Хакатон не опубликован")
    return h
