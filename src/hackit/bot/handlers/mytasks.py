from aiogram import F, Router
from aiogram.filters import Command
from aiogram.types import Message
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.bot.keyboards import msg_markup
from hackit.config import Settings
from hackit.domain import actions, people
from hackit.notify import messages


def build_router() -> Router:
    router = Router(name="mytasks")

    @router.message(Command("my"), F.chat.type == "private")
    async def on_my(message: Message, session: AsyncSession, settings: Settings) -> None:
        if message.from_user is None:
            return
        actor = await people.actor_for(session, message.from_user.id, settings.superadmin_tg_id)
        if actor is None:
            await message.answer("Доступ закрыт")
            return
        items = await actions.my_actions(session, actor, clock.now())
        if not items:
            await message.answer("Открытых дел нет 🎉")
            return
        for a in items:
            msg = messages.reminder(
                a.team_name, a.hack_title, a.event_title, a.due_at, a.action_url, a.state_id
            )
            await message.answer(msg.text, reply_markup=msg_markup(msg))

    return router
