from aiogram import Router
from aiogram.types import PollAnswer
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.posts import publish


def build_router() -> Router:
    router = Router(name="polls")

    @router.poll_answer()
    async def on_poll_answer(answer: PollAnswer, session: AsyncSession) -> None:
        if answer.user is None:
            return
        await publish.record_vote(session, answer.poll_id, answer.user.id, list(answer.option_ids))

    return router
