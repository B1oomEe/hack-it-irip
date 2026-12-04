"""R31b: перед отправкой напоминания из outbox проверяем, не устарело ли оно."""

import pytest
from sqlalchemy import delete

from hackit.db.models import RosterEntry
from hackit.domain import participation, pool
from hackit.domain.types import EventKind, HackStatus, OutboxStatus, PartStatus
from hackit.notify import outbox, sender
from hackit.notify.sender import drain
from hackit.reminders.planner import plan_actions, plan_milestones, plan_summaries
from hackit.reminders.staleness import is_stale
from tests.factories import actor, make_pool_hack, make_user
from tests.helpers import msk, outbox_rows
from tests.reminders._helpers import (
    CHAT,
    DUE,
    T0,
    _event,
    _personal,
    _pin_created,
    _setup,
    _state,
)


class FakeSender:
    def __init__(self):
        self.calls: list[tuple] = []

    async def send_message(self, chat_id, msg):
        self.calls.append((chat_id, msg.text))
        return 100 + len(self.calls)


@pytest.fixture(autouse=True)
def _no_pause(monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)


async def test_fresh_reminder_is_sent(session):
    s = session
    cap, _, _ = await _setup(s, [_personal()])
    assert await plan_actions(s, T0) == 1
    fake = FakeSender()
    assert await drain(s, fake, T0) == 1
    assert [c[0] for c in fake.calls] == [cap.tg_id]


async def test_quiet_deferred_hour_before_after_deadline_skipped(session):
    # due 11-10 23:59 -> hour_before 22:59 поставлен, но до 23:00 не ушёл; drain в тихие
    # часы переносит его на 09:00 следующего дня — дедлайн уже прошёл -> skipped.
    s = session
    await _setup(s, [_personal()])
    assert await plan_actions(s, msk(2026, 11, 10, 22, 59)) == 1
    fake = FakeSender()
    assert await drain(s, fake, msk(2026, 11, 10, 23, 0)) == 0
    (row,) = await outbox_rows(s, "rem:")
    assert row.status == OutboxStatus.pending and row.send_after == msk(2026, 11, 11, 9, 0)
    assert await drain(s, fake, msk(2026, 11, 11, 9, 0)) == 0
    assert fake.calls == []
    (row,) = await outbox_rows(s, "rem:")
    assert row.status == OutboxStatus.skipped and row.last_error == "deadline_passed"


async def test_done_between_enqueue_and_send_skipped(session):
    s = session
    cap, _, part = await _setup(s, [_personal()])
    assert await plan_actions(s, T0) == 1
    st = await _state(s, await _event(s, part, "Регистрация"), cap)
    st.done_at = T0
    await s.flush()
    fake = FakeSender()
    assert await drain(s, fake, T0) == 0
    assert fake.calls == []
    (row,) = await outbox_rows(s, "rem:")
    assert row.status == OutboxStatus.skipped and row.last_error == "done"


async def test_reminder_reasons(session):
    s = session
    vasya = await make_user(s, display_name="Вася")
    petya = await make_user(s, display_name="Петя")
    cap, _, part = await _setup(
        s, [_personal("Регистрация"), _personal("Анкета")], members=[vasya, petya]
    )
    assert await plan_actions(s, T0) == 6
    reg = await _event(s, part, "Регистрация")
    form = await _event(s, part, "Анкета")
    form.cancelled_at = T0
    vasya.is_active = False
    await s.execute(
        delete(RosterEntry).where(
            RosterEntry.participation_id == part.id, RosterEntry.user_id == petya.id
        )
    )
    await s.flush()
    rows = {r.dedup_key.split(":")[1]: r for r in await outbox_rows(s, "rem:")}

    async def reason(ev, user):
        return await is_stale(s, rows[str((await _state(s, ev, user)).id)], T0)

    assert await reason(reg, cap) is None
    assert await reason(form, cap) == "cancelled"
    assert await reason(reg, vasya) == "user_inactive"
    assert await reason(reg, petya) == "not_on_roster"
    # галочку удалили (например, ивент удалён)
    gone = await _state(s, reg, cap)
    row = rows[str(gone.id)]
    await s.delete(gone)
    await s.flush()
    assert await is_stale(s, row, T0) == "state_gone"


async def test_milestone_and_summary_rows_stale(session):
    s = session
    vasya = await make_user(s, display_name="Вася")
    at = msk(2026, 11, 10, 15, 0)
    ms = {"title": "Защита", "kind": EventKind.milestone, "opens_at": at, "due_at": at}
    _, _, part = await _setup(s, [_personal(), ms], members=[vasya], chat_id=CHAT)
    assert await plan_milestones(s, msk(2026, 11, 10, 14, 0)) == 2
    assert await plan_summaries(s, msk(2026, 11, 9, 12, 0)) == 1
    (ms_row, _) = await outbox_rows(s, "ms:")
    (sum_row,) = await outbox_rows(s, "sum:")
    assert await is_stale(s, ms_row, msk(2026, 11, 10, 14, 0)) is None
    assert await is_stale(s, ms_row, at) == "milestone_passed"
    assert await is_stale(s, sum_row, msk(2026, 11, 9, 12, 0)) is None
    assert await is_stale(s, sum_row, DUE) == "deadline_passed"
    (await _event(s, part, "Защита")).cancelled_at = T0
    (await _event(s, part, "Регистрация")).cancelled_at = T0
    await s.flush()
    assert await is_stale(s, ms_row, msk(2026, 11, 10, 14, 0)) == "cancelled"
    assert await is_stale(s, sum_row, msk(2026, 11, 9, 12, 0)) == "cancelled"


async def test_other_rows_not_checked(session):
    s = session
    await outbox.enqueue(
        s, dedup_key="part:1", chat_id=1, method="message", payload={"text": "x"}, send_after=T0
    )
    (row,) = await outbox_rows(s, "part:")
    assert await is_stale(s, row, T0) is None
    fake = FakeSender()
    assert await drain(s, fake, T0) == 1


async def test_drain_without_stale_check_sends(session):
    s = session
    cap, _, part = await _setup(s, [_personal()])
    assert await plan_actions(s, T0) == 1
    (await _state(s, await _event(s, part, "Регистрация"), cap)).done_at = T0
    await s.flush()
    assert await drain(s, FakeSender(), T0, stale_check=None) == 1


# --- R35: статус участия, ответственный, получатель вехи, разбор id, падающая проверка ---


async def test_reminder_stale_when_participation_not_live(session):
    s = session
    cap, _, part = await _setup(s, [_personal()])
    assert await plan_actions(s, T0) == 1
    (row,) = await outbox_rows(s, "rem:")
    assert await is_stale(s, row, T0) is None
    # finished на этапе без is_post_results — уже не живой ивент
    part.status = PartStatus.finished
    await s.flush()
    assert await is_stale(s, row, T0) == "not_participating"
    part.status = PartStatus.declined
    await s.flush()
    assert await is_stale(s, row, T0) == "not_participating"


async def test_reminder_alive_on_finished_post_results_stage(session):
    s = session
    stages = [{"title": "Итоги", "is_post_results": True, "events": [_personal()]}]
    _, _, part = await _setup(s, [], stages=stages)
    assert await plan_actions(s, T0) == 1
    (row,) = await outbox_rows(s, "rem:")
    part.status = PartStatus.finished
    await s.flush()
    assert await is_stale(s, row, T0) is None


async def test_team_reminder_stale_when_not_assignee(session):
    s = session
    vasya = await make_user(s, display_name="Вася")
    cap, _, part = await _setup(s, [_personal("Питч", kind=EventKind.team)], members=[vasya])
    te = await _event(s, part, "Питч")
    await participation.update_team_event(s, actor(cap), te.id, assignee_id=cap.id)
    await _pin_created(s, T0)
    assert await plan_actions(s, T0) == 1
    (row,) = await outbox_rows(s, "rem:")
    assert await is_stale(s, row, T0) is None
    # ответственного сменили в обход синхронизации — старая галочка не должна звенеть
    te.assignee_id = vasya.id
    await s.flush()
    assert await is_stale(s, row, T0) == "not_assignee"


async def test_milestone_row_stale_for_inactive_or_off_roster_recipient(session):
    s = session
    vasya = await make_user(s, display_name="Вася")
    petya = await make_user(s, display_name="Петя")
    at = msk(2026, 11, 10, 15, 0)
    ms = {"title": "Защита", "kind": EventKind.milestone, "opens_at": at, "due_at": at}
    cap, _, part = await _setup(s, [ms], members=[vasya, petya])
    now = msk(2026, 11, 10, 14, 0)
    assert await plan_milestones(s, now) == 3
    rows = {int(r.dedup_key.split(":")[2]): r for r in await outbox_rows(s, "ms:")}
    vasya.is_active = False
    await s.execute(
        delete(RosterEntry).where(
            RosterEntry.participation_id == part.id, RosterEntry.user_id == petya.id
        )
    )
    await s.flush()
    assert await is_stale(s, rows[cap.id], now) is None
    assert await is_stale(s, rows[vasya.id], now) == "user_inactive"
    assert await is_stale(s, rows[petya.id], now) == "not_on_roster"


@pytest.mark.parametrize("key", ["rem:²:x", "ms:١:1:x", "sum:1²:x", "ms:1:²:x"])
async def test_non_ascii_digit_ids_not_checked(session, key):
    s = session
    await outbox.enqueue(
        s, dedup_key=key, chat_id=1, method="message", payload={"text": "x"}, send_after=T0
    )
    (row,) = await outbox_rows(s, key)
    assert await is_stale(s, row, T0) is None


async def test_raising_stale_check_fails_row_permanently_and_drain_continues(session):
    s = session
    for key in ("bad:1", "good:1"):
        await outbox.enqueue(
            s, dedup_key=key, chat_id=1, method="message", payload={"text": key}, send_after=T0
        )

    async def check(_s, row, _now):
        if row.dedup_key == "bad:1":
            raise RuntimeError("boom")
        return None

    fake = FakeSender()
    assert await drain(s, fake, T0, stale_check=check) == 1
    assert fake.calls == [(1, "good:1")]
    bad, good = await outbox_rows(s, "bad:1"), await outbox_rows(s, "good:1")
    assert bad[0].status == OutboxStatus.failed and "boom" in bad[0].last_error
    assert good[0].status == OutboxStatus.sent


async def test_milestone_and_summary_rows_stale_when_participation_not_live(session):
    s = session
    at = msk(2026, 11, 10, 15, 0)
    ms = {"title": "Защита", "kind": EventKind.milestone, "opens_at": at, "due_at": at}
    _, _, part = await _setup(s, [_personal(), ms], chat_id=CHAT)
    assert await plan_milestones(s, msk(2026, 11, 10, 14, 0)) == 1
    assert await plan_summaries(s, msk(2026, 11, 9, 12, 0)) == 1
    (ms_row,) = await outbox_rows(s, "ms:")
    (sum_row,) = await outbox_rows(s, "sum:")
    part.status = PartStatus.declined
    await s.flush()
    assert await is_stale(s, ms_row, msk(2026, 11, 10, 14, 0)) == "not_participating"
    assert await is_stale(s, sum_row, msk(2026, 11, 9, 12, 0)) == "not_participating"


async def test_hack_announce_skipped_after_unpublish(session):
    h = await make_pool_hack(session, stages=[], status=HackStatus.review)
    await pool.publish(session, h.id, T0)
    (row,) = await outbox_rows(session, f"hack:{h.id}:")
    assert await is_stale(session, row, T0) is None
    h.status = HackStatus.rejected
    await session.flush()
    assert await is_stale(session, row, T0) == "hack_gone"


async def test_hack_announce_skipped_after_archive(session):
    """Хак ушёл в архив (`archive_expired`), пока анонс ждал утра, — анонс не уходит."""
    h = await make_pool_hack(session, stages=[], status=HackStatus.review)
    await pool.publish(session, h.id, T0)
    (row,) = await outbox_rows(session, f"hack:{h.id}:")
    h.status = HackStatus.archived
    await session.flush()
    assert await is_stale(session, row, T0) == "hack_gone"
