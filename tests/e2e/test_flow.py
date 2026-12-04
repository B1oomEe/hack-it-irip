"""Сквозной сценарий: хак из заявки в пул → участие → напоминание → «сделал» → тишина.

Всё идёт через входы процессов: HTTP API и вебхук бота (web_main), тик воркера
(worker_main.tick) с FakeSender. Часы фиксированы (`hackit.clock.now`); от реальных
часов ничего не зависит (`ActionState.created_at` — доменное `now`).
"""

from sqlalchemy import select

from hackit import clock
from hackit.ai.fake import FakeLLM
from hackit.db.models import Hackathon, Outbox, Participation
from hackit.domain.types import BriefAI, HackStatus, OutboxStatus
from hackit.worker_main import tick
from tests.e2e.conftest import SUPERADMIN_TG_ID, FakeClock, FakeSender, tma
from tests.factories import make_team, make_user
from tests.helpers import msk

T_SUBMIT = msk(2026, 11, 2, 15, 0)
T0 = msk(2026, 11, 3, 10, 0)  # капитан ставит «участвуем»
# «Подать заявку на регистрацию» — до 5 ноября (без времени → 23:59);
# слоты сводки: 12:00 накануне и due − 3ч
SUMMARY_SLOTS = [msk(2026, 11, 4, 12, 0), msk(2026, 11, 5, 20, 59)]
TEAM_CHAT = -100_777

DRAFT = {
    "title": "Цифровой прорыв 2026",
    "starts_on": "2026-11-03",
    "ends_on": "2026-11-06",
    "registration_url": "https://example.com/register",
    "stages": [
        {
            "title": "Отбор",
            "events": [
                {
                    # слово «регистрац» — личное дело регистрации хака, своё
                    # «Зарегистрироваться на хакатон» участию не заводится (Task 39a)
                    "title": "Подать заявку на регистрацию",
                    "kind": "personal",
                    "due_at": "2026-11-05",
                    "action_url": "https://example.com/apply",
                }
            ],
        }
    ],
}


def _buttons(msg) -> list[str]:
    return [b.callback_data for row in msg.buttons or [] for b in row if b.callback_data]


async def test_pool_to_reminder_to_done(
    session, sessionmaker, client, telegram, tg_session, monkeypatch
):
    fake_clock = FakeClock(T_SUBMIT)
    monkeypatch.setattr(clock, "now", fake_clock)
    sender = FakeSender()

    # суперадмин неявно в вайтлисте: запускает бота через вебхук
    await telegram.message(SUPERADMIN_TG_ID, "/start")
    assert tg_session.texts[-1].startswith("Привет")
    captain = await make_user(session, display_name="Рома")
    member = await make_user(session, display_name="Вася")
    team = await make_team(session, captain, [member])
    team.chat_id = TEAM_CHAT
    await session.flush()

    # 1. участник подаёт хак через API → тик собирает досье, хак сразу в пуле, анонс всем
    r = await client.post(
        "/api/hackathons",
        json={"draft": DRAFT, "source_url": "https://example.com/hack-2026"},
        headers=tma(member.tg_id, T_SUBMIT),
    )
    assert r.status_code == 200, r.text
    hack_id = r.json()["id"]
    # тот же тик собирает досье ИИ, публикует хак и рассылает анонс всем
    llm = FakeLLM([BriefAI(summary="Про ИИ.", audience="ML", verdict="take", verdict_reason="Да")])
    await tick(sessionmaker, sender, T_SUBMIT, llm=llm, superadmin_tg_id=SUPERADMIN_TG_ID)
    hack = await session.get(Hackathon, hack_id, populate_existing=True)
    assert hack.status == HackStatus.pool
    by_chat = dict(sender.messages)
    assert set(by_chat) == {SUPERADMIN_TG_ID, captain.tg_id, member.tg_id}
    assert "🧭 ИИ: Брать — Да" in by_chat[member.tg_id].text
    assert _buttons(by_chat[member.tg_id]) == []
    take = _buttons(by_chat[captain.tg_id])[0]
    assert take == f"take:{team.id}:{hack_id}"

    # 2. капитан жмёт «Берём» — хак закреплён за командой
    fake_clock.at = T0
    await telegram.press(captain.tg_id, take)
    part_id = await session.scalar(
        select(Participation.id).where(Participation.hackathon_id == hack_id)
    )
    assert part_id is not None

    # 3. капитан ставит «участвуем»
    r = await client.post(
        f"/api/participations/{part_id}/status",
        json={"status": "participating"},
        headers=tma(captain.tg_id, T0),
    )
    assert r.status_code == 200, r.text

    # 4. тик воркера: каждому из состава — напоминание с кнопками
    sender.messages.clear()
    await tick(sessionmaker, sender, T0)
    reminders = {
        chat: msg
        for chat, msg in sender.messages
        if any(d.startswith("mark:") for d in _buttons(msg))
    }
    assert set(reminders) == {captain.tg_id, member.tg_id}
    for msg in reminders.values():
        assert "Подать заявку" in msg.text
        assert {d.rsplit(":", 1)[0] for d in _buttons(msg)} == {"mark:done", "mark:snooze"}
    # в чат команды — только анонс «участвуем», без кнопок «сделал»
    assert [_buttons(m) for c, m in sender.messages if c == TEAM_CHAT] == [[]]

    # 5. оба жмут «✅ Сделал»
    fake_clock.at = T0.replace(minute=10)
    for tg_id, msg in reminders.items():
        done = next(d for d in _buttons(msg) if d.startswith("mark:done:"))
        await telegram.press(tg_id, done)
    assert sum(t.startswith("✅ Сделано: Подать заявку") for t in tg_session.texts) == 2

    # 6. следующие тики (в т. ч. в слоты сводки) ничего не шлют: все отметились
    sender.messages.clear()
    for at in [T0.replace(hour=12), *SUMMARY_SLOTS]:
        fake_clock.at = at
        await tick(sessionmaker, sender, at)
    assert sender.messages == []
    assert await session.scalar(select(Outbox).where(Outbox.dedup_key.startswith("sum:"))) is None
    pending = await session.scalars(select(Outbox).where(Outbox.status == OutboxStatus.pending))
    assert list(pending) == []
