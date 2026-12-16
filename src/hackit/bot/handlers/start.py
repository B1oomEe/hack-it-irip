from aiogram import F, Router
from aiogram.filters import Command, CommandObject
from aiogram.types import Message
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.bot.keyboards import miniapp
from hackit.config import Settings
from hackit.domain import people


def build_router() -> Router:
    router = Router(name="start")

    @router.message(Command("start"), F.chat.type == "private")
    async def on_start(
        message: Message, command: CommandObject, session: AsyncSession, settings: Settings
    ) -> None:
        u = message.from_user
        if u is None:
            return
        user = await people.start(
            session,
            tg_id=u.id,
            username=u.username,
            first_name=u.first_name,
            token=command.args or None,
            superadmin_tg_id=settings.superadmin_tg_id,
            now=clock.now(),
            open_registration=settings.open_registration,
        )
        if user is None:
            await message.answer("Доступ закрыт")
            return
        await message.answer(
            f"Привет, {user.display_name}! Хакатоны, команды и дедлайны — в мини-приложении.",
            reply_markup=miniapp(settings.public_base_url),
        )

    return router
