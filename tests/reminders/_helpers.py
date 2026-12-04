"""Общие помощники тестов напоминаний (планировщик, проверка устаревания)."""

from datetime import datetime

from sqlalchemy import delete, select, update

from hackit.db.models import ActionState, TeamEvent
from hackit.domain import participation
from hackit.domain.types import EventKind, PartStatus
from tests.factories import actor, make_pool_hack, make_team, make_user
from tests.helpers import msk

T0 = msk(2026, 11, 1, 15, 0)  # переход в «участвуем»
DUE = msk(2026, 11, 10, 23, 59)
CHAT = -100_500


def _personal(title="Регистрация", **kw):
    return {
        "title": title,
        "kind": EventKind.personal,
        "due_at": DUE,
        "action_url": "https://x.ru/reg",
        **kw,
    }


async def _setup(s, events, *, members=(), chat_id=None, stages=None, participate=True):
    """Капитан «Рома» + members; хак с одним этапом events (или своими stages);
    take -> participating в T0. ActionState.created_at прибиваем к T0: server_default
    now() — реальные часы, тест не должен от них зависеть."""
    cap = await make_user(s, display_name="Рома")
    team = await make_team(s, cap, members)
    team.chat_id = chat_id
    hack = await make_pool_hack(
        s, stages=stages or [{"title": "Отбор", "events": events}], title="Цифровой прорыв"
    )
    part = await participation.take(s, actor(cap), team.id, hack.id, T0)
    if participate:
        await participation.set_status(s, actor(cap), part.id, PartStatus.participating, T0)
        # своё «Зарегистрироваться» (Task 39a, у хака без ивента регистрации) — мимо: тесты
        # планировщика считают напоминания по своим ивентам
        await s.execute(
            delete(TeamEvent).where(
                TeamEvent.participation_id == part.id, TeamEvent.system == "reg"
            )
        )
        await _pin_created(s, T0)
    return cap, team, part


async def _pin_created(s, at):
    await s.execute(update(ActionState).values(created_at=at))


async def _event(s, part, title) -> TeamEvent:
    return await s.scalar(
        select(TeamEvent).where(TeamEvent.participation_id == part.id, TeamEvent.title == title)
    )


async def _state(s, te, user) -> ActionState | None:
    return await s.scalar(
        select(ActionState).where(
            ActionState.team_event_id == te.id, ActionState.user_id == user.id
        )
    )


def _slot(row, parts: int = 2) -> datetime:
    """Время слота из dedup_key (последний сегмент — isoformat, в нём есть ':')."""
    return datetime.fromisoformat(row.dedup_key.split(":", parts)[parts])
