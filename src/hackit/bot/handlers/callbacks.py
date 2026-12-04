"""Кнопки под сообщениями бота: mark / inv / rev / prop / ovr / bind / take."""

from aiogram import F, Router
from aiogram.types import CallbackQuery, InlineKeyboardMarkup, Message
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.bot.callbacks import parse
from hackit.config import Settings
from hackit.db.models import Hackathon, Team, TeamEvent
from hackit.domain import actions, participation, people, pool, proposals, teams
from hackit.domain.errors import Forbidden
from hackit.domain.types import Actor, HackStatus
from hackit.notify import messages


async def _finish(cb: CallbackQuery, text: str) -> None:
    """Ответ на нажатие и (если возможно) правка исходного сообщения без кнопок:
    исходный текст (о чём речь) остаётся, решение дописывается ниже."""
    await cb.answer(text)
    if isinstance(cb.message, Message):
        original = cb.message.text or ""
        await cb.message.edit_text(f"{original}\n\n{text}" if original else text, reply_markup=None)


async def _finish_one(cb: CallbackQuery, text: str) -> None:
    """Как `_finish`, но снимается только нажатая кнопка: остальные (например,
    «Берём» за другие команды того же капитана) остаются рабочими."""
    await cb.answer(text)
    if isinstance(cb.message, Message):
        original = cb.message.text or ""
        markup = cb.message.reply_markup
        rows = [
            [btn for btn in row if btn.callback_data != cb.data]
            for row in (markup.inline_keyboard if markup else [])
        ]
        rows = [row for row in rows if row]
        await cb.message.edit_text(
            f"{original}\n\n{text}" if original else text,
            reply_markup=InlineKeyboardMarkup(inline_keyboard=rows) if rows else None,
        )


def build_router() -> Router:
    router = Router(name="callbacks")

    @router.callback_query(F.data.regexp(r"^(mark|inv|rev|prop|ovr|bind|take):"))
    async def on_callback(cb: CallbackQuery, session: AsyncSession, settings: Settings) -> None:
        data = parse(cb.data or "")
        actor: Actor | None = await people.actor_for(
            session, cb.from_user.id, settings.superadmin_tg_id
        )
        if actor is None:
            await cb.answer("Доступ закрыт", show_alert=True)
            return
        now = clock.now()
        cid = data.id
        if cid is None:
            await cb.answer("Нельзя", show_alert=True)
            return

        if data.action == "mark":
            if data.arg == "done":
                state = await actions.mark_done(session, actor, cid, now)
                te = await session.get(TeamEvent, state.team_event_id)
                msg = messages.reminder_done(te.title if te else "")
                await cb.answer("Готово")
                if isinstance(cb.message, Message):
                    await cb.message.edit_text(msg.text, reply_markup=None)
            elif data.arg == "snooze":
                until = await actions.snooze(session, actor, cid, now)
                await cb.answer(f"Напомню в {clock.to_msk(until):%H:%M}")
            else:
                await cb.answer("Нельзя", show_alert=True)
        elif data.action == "inv":
            accept = data.arg == "acc"
            await teams.answer_invitation(
                session,
                actor,
                cid,
                accept,
                now=now,
                miniapp_url=teams.deeds_url(settings.public_base_url),
            )
            await _finish(cb, "Приглашение принято ✅" if accept else "Приглашение отклонено")
        elif data.action == "rev":
            approve = data.arg == "ok"
            await pool.review(session, actor, cid, approve, now)
            hack = await session.get(Hackathon, cid)
            title = f" «{hack.title}»" if hack is not None else ""
            if not approve:
                verdict = "Отклонено 🚫"
            elif hack is not None and hack.status == HackStatus.archived:
                verdict = "Регистрация закрыта — хак в архиве"  # publish увёл в архив
            else:
                verdict = "Опубликовано ✅"
            await _finish(cb, verdict + title)
        elif data.action == "prop":
            accept = data.arg == "ok"
            await proposals.decide(session, actor, cid, accept, now)
            await _finish(cb, "Предложение принято ✅" if accept else "Предложение отклонено")
        elif data.action == "ovr":
            take = data.arg == "take"
            await participation.resolve_override(session, actor, cid, take)
            await _finish(cb, "Взяли новый срок" if take else "Оставили ваш срок")
        elif data.action == "bind":
            if not isinstance(cb.message, Message) or cb.message.chat.type not in (
                "group",
                "supergroup",
            ):
                raise Forbidden("Команду нужно отправить в группе команды")
            await teams.bind_chat(session, actor, cid, cb.message.chat.id)
            await _finish(cb, "Чат привязан к команде")
        elif data.action == "take":
            # take:{team_id}:{hack_id} — капитан закрепляет хак из анонса за командой
            if not (data.arg.isascii() and data.arg.isdigit()):
                await cb.answer("Нельзя", show_alert=True)
                return
            team_id = int(data.arg)
            await participation.take(session, actor, team_id, cid, now)
            team = await session.get(Team, team_id)
            await _finish_one(cb, f"✅ Закреплено за «{team.name}»")

    return router
