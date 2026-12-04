"""Планировщик напоминаний (Task 13): ActionState/вехи/сводки -> outbox."""

from datetime import timedelta

from sqlalchemy import delete, select

from hackit.clock import to_msk
from hackit.db.models import ActionState, RosterEntry, Stage
from hackit.domain import participation
from hackit.domain.types import EventKind, PartStatus
from hackit.reminders.planner import plan_actions, plan_milestones, plan_summaries
from tests.factories import actor, make_user
from tests.helpers import msk, outbox_rows, row_msg
from tests.reminders._helpers import (
    CHAT,
    DUE,
    T0,
    _event,
    _personal,
    _pin_created,
    _setup,
    _slot,
    _state,
)

# --- plan_actions ---


async def test_initial_reminder_enqueued_on_participation(session):
    s = session
    cap, _, part = await _setup(s, [_personal()])
    te = await _event(s, part, "Регистрация")
    st = await _state(s, te, cap)

    assert await plan_actions(s, T0) == 1
    rows = await outbox_rows(s, "rem:")
    assert len(rows) == 1
    row = rows[0]
    assert row.dedup_key.startswith(f"rem:{st.id}:")
    assert _slot(row) == T0
    assert row.chat_id == cap.tg_id and row.method == "message"
    assert row.send_after == T0
    msg = row_msg(row)
    assert "Регистрация" in msg.text and "Цифровой прорыв" in msg.text
    assert "https://x.ru/reg" in msg.text
    callbacks = [b.callback_data for r in msg.buttons for b in r]
    assert callbacks == [f"mark:done:{st.id}", f"mark:snooze:{st.id}"]
    assert st.last_slot_at == T0
    # повторный прогон через минуту — ничего нового
    assert await plan_actions(s, T0 + timedelta(minutes=1)) == 0
    assert len(await outbox_rows(s, "rem:")) == 1


async def test_nothing_before_participating(session):
    s = session
    await _setup(s, [_personal()], participate=False)
    assert await plan_actions(s, T0) == 0
    assert await outbox_rows(s, "rem:") == []


async def test_done_stops_reminders(session):
    s = session
    cap, _, part = await _setup(s, [_personal()])
    st = await _state(s, await _event(s, part, "Регистрация"), cap)
    assert await plan_actions(s, T0) == 1
    st.done_at = msk(2026, 11, 1, 18, 0)
    st.done_by = cap.id
    assert await plan_actions(s, msk(2026, 11, 2, 12, 0)) == 0
    assert await plan_actions(s, msk(2026, 11, 10, 22, 59)) == 0
    assert len(await outbox_rows(s, "rem:")) == 1


async def test_downtime_sends_only_latest(session):
    # Review Focus 3: last_slot_at = 1 ноя 15:00, воркер лежал до 5 ноя 13:00 ->
    # ровно одна запись, слот 5 ноя 12:00 (а не 2, 3, 4, 5 ноя).
    s = session
    cap, _, part = await _setup(s, [_personal()])
    st = await _state(s, await _event(s, part, "Регистрация"), cap)
    assert await plan_actions(s, T0) == 1
    assert st.last_slot_at == T0

    assert await plan_actions(s, msk(2026, 11, 5, 13, 0)) == 1
    rows = await outbox_rows(s, "rem:")
    assert len(rows) == 2
    assert _slot(rows[-1]) == msk(2026, 11, 5, 12, 0)
    assert st.last_slot_at == msk(2026, 11, 5, 12, 0)


async def test_deadline_moved_no_duplicates(session):
    # Review Focus 4 (позже): due 11-10 23:59 -> слот 11-08 19:00 (twice) отправлен;
    # дедлайн +3 дня (11-13 23:59). В тот же now ничего; новое расписание: 11-09 12:00
    # due-t = 4д11ч59м > 3 сут -> daily (по старому 11-09 были 10:00/19:00 twice).
    s = session
    cap, _, part = await _setup(s, [_personal()])
    te = await _event(s, part, "Регистрация")
    st = await _state(s, te, cap)
    assert await plan_actions(s, T0) == 1
    now1 = msk(2026, 11, 8, 19, 5)
    assert await plan_actions(s, now1) == 1
    assert _slot((await outbox_rows(s, "rem:"))[-1]) == msk(2026, 11, 8, 19, 0)

    await participation.update_team_event(s, actor(cap), te.id, due_at=DUE + timedelta(days=3))
    assert await plan_actions(s, now1) == 0
    assert await plan_actions(s, msk(2026, 11, 9, 10, 0)) == 0  # старый twice-слот исчез
    assert await plan_actions(s, msk(2026, 11, 9, 11, 59)) == 0
    assert await plan_actions(s, msk(2026, 11, 9, 12, 0)) == 1
    rows = await outbox_rows(s, "rem:")
    assert len(rows) == 3
    assert _slot(rows[-1]) == msk(2026, 11, 9, 12, 0)
    assert st.last_slot_at == msk(2026, 11, 9, 12, 0)
    assert len({r.dedup_key for r in rows}) == 3


async def test_deadline_moved_earlier_no_burst(session):
    # Review Focus 4 (раньше): due 11-20 23:59, слот 11-05 12:00 (daily) отправлен;
    # дедлайн -> 11-06 23:59. В тот же now ничего (11-05 10:00 twice < last_slot_at,
    # 12:00 при due-t = 1д11ч59м не daily); следующий — 11-05 19:00 twice.
    s = session
    cap, _, part = await _setup(s, [_personal(due_at=msk(2026, 11, 20, 23, 59))])
    te = await _event(s, part, "Регистрация")
    assert await plan_actions(s, T0) == 1
    now1 = msk(2026, 11, 5, 12, 0)
    assert await plan_actions(s, now1) == 1
    await participation.update_team_event(s, actor(cap), te.id, due_at=msk(2026, 11, 6, 23, 59))
    assert await plan_actions(s, now1) == 0
    assert await plan_actions(s, msk(2026, 11, 5, 18, 59)) == 0
    assert await plan_actions(s, msk(2026, 11, 5, 19, 0)) == 1
    assert _slot((await outbox_rows(s, "rem:"))[-1]) == msk(2026, 11, 5, 19, 0)


async def test_no_reminder_after_deadline(session):
    # Воркер лежал через дедлайн: last 11-10 19:59, now 11-11 10:00 — hour_before 22:59
    # формально созрел, но дедлайн прошёл -> тишина.
    s = session
    cap, _, part = await _setup(s, [_personal()])
    st = await _state(s, await _event(s, part, "Регистрация"), cap)
    st.last_slot_at = msk(2026, 11, 10, 19, 59)
    assert await plan_actions(s, msk(2026, 11, 11, 10, 0)) == 0
    assert st.last_slot_at == msk(2026, 11, 10, 19, 59)


async def test_snooze_end_sends_snooze_slot(session):
    s = session
    cap, _, part = await _setup(s, [_personal()])
    st = await _state(s, await _event(s, part, "Регистрация"), cap)
    assert await plan_actions(s, msk(2026, 11, 2, 12, 0)) == 1  # daily 11-02 12:00
    st.snoozed_until = msk(2026, 11, 2, 20, 0)
    assert await plan_actions(s, msk(2026, 11, 2, 19, 59)) == 0
    assert await plan_actions(s, msk(2026, 11, 2, 20, 0)) == 1
    assert _slot((await outbox_rows(s, "rem:"))[-1]) == msk(2026, 11, 2, 20, 0)
    assert st.last_slot_at == msk(2026, 11, 2, 20, 0)
    assert await plan_actions(s, msk(2026, 11, 2, 20, 1)) == 0


async def test_user_without_tg_id_skipped_others_get(session):
    # Review Focus 1: нет tg_id -> ему ничего, last_slot_at не трогаем; остальным — как обычно.
    s = session
    vasya = await make_user(s, display_name="Вася", tg_id=None)
    cap, _, part = await _setup(s, [_personal()], members=[vasya])
    te = await _event(s, part, "Регистрация")
    assert await plan_actions(s, T0) == 1
    rows = await outbox_rows(s, "rem:")
    assert [r.chat_id for r in rows] == [cap.tg_id]
    v_state = await _state(s, te, vasya)
    assert v_state.last_slot_at is None
    # Вася нажал /start — получает текущий (initial) слот: он не был «съеден»
    vasya.tg_id = 77_000_001
    assert await plan_actions(s, T0 + timedelta(minutes=1)) == 1
    row = (await outbox_rows(s, "rem:"))[-1]
    assert row.chat_id == 77_000_001
    assert row.dedup_key.startswith(f"rem:{v_state.id}:")
    assert v_state.last_slot_at == T0


async def test_team_action_reminds_only_assignee(session):
    s = session
    dima = await make_user(s, display_name="Дима")
    cap, _, part = await _setup(
        s,
        [{"title": "Загрузить решение", "kind": EventKind.team, "due_at": DUE}],
        members=[dima],
    )
    te = await _event(s, part, "Загрузить решение")
    await participation.update_team_event(s, actor(cap), te.id, assignee_id=dima.id)
    await _pin_created(s, T0)
    assert await plan_actions(s, T0) == 1
    assert [r.chat_id for r in await outbox_rows(s, "rem:")] == [dima.tg_id]


async def test_team_action_state_of_non_assignee_ignored(session):
    # Защита в планировщике: висящая галочка командного дела не у ответственного -> молчим.
    s = session
    dima = await make_user(s, display_name="Дима")
    cap, _, part = await _setup(
        s,
        [{"title": "Загрузить решение", "kind": EventKind.team, "due_at": DUE}],
        members=[dima],
    )
    te = await _event(s, part, "Загрузить решение")
    # R38 назначил капитана; переназначаем напрямую (без синхронизации галочек)
    te.assignee_id = dima.id
    await s.flush()
    assert await _state(s, te, cap) is not None and await _state(s, te, dima) is None
    assert await plan_actions(s, T0) == 0


async def test_removed_from_roster_or_deactivated_or_cancelled_stops(session):
    # Review Focus 5. Состав: Рома, Вася, Петя; два личных дела. Галочки не трогаем —
    # проверяем фильтры самого планировщика.
    s = session
    vasya = await make_user(s, display_name="Вася")
    petya = await make_user(s, display_name="Петя")
    cap, _, part = await _setup(
        s, [_personal("Регистрация"), _personal("Анкета")], members=[vasya, petya]
    )
    reg = await _event(s, part, "Регистрация")
    form = await _event(s, part, "Анкета")
    assert await plan_actions(s, T0) == 6

    # 1) Васю убрали из состава (запись состава удалена, галочка осталась)
    await s.execute(
        delete(RosterEntry).where(
            RosterEntry.participation_id == part.id, RosterEntry.user_id == vasya.id
        )
    )
    # 2) Петю исключили из вайтлиста
    petya.is_active = False
    # 3) «Анкету» отменили (у всех)
    form.cancelled_at = msk(2026, 11, 1, 20, 0)
    await s.flush()

    assert await plan_actions(s, msk(2026, 11, 2, 12, 0)) == 1
    row = (await outbox_rows(s, "rem:"))[-1]
    cap_reg = await _state(s, reg, cap)
    assert row.dedup_key.startswith(f"rem:{cap_reg.id}:")
    assert row.chat_id == cap.tg_id
    assert _slot(row) == msk(2026, 11, 2, 12, 0)


async def test_not_open_yet_no_reminder(session):
    s = session
    opens = msk(2026, 11, 5, 12, 0)
    cap, _, part = await _setup(s, [_personal(opens_at=opens)])
    assert await plan_actions(s, T0) == 0
    assert await plan_actions(s, msk(2026, 11, 5, 11, 59)) == 0
    assert await plan_actions(s, opens) == 1
    assert _slot((await outbox_rows(s, "rem:"))[-1]) == opens


async def test_post_results_event_reminds_after_finish_on_stage(session):
    s = session
    stages = [
        {"title": "Отбор", "events": [_personal("Регистрация")]},
        {"title": "Финал", "events": [_personal("Питч", due_at=msk(2026, 11, 20, 23, 59))]},
        {
            "title": "После итогов",
            "is_post_results": True,
            "events": [
                _personal("Скачать сертификат", due_at=None, opens_at=msk(2026, 11, 25, 12))
            ],
        },
    ]
    cap, _, part = await _setup(s, [], stages=stages)
    qual = await s.scalar(
        select(Stage).where(Stage.hackathon_id == part.hackathon_id, Stage.title == "Отбор")
    )
    fin_at = msk(2026, 11, 12, 12, 0)
    await participation.finish(s, actor(cap), part.id, place=None, stage_id=qual.id, now=fin_at)

    # «Финал» отменён, «Отбор» не «после итогов»: даже висящая галочка не напоминается (R25)
    reg = await _event(s, part, "Регистрация")
    pitch = await _event(s, part, "Питч")
    reg.due_at = msk(2026, 11, 30, 23, 59)
    s.add(ActionState(team_event_id=reg.id, user_id=cap.id, created_at=T0))
    await s.flush()
    assert pitch.cancelled_at == fin_at
    assert await plan_actions(s, fin_at) == 0
    assert await plan_actions(s, msk(2026, 11, 20, 12, 0)) == 0

    # «Скачать сертификат» — доступно с 11-25 12:00, без дедлайна
    cert = await _event(s, part, "Скачать сертификат")
    st = await _state(s, cert, cap)
    assert st is not None
    assert await plan_actions(s, msk(2026, 11, 25, 11, 59)) == 0
    assert await plan_actions(s, msk(2026, 11, 25, 12, 0)) == 1
    row = (await outbox_rows(s, "rem:"))[-1]
    assert row.dedup_key.startswith(f"rem:{st.id}:")
    assert _slot(row) == msk(2026, 11, 25, 12, 0)
    # дальше — раз в 2 дня в 12:00
    assert await plan_actions(s, msk(2026, 11, 27, 12, 0)) == 1


# --- plan_summaries ---


async def test_summary_only_when_someone_not_done_and_chat_bound(session):
    # Слоты сводки для due 11-10 23:59: 11-09 12:00 и 11-10 20:59; окно 30 мин.
    s = session
    vasya = await make_user(s, display_name="Вася")
    cap, team, part = await _setup(s, [_personal()], members=[vasya])
    te = await _event(s, part, "Регистрация")
    (await _state(s, te, cap)).done_at = msk(2026, 11, 2, 10, 0)
    await s.flush()

    slot1 = msk(2026, 11, 9, 12, 0)
    assert await plan_summaries(s, slot1) == 0  # чат не привязан
    team.chat_id = CHAT
    await s.flush()
    assert await plan_summaries(s, slot1 + timedelta(minutes=29)) == 1
    rows = await outbox_rows(s, "sum:")
    assert len(rows) == 1
    row = rows[0]
    assert row.dedup_key.startswith(f"sum:{te.id}:")
    assert _slot(row) == slot1
    assert row.chat_id == CHAT
    text = row_msg(row).text
    assert "Цифровой прорыв" in text and "завтра в 23:59" in text
    assert "✅ Отметились: Рома" in text
    assert "❌ Не отметились: Вася" in text
    assert "Не запустили бота" not in text
    assert await plan_summaries(s, slot1 + timedelta(minutes=10)) == 0  # дедуп
    assert await plan_summaries(s, slot1 + timedelta(minutes=30)) == 0  # окно кончилось

    # все отметились -> вторая сводка (11-10 20:59) не нужна
    (await _state(s, te, vasya)).done_at = msk(2026, 11, 10, 12, 0)
    await s.flush()
    assert await plan_summaries(s, msk(2026, 11, 10, 20, 59)) == 0
    assert len(await outbox_rows(s, "sum:")) == 1


async def test_summary_second_slot_due_minus_3h(session):
    s = session
    vasya = await make_user(s, display_name="Вася")
    _, _, part = await _setup(s, [_personal()], members=[vasya], chat_id=CHAT)
    assert await plan_summaries(s, msk(2026, 11, 10, 20, 58)) == 0
    assert await plan_summaries(s, msk(2026, 11, 10, 21, 0)) == 1
    row = (await outbox_rows(s, "sum:"))[-1]
    assert _slot(row) == msk(2026, 11, 10, 20, 59)
    assert "сегодня в 23:59" in row_msg(row).text
    assert "❌ Не отметились: Вася, Рома" in row_msg(row).text


async def test_summary_lists_not_started_bot(session):
    s = session
    petya = await make_user(s, display_name="Петя", tg_id=None)
    vasya = await make_user(s, display_name="Вася")
    _, _, part = await _setup(s, [_personal()], members=[petya, vasya], chat_id=CHAT)
    assert await plan_summaries(s, msk(2026, 11, 9, 12, 0)) == 1
    text = row_msg((await outbox_rows(s, "sum:"))[0]).text
    assert "❌ Не отметились: Вася, Рома" in text
    assert "🤖 Не запустили бота: Петя" in text


async def test_team_summary_for_team_action(session):
    s = session
    dima = await make_user(s, display_name="Дима")
    cap, _, part = await _setup(
        s,
        [{"title": "Загрузить решение", "kind": EventKind.team, "due_at": DUE}],
        members=[dima],
        chat_id=CHAT,
    )
    te = await _event(s, part, "Загрузить решение")
    await participation.update_team_event(s, actor(cap), te.id, assignee_id=dima.id)
    assert await plan_summaries(s, msk(2026, 11, 9, 12, 0)) == 1
    text = row_msg((await outbox_rows(s, "sum:"))[0]).text
    assert "Загрузить решение" in text
    assert "Ответственный Дима, ещё не сделано" in text
    # сделано -> вторая сводка не нужна
    (await _state(s, te, dima)).done_at = msk(2026, 11, 10, 12, 0)
    await s.flush()
    assert await plan_summaries(s, msk(2026, 11, 10, 20, 59)) == 0


async def test_summary_skips_cancelled_and_not_participating(session):
    s = session
    _, _, part = await _setup(s, [_personal()], chat_id=CHAT, participate=False)
    assert await plan_summaries(s, msk(2026, 11, 9, 12, 0)) == 0
    vasya = await make_user(s, display_name="Вася")
    _, _, part2 = await _setup(s, [_personal()], members=[vasya], chat_id=CHAT - 1)
    (await _event(s, part2, "Регистрация")).cancelled_at = msk(2026, 11, 5, 12, 0)
    await s.flush()
    assert await plan_summaries(s, msk(2026, 11, 9, 12, 0)) == 0


# --- plan_milestones ---


async def test_milestone_day_and_hour_before(session):
    # Веха 11-10 15:00 -> слоты 11-09 15:00 и 11-10 14:00; окно [слот, слот+30м).
    s = session
    vasya = await make_user(s, display_name="Вася")
    petya = await make_user(s, display_name="Петя", tg_id=None)
    at = msk(2026, 11, 10, 15, 0)
    ms = {"title": "Защита", "kind": EventKind.milestone, "opens_at": at, "due_at": at}
    cap, _, part = await _setup(s, [ms], members=[vasya, petya], participate=False)
    te = await _event(s, part, "Защита")

    day_before = msk(2026, 11, 9, 15, 0)
    assert await plan_milestones(s, day_before) == 0  # ещё «рассматриваем» — бот молчит
    await participation.set_status(s, actor(cap), part.id, PartStatus.participating, T0)

    assert await plan_milestones(s, day_before - timedelta(minutes=1)) == 0
    assert await plan_milestones(s, day_before) == 2
    rows = await outbox_rows(s, "ms:")
    assert sorted(r.chat_id for r in rows) == sorted([cap.tg_id, vasya.tg_id])
    for r in rows:
        uid = cap.id if r.chat_id == cap.tg_id else vasya.id
        assert r.dedup_key.startswith(f"ms:{te.id}:{uid}:")
        assert _slot(r, 3) == day_before
        assert "Защита" in row_msg(r).text
        assert to_msk(r.send_after) == day_before
    assert await plan_milestones(s, day_before + timedelta(minutes=20)) == 0  # дедуп
    assert await plan_milestones(s, day_before + timedelta(minutes=30)) == 0  # окно

    hour_before = msk(2026, 11, 10, 14, 0)
    assert await plan_milestones(s, hour_before + timedelta(minutes=29)) == 2
    assert {_slot(r, 3) for r in (await outbox_rows(s, "ms:"))[2:]} == {hour_before}
    assert len(await outbox_rows(s, "ms:")) == 4


async def test_milestone_cancelled_silent(session):
    s = session
    at = msk(2026, 11, 10, 15, 0)
    ms = {"title": "Защита", "kind": EventKind.milestone, "opens_at": at, "due_at": at}
    _, _, part = await _setup(s, [ms])
    (await _event(s, part, "Защита")).cancelled_at = T0
    await s.flush()
    assert await plan_milestones(s, msk(2026, 11, 9, 15, 0)) == 0


# --- R31a: в тихие часы планировщик ничего не ставит ---


async def test_quiet_hours_enqueue_nothing_catch_up_at_9(session):
    # Воркер лежал 11-02 11:00 -> 11-03 02:00: слот 11-02 12:00 созрел, но сейчас тихо —
    # ничего, last_slot_at не трогаем; в 09:00 — один догоняющий (последний созревший).
    s = session
    cap, _, part = await _setup(s, [_personal()])
    st = await _state(s, await _event(s, part, "Регистрация"), cap)
    assert await plan_actions(s, T0) == 1
    assert await plan_actions(s, msk(2026, 11, 3, 2, 0)) == 0
    assert await plan_actions(s, msk(2026, 11, 2, 23, 0)) == 0
    assert st.last_slot_at == T0
    assert await plan_actions(s, msk(2026, 11, 3, 9, 0)) == 1
    assert _slot((await outbox_rows(s, "rem:"))[-1]) == msk(2026, 11, 2, 12, 0)


async def test_quiet_hours_no_summary_or_milestone(session):
    # Сводка: due 11-11 01:50 -> due-3ч = 11-10 22:50, окно до 23:20.
    # Веха 11-10 23:45 -> at-1ч = 22:45, окно до 23:15. В 23:05 (тихо) — ничего.
    s = session
    vasya = await make_user(s, display_name="Вася")
    at = msk(2026, 11, 10, 23, 45)
    events = [
        _personal(due_at=msk(2026, 11, 11, 1, 50)),
        {"title": "Защита", "kind": EventKind.milestone, "opens_at": at, "due_at": at},
    ]
    await _setup(s, events, members=[vasya], chat_id=CHAT)
    quiet = msk(2026, 11, 10, 23, 5)
    assert await plan_summaries(s, quiet) == 0
    assert await plan_milestones(s, quiet) == 0
    assert await plan_summaries(s, msk(2026, 11, 10, 22, 55)) == 1
    assert await plan_milestones(s, msk(2026, 11, 10, 22, 55)) == 2


# --- R32: веха с диапазоном — напоминаем о начале ---


async def test_ranged_milestone_reminds_before_start(session):
    # opens 11-10 15:00, due 11-12 18:00 -> слоты от начала: 11-09 15:00 и 11-10 14:00.
    s = session
    ms = {
        "title": "Хакатон идёт",
        "kind": EventKind.milestone,
        "opens_at": msk(2026, 11, 10, 15, 0),
        "due_at": msk(2026, 11, 12, 18, 0),
    }
    _, _, part = await _setup(s, [ms])
    assert await plan_milestones(s, msk(2026, 11, 9, 15, 0)) == 1
    assert await plan_milestones(s, msk(2026, 11, 10, 14, 0)) == 1
    assert await plan_milestones(s, msk(2026, 11, 11, 18, 0)) == 0  # due-24ч — не слот
    rows = await outbox_rows(s, "ms:")
    assert [_slot(r, 3) for r in rows] == [msk(2026, 11, 9, 15, 0), msk(2026, 11, 10, 14, 0)]
    assert "10 ноя, 15:00" in row_msg(rows[0]).text


# --- M-4: командное дело без (действующего) ответственного ---


async def test_team_summary_without_assignee_says_not_assigned(session):
    s = session
    _, _, part = await _setup(
        s,
        [{"title": "Загрузить решение", "kind": EventKind.team, "due_at": DUE}],
        chat_id=CHAT,
    )
    # R38 назначает капитана; без ответственного дело остаётся только при пустом составе
    te = await _event(s, part, "Загрузить решение")
    te.assignee_id = None
    await s.flush()
    assert await plan_summaries(s, msk(2026, 11, 9, 12, 0)) == 1
    text = row_msg((await outbox_rows(s, "sum:"))[0]).text
    assert "Ответственный не назначен, ещё не сделано" in text


async def test_team_summary_hides_inactive_or_off_roster_assignee(session):
    s = session
    dima = await make_user(s, display_name="Дима")
    petya = await make_user(s, display_name="Петя")
    cap, _, part = await _setup(
        s,
        [
            {"title": "Загрузить решение", "kind": EventKind.team, "due_at": DUE},
            {"title": "Создать команду", "kind": EventKind.team, "due_at": DUE},
        ],
        members=[dima, petya],
        chat_id=CHAT,
    )
    upload = await _event(s, part, "Загрузить решение")
    create = await _event(s, part, "Создать команду")
    await participation.update_team_event(s, actor(cap), upload.id, assignee_id=dima.id)
    await participation.update_team_event(s, actor(cap), create.id, assignee_id=petya.id)
    dima.is_active = False
    await s.execute(
        delete(RosterEntry).where(
            RosterEntry.participation_id == part.id, RosterEntry.user_id == petya.id
        )
    )
    await s.flush()
    assert await plan_summaries(s, msk(2026, 11, 9, 12, 0)) == 2
    texts = [row_msg(r).text for r in await outbox_rows(s, "sum:")]
    assert all("Ответственный не назначен" in t for t in texts)
    assert not any("Дима" in t or "Петя" in t for t in texts)
