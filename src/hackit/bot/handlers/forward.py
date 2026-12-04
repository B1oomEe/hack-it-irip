"""Личное сообщение без команды → ссылка или заметка в участие (FSM)."""

from aiogram import F, Router
from aiogram.fsm.context import FSMContext
from aiogram.types import CallbackQuery, Message, MessageEntity
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.bot.callbacks import build, parse
from hackit.bot.keyboards import rows
from hackit.config import Settings
from hackit.domain import notes, participation, people
from hackit.domain.types import NoteKind


def extract_urls(text: str, entities: list[MessageEntity] | None) -> list[str]:
    """URL из entities (url / text_link) и, если их нет, из слов текста."""
    urls: list[str] = []
    for e in entities or []:
        if e.type == "url":
            urls.append(e.extract_from(text))
        elif e.type == "text_link" and e.url:
            urls.append(e.url)
    if not urls:
        urls = [w for w in text.split() if w.startswith(("http://", "https://"))]
    return list(dict.fromkeys(urls))


def build_router() -> Router:
    router = Router(name="forward")

    @router.message(F.chat.type == "private", F.text | F.caption, ~F.text.startswith("/"))
    async def on_message(
        message: Message, state: FSMContext, session: AsyncSession, settings: Settings
    ) -> None:
        if message.from_user is None:
            return
        actor = await people.actor_for(session, message.from_user.id, settings.superadmin_tg_id)
        if actor is None:
            await message.answer("Доступ закрыт")
            return
        text = message.text or message.caption or ""
        entities = message.entities if message.text else message.caption_entities
        parts = await participation.list_open_for_user(session, actor)
        if not parts:
            await message.answer("Сейчас вы не участвуете ни в одном хакатоне")
            return
        await state.update_data(fwd_text=text, fwd_urls=extract_urls(text, entities))
        await message.answer(
            "К какому хакатону отнести?",
            reply_markup=rows(
                *[
                    [(f"{c.hack_title} · {c.team_name}", build("fwd", "part", c.participation_id))]
                    for c in parts
                ]
            ),
        )

    @router.callback_query(F.data.startswith("fwd:part:"))
    async def on_part(cb: CallbackQuery, state: FSMContext) -> None:
        data = parse(cb.data or "")
        await state.update_data(fwd_part=data.id)
        await cb.answer()
        if isinstance(cb.message, Message):
            await cb.message.edit_text(
                "Это ссылка или заметка?",
                reply_markup=rows(
                    [
                        ("🔗 Ссылка", build("fwd", "kind:link")),
                        ("📝 Заметка", build("fwd", "kind:note")),
                    ]
                ),
            )

    @router.callback_query(F.data.startswith("fwd:kind:"))
    async def on_kind(
        cb: CallbackQuery, state: FSMContext, session: AsyncSession, settings: Settings
    ) -> None:
        data = parse(cb.data or "")
        st = await state.get_data()
        if "fwd_part" not in st or "fwd_text" not in st:
            await state.clear()
            await cb.answer("Начните заново: перешлите сообщение ещё раз", show_alert=True)
            return
        actor = await people.actor_for(session, cb.from_user.id, settings.superadmin_tg_id)
        if actor is None:
            await cb.answer("Доступ закрыт", show_alert=True)
            return
        now = clock.now()
        if data.arg == "kind:link":
            urls = st.get("fwd_urls") or []
            if not urls:
                await cb.answer("В сообщении нет ссылки", show_alert=True)
                return
            for url in urls:
                await notes.add(session, actor, st["fwd_part"], NoteKind.link, url=url, now=now)
        else:
            await notes.add(
                session, actor, st["fwd_part"], NoteKind.note, text=st["fwd_text"], now=now
            )
        await state.clear()
        await cb.answer("Сохранено")
        if isinstance(cb.message, Message):
            await cb.message.edit_text("Сохранено ✅", reply_markup=None)

    return router
