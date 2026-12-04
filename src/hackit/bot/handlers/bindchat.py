import re

from aiogram import F, Router
from aiogram.filters import Command, CommandObject, CommandStart
from aiogram.types import Message
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.bot.callbacks import build
from hackit.bot.keyboards import rows
from hackit.config import Settings
from hackit.db.models import Team
from hackit.domain import people, teams
from hackit.domain.errors import Forbidden, NotFound

# до 9 цифр: team.id — int4, более длинный (подделанный) id уронил бы запрос DataError
_BIND_ARG = re.compile(rf"{re.escape(teams.BIND_PREFIX)}(\d{{1,9}})")


def build_router() -> Router:
    router = Router(name="bindchat")

    @router.message(Command("bindchat"))
    async def on_bindchat(message: Message, session: AsyncSession, settings: Settings) -> None:
        if message.from_user is None:
            return
        actor = await people.actor_for(session, message.from_user.id, settings.superadmin_tg_id)
        if actor is None:
            return  # чужим бот в группе не отвечает
        if message.chat.type not in ("group", "supergroup"):
            await message.answer("Команду нужно отправить в группе команды")
            return
        captain_of = await teams.captain_teams(session, actor.user_id)
        if not captain_of:
            await message.answer("Только капитан команды")
            return
        if len(captain_of) == 1:
            team = captain_of[0]
            await teams.bind_chat(session, actor, team.id, message.chat.id)
            await message.answer(f"Чат привязан к команде «{team.name}»")
            return
        await message.answer(
            "Какую команду привязать к этому чату?",
            reply_markup=rows(*[[(t.name, build("bind", id=t.id))] for t in captain_of]),
        )

    @router.message(CommandStart(deep_link=True), F.chat.type.in_({"group", "supergroup"}))
    async def on_start_bind(
        message: Message, command: CommandObject, session: AsyncSession, settings: Settings
    ) -> None:
        """`/start bind-<team_id>`: бот добавлен в группу по ссылке `teams.bind_link`
        (кнопка «Добавить бота в чат» в мини-аппе) — привязать этот чат к команде."""
        m = _BIND_ARG.fullmatch(command.args or "")
        if m is None or message.from_user is None:
            return  # чужой deep link — не наш
        actor = await people.actor_for(session, message.from_user.id, settings.superadmin_tg_id)
        if actor is None:
            return  # чужим бот в группе не отвечает, как в /bindchat
        team_id = int(m.group(1))
        try:
            await teams.bind_chat(session, actor, team_id, message.chat.id)
        except Forbidden:
            await message.answer("Привязать чат может только капитан команды")
            return
        except NotFound:
            return  # команды нет (удалили или ссылка подделана) — молчим
        team = await session.get(Team, team_id)  # есть: bind_chat её только что нашёл
        await message.answer(f"Чат привязан к команде «{team.name}»")

    @router.message(F.migrate_to_chat_id)
    async def on_migrate(message: Message, session: AsyncSession) -> None:
        """Группа стала супергруппой — привязка команды переезжает на новый id."""
        if message.migrate_to_chat_id is not None:
            await teams.migrate_chat(session, message.chat.id, message.migrate_to_chat_id)

    return router
