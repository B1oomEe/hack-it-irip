"""/add <url> → импорт, проверка дублей, добавление в каталог."""

import httpx
from aiogram import F, Router
from aiogram.filters import Command, CommandObject
from aiogram.fsm.context import FSMContext
from aiogram.types import CallbackQuery, Message
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.ai.provider import AIError
from hackit.bot.callbacks import build
from hackit.bot.keyboards import rows
from hackit.config import Settings
from hackit.db.models import Hackathon
from hackit.domain import people, pool, registration
from hackit.domain.types import HackathonDraft
from hackit.importer import dedup, extract


def build_router() -> Router:
    router = Router(name="addhack")

    @router.message(Command("add"), F.chat.type == "private")
    async def on_add(
        message: Message,
        command: CommandObject,
        state: FSMContext,
        session: AsyncSession,
        settings: Settings,
        get_llm,
    ) -> None:
        if message.from_user is None:
            return
        actor = await people.actor_for(session, message.from_user.id, settings.superadmin_tg_id)
        if actor is None:
            await message.answer("Доступ закрыт")
            return
        url = (command.args or "").strip()
        if not url.startswith(("http://", "https://")):
            await message.answer("Использование: /add <ссылка на страницу хакатона>")
            return
        archived = await pool.archived_by_url(session, url)
        if archived is not None:
            # подачу всё равно отклонит `pool.submit` — не тратим разбор страницы и ИИ
            await message.answer(f"Этот хакатон уже есть в архиве: «{archived.title}»")
            return
        llm = get_llm()
        try:
            draft = await extract.extract(url, llm)
            dup_ids = await dedup.find_duplicates(session, draft, url, llm)
        except (extract.ExtractError, AIError, httpx.HTTPError):
            await message.answer("Не удалось разобрать страницу")
            return
        if dup_ids:
            titles = list(
                await session.scalars(select(Hackathon.title).where(Hackathon.id.in_(dup_ids)))
            )
            await message.answer("Уже есть: " + ", ".join(f"«{t}»" for t in titles))
            return
        await state.update_data(add_url=url, add_draft=draft.model_dump(mode="json"))
        lines = [
            f"Нашёл: «{draft.title}»",
            f"Даты: {draft.starts_on} — {draft.ends_on}",
            f"Этапов: {len(draft.stages)}, кейсов: {len(draft.cases)}",
        ]
        if registration.is_closed(registration.draft_deadline(draft), clock.now()):
            # подачу не блокируем: ИИ мог ошибиться с датой, а хак просто уйдёт в архив
            lines.append("Регистрация, похоже, уже закрыта — хак сразу уйдёт в архив")
        summary = "\n".join([*lines, "", "Добавить в каталог? Как соберу досье — разошлю всем."])
        await message.answer(
            summary, reply_markup=rows([("Да", build("add", "yes")), ("Нет", build("add", "no"))])
        )

    @router.callback_query(F.data.in_({"add:yes", "add:no"}))
    async def on_confirm(
        cb: CallbackQuery, state: FSMContext, session: AsyncSession, settings: Settings
    ) -> None:
        data = await state.get_data()
        await state.clear()
        if cb.data == "add:no":
            await cb.answer("Ок, отменено")
            return
        if "add_draft" not in data:  # черновик потерян (перезапуск бота)
            await cb.answer("Начните заново: отправьте /add <ссылка>", show_alert=True)
            return
        actor = await people.actor_for(session, cb.from_user.id, settings.superadmin_tg_id)
        if actor is None:
            await cb.answer("Доступ закрыт", show_alert=True)
            return
        await pool.submit(
            session,
            actor,
            HackathonDraft.model_validate(data["add_draft"]),
            data["add_url"],
            clock.now(),
            superadmin_tg_id=settings.superadmin_tg_id,
        )
        await cb.answer("Добавлено")
        if isinstance(cb.message, Message):
            await cb.message.edit_text(
                "Добавлено ✅ Как соберу досье — разошлю всем.", reply_markup=None
            )

    return router
