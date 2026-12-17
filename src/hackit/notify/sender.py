"""Отправитель outbox: Sender-протокол, реализация на aiogram и `drain`.

Транзакции `drain`: каждое сообщение — своя короткая транзакция. Берём по одной строке
(`claim_due(limit=1)` держит `FOR UPDATE SKIP LOCKED` до коммита, поэтому параллельный
drain не отправит то же сообщение), шлём, помечаем результат и делаем `s.commit()`.
Так сбой одного сообщения не откатывает `sent` у других, а блокировка строки живёт только
пока она обрабатывается. Вызывающий должен отдавать сессию без чужой незакоммиченной работы:
`drain` коммитит её вместе с первым сообщением.
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from typing import Protocol

from aiogram import Bot
from aiogram.exceptions import (
    TelegramBadRequest,
    TelegramForbiddenError,
    TelegramMigrateToChat,
    TelegramRetryAfter,
)
from aiogram.types import (
    BufferedInputFile,
    InlineKeyboardButton,
    InlineKeyboardMarkup,
    WebAppInfo,
)
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.clock import MSK, is_quiet, to_msk
from hackit.db.models import Outbox, PostDraft, User
from hackit.domain import teams
from hackit.domain.types import OutboxStatus
from hackit.notify import outbox
from hackit.notify.messages import Button, Msg, payload_to_msg
from hackit.posts.publish import post_failed, record_poll
from hackit.reminders.staleness import is_stale

StaleCheck = Callable[[AsyncSession, Outbox, datetime], Awaitable[str | None]]

log = logging.getLogger(__name__)

PAUSE_SECONDS = 0.04
QUIET_END_HOUR = 9
DEPENDENCY_WAIT = timedelta(minutes=1)


class Blocked(Exception):
    """Пользователь заблокировал бота / чат не найден (403, chat not found) — повтор бесполезен."""


class ChatMigrated(Exception):
    """Группа стала супергруппой: писать нужно в `new_chat_id`."""

    def __init__(self, new_chat_id: int):
        super().__init__(f"chat migrated to {new_chat_id}")
        self.new_chat_id = new_chat_id


_TG_ERRORS = (TelegramForbiddenError, TelegramRetryAfter, TelegramBadRequest, TelegramMigrateToChat)


class PhotoRejected(Exception):
    """Telegram не принял картинку по URL (webp, большая, хотлинк-защита и т. п.)."""


# Ошибки Telegram, после которых картинку по URL нет смысла повторять (R39)
_PHOTO_URL_ERRORS = (
    "wrong file type",
    "failed to get http url content",
    "web page content",
    "too big",
    "image_process_failed",
    "photo_invalid_dimensions",
    "wrong remote file",
)


class RetryAfter(Exception):
    def __init__(self, seconds: int):
        super().__init__(f"retry after {seconds}s")
        self.seconds = seconds


class Sender(Protocol):
    async def send_message(self, chat_id: int, msg: Msg) -> int: ...

    async def send_photo(
        self, chat_id: int, photo: str | bytes, caption: str, buttons: list[list[Button]] | None
    ) -> int: ...

    async def send_poll(
        self, chat_id: int, question: str, options: list[str], allows_multiple: bool
    ) -> tuple[int, str]: ...

    async def edit(self, chat_id: int, message_id: int, msg: Msg) -> None: ...


def _markup(buttons: list[list[Button]] | None) -> InlineKeyboardMarkup | None:
    if not buttons:
        return None
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [
                InlineKeyboardButton(
                    text=b.text,
                    callback_data=b.callback_data,
                    url=b.url,
                    web_app=WebAppInfo(url=b.web_app_url) if b.web_app_url else None,
                )
                for b in r
            ]
            for r in buttons
        ]
    )


class TelegramSender:
    def __init__(self, bot: Bot):
        self._bot = bot

    @staticmethod
    def _map(e: Exception) -> Exception:
        if isinstance(e, TelegramForbiddenError):
            return Blocked(str(e))
        if isinstance(e, TelegramRetryAfter):
            return RetryAfter(int(e.retry_after))
        if isinstance(e, TelegramMigrateToChat):
            return ChatMigrated(int(e.migrate_to_chat_id))
        if isinstance(e, TelegramBadRequest) and "chat not found" in str(e).lower():
            return Blocked(str(e))
        return e

    async def send_message(self, chat_id: int, msg: Msg) -> int:
        try:
            m = await self._bot.send_message(chat_id, msg.text, reply_markup=_markup(msg.buttons))
        except _TG_ERRORS as e:
            raise self._map(e) from e
        return m.message_id

    async def send_photo(
        self, chat_id: int, photo: str | bytes, caption: str, buttons: list[list[Button]] | None
    ) -> int:
        file = BufferedInputFile(photo, "image.png") if isinstance(photo, bytes) else photo
        try:
            m = await self._bot.send_photo(
                chat_id, file, caption=caption, reply_markup=_markup(buttons)
            )
        except _TG_ERRORS as e:
            text = str(e).lower()
            if (
                isinstance(photo, str)
                and isinstance(e, TelegramBadRequest)
                and any(marker in text for marker in _PHOTO_URL_ERRORS)
            ):
                raise PhotoRejected(str(e)) from e
            raise self._map(e) from e
        return m.message_id

    async def send_poll(
        self, chat_id: int, question: str, options: list[str], allows_multiple: bool
    ) -> tuple[int, str]:
        try:
            m = await self._bot.send_poll(
                chat_id,
                question,
                options,  # type: ignore[arg-type]
                is_anonymous=False,
                allows_multiple_answers=allows_multiple,
            )
        except _TG_ERRORS as e:
            raise self._map(e) from e
        assert m.poll is not None
        return m.message_id, m.poll.id

    async def edit(self, chat_id: int, message_id: int, msg: Msg) -> None:
        try:
            await self._bot.edit_message_text(
                msg.text, chat_id=chat_id, message_id=message_id, reply_markup=_markup(msg.buttons)
            )
        except _TG_ERRORS as e:
            raise self._map(e) from e


def next_quiet_end(now: datetime) -> datetime:
    """Ближайшие 09:00 МСК после `now` (в тихие часы)."""
    local = to_msk(now)
    end = local.replace(hour=QUIET_END_HOUR, minute=0, second=0, microsecond=0, tzinfo=MSK)
    if end <= local:
        end += timedelta(days=1)
    return end


async def _deliver(s: AsyncSession, sender: Sender, row: Outbox, warnings: list[str]) -> int | None:
    """Отправляет строку, возвращает tg_message_id."""
    p = row.payload
    match row.method:
        case "message":
            return await sender.send_message(row.chat_id, payload_to_msg(p))
        case "photo":
            buttons = payload_to_msg({"text": "", "buttons": p.get("buttons")}).buttons
            if p.get("post_draft_id") is not None:
                draft = await s.get(PostDraft, p["post_draft_id"])
                if draft is None or not draft.image_bytes:
                    raise ValueError(f"нет картинки у черновика {p['post_draft_id']}")
                photo: str | bytes = bytes(draft.image_bytes)
            else:
                photo = p["photo_url"]
            try:
                return await sender.send_photo(row.chat_id, photo, p.get("caption", ""), buttons)
            except PhotoRejected as e:
                # R39: баннер по ссылке не принят — один раз шлём тот же текст без картинки
                log.warning("outbox %s: картинка не принята (%s), шлём текстом", row.id, e)
                warnings.append(f"photo fallback: {e}")
                return await sender.send_message(row.chat_id, Msg(p.get("caption", ""), buttons))
        case "poll":
            options = p["options"]
            case_ids = p.get("option_case_ids") or [None] * len(options)
            message_id, poll_id = await sender.send_poll(
                row.chat_id, p["question"], options, p.get("allows_multiple_answers", False)
            )
            try:
                # savepoint: сбой БД откатывает только запись опроса, а не всю транзакцию
                async with s.begin_nested():
                    await record_poll(
                        s,
                        poll_id,
                        message_id,
                        p["part_id"],
                        p["kind"],
                        [
                            {"label": o, "case_id": c}
                            for o, c in zip(options, case_ids, strict=True)
                        ],
                    )
            except Exception as e:  # опрос уже в чате: повторная отправка создаст дубль
                log.exception("record_poll failed for outbox %s", row.id)
                warnings.append(f"record_poll failed: {e!r}")
            return message_id
        case "edit":
            await sender.edit(row.chat_id, p["message_id"], payload_to_msg(p))
            return p["message_id"]
    raise ValueError(f"неизвестный method {row.method}")


_WAIT = "__wait__"


async def _migrate(s: AsyncSession, row: Outbox, new_chat_id: int) -> None:
    """Команды с этим чатом и ждущие строки outbox переезжают на новый id чата."""
    old = row.chat_id
    log.info("чат %s стал супергруппой %s", old, new_chat_id)
    await teams.migrate_chat(s, old, new_chat_id)
    await s.execute(
        update(Outbox)
        .where(Outbox.chat_id == old, Outbox.status == OutboxStatus.pending)
        .values(chat_id=new_chat_id)
    )
    row.chat_id = new_chat_id


async def _recipient_inactive(s: AsyncSession, row: Outbox) -> str | None:
    """Личка деактивированному (§5: не получает сообщений) — `user_inactive`.
    Любая строка, чей chat_id — tg_id неактивного пользователя (moved:, inv:, review-result: …)."""
    inactive = await s.scalar(
        select(User.id).where(User.tg_id == row.chat_id, User.is_active.is_(False))
    )
    return None if inactive is None else "user_inactive"


async def _dependency(s: AsyncSession, row: Outbox, now: datetime) -> str | None:
    """R39: строка с `payload["after"]` (опрос после поста) ждёт, пока зависимость в
    очереди (`send_after = now + 1 мин`, вернёт `_WAIT`), и пропускается
    (`dependency_failed`), если зависимость не отправилась навсегда."""
    dep = row.payload.get("after") if isinstance(row.payload, dict) else None
    if not dep:
        return None
    status = await s.scalar(select(Outbox.status).where(Outbox.dedup_key == dep))
    if status == OutboxStatus.pending:
        row.send_after = now + DEPENDENCY_WAIT
        return _WAIT
    if status in (OutboxStatus.failed, OutboxStatus.skipped):
        return "dependency_failed"
    return None


async def _on_failed(s: AsyncSession, row: Outbox, reason: str, now: datetime) -> None:
    """Строка ушла в `failed` насовсем: о сорванном посте сообщаем капитану (R39)."""
    if row.status != OutboxStatus.failed:
        return
    prefix, _, ref = row.dedup_key.partition(":")
    if prefix == "post" and ref.isascii() and ref.isdigit():
        await post_failed(s, int(ref), reason, now)


async def drain(
    s: AsyncSession,
    sender: Sender,
    now: datetime,
    stale_check: StaleCheck | None = is_stale,
    *,
    should_stop: Callable[[], bool] | None = None,
    on_retry_after: Callable[[], None] | None = None,
) -> int:
    """Отправляет due-строки outbox. Возвращает число отправленных. Коммитит по сообщению.

    Доставка at-least-once: сбой между отправкой в Telegram и коммитом `sent` приведёт
    к повторной отправке при следующем drain.
    `stale_check(s, row, now)` перед отправкой: вернул причину -> строка `skipped` с этой
    причиной, не отправляется (по умолчанию — проверка напоминаний, R31). Проверка упала
    -> строка `failed` навсегда с текстом ошибки, очередь идёт дальше (R35).
    `should_stop()` проверяется перед каждой строкой: True -> выходим, остаток очереди
    ждёт следующего запуска (остановка воркера по SIGTERM).
    `on_retry_after` сообщает воркеру, что до следующего тика пачку продолжать нельзя.
    R39: строка с `payload["after"]` ждёт свою зависимость (см. `_dependency`); пост,
    упавший навсегда, порождает DM капитану `postfail:{draft_id}`; баннер, не принятый
    Telegram, один раз заменяется текстом.
    """
    if is_quiet(now):
        until = next_quiet_end(now)
        while rows := await outbox.claim_due(s, now):
            for r in rows:
                r.send_after = until
            await s.commit()
        return 0

    sent = 0
    while not (should_stop is not None and should_stop()) and (
        rows := await outbox.claim_due(s, now, limit=1)
    ):
        row = rows[0]
        row_id = row.id
        warnings: list[str] = []
        try:
            reason = None
            if stale_check is not None:
                # savepoint: ошибка БД в проверке не ломает транзакцию с захваченной строкой
                async with s.begin_nested():
                    reason = await stale_check(s, row, now)
        except Exception as e:  # сломанная проверка не должна держать очередь (R35)
            log.exception("stale check failed for outbox %s", row_id)
            await outbox.mark_failed(s, row_id, f"stale check: {e!r}", permanent=True, now=now)
            await s.commit()
            continue
        if reason is None:
            reason = await _recipient_inactive(s, row)
        if reason is None:
            reason = await _dependency(s, row, now)
        if reason == _WAIT:
            await s.commit()
            continue
        if reason is not None:
            await outbox.mark_skipped(s, row_id, reason)
            await s.commit()
            continue
        try:
            try:
                tg_id = await _deliver(s, sender, row, warnings)
            except ChatMigrated as e:  # группа → супергруппа: переезжаем и пробуем ещё раз
                await _migrate(s, row, e.new_chat_id)
                tg_id = await _deliver(s, sender, row, warnings)
        except RetryAfter as e:
            row.send_after = now + timedelta(seconds=e.seconds)
            await s.commit()
            if on_retry_after is not None:
                on_retry_after()
            break
        except Blocked as e:
            await outbox.mark_failed(s, row_id, str(e), permanent=True, now=now)
            await _on_failed(
                s, row, "бот не может писать в этот чат (его удалили или чат закрыт)", now
            )
        except Exception as e:
            log.warning("outbox %s failed: %r", row_id, e)
            await outbox.mark_failed(s, row_id, repr(e), permanent=False, now=now)
            await _on_failed(s, row, f"Telegram не принял сообщение ({str(e)[:200]})", now)
        else:
            await outbox.mark_sent(s, row_id, tg_id, now)
            sent += 1
            if warnings:
                await s.execute(
                    update(Outbox).where(Outbox.id == row_id).values(last_error="; ".join(warnings))
                )
        await s.commit()
        await asyncio.sleep(PAUSE_SECONDS)
    return sent
