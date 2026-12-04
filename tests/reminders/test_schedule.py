from hackit.clock import to_msk
from hackit.reminders.schedule import action_slots, milestone_slots, next_due_slot, summary_slots
from tests.helpers import msk


def at(slots):
    return [(to_msk(x.at).strftime("%m-%d %H:%M"), x.kind) for x in slots]


def test_full_schedule_example():
    s = action_slots(available_from=msk(2026, 11, 1, 15, 0), due_at=msk(2026, 11, 10, 23, 59))
    assert at(s) == [
        ("11-01 15:00", "initial"),
        *[(f"11-0{d} 12:00", "daily") for d in range(2, 8)],
        ("11-08 10:00", "twice"),
        ("11-08 19:00", "twice"),
        ("11-09 10:00", "twice"),
        ("11-09 19:00", "twice"),
        ("11-10 11:59", "last_day"),
        ("11-10 15:59", "last_day"),
        ("11-10 19:59", "last_day"),
        ("11-10 22:59", "hour_before"),
    ]


def test_initial_in_quiet_hours_moves_to_9():
    assert at(action_slots(available_from=msk(2026, 11, 1, 23, 30), due_at=None))[0] == (
        "11-02 09:00",
        "initial",
    )


def test_hour_before_in_quiet_moves_to_22_previous_evening():
    s = action_slots(available_from=msk(2026, 11, 8, 12, 0), due_at=msk(2026, 11, 10, 2, 0))
    assert ("11-09 22:00", "hour_before") in at(s)


def test_no_deadline_every_two_days_at_noon():
    assert at(action_slots(available_from=msk(2026, 11, 1, 15, 0), due_at=None))[:3] == [
        ("11-01 15:00", "initial"),
        ("11-03 12:00", "no_deadline"),
        ("11-05 12:00", "no_deadline"),
    ]


def test_next_due_slot_returns_only_latest_after_downtime():
    s = action_slots(available_from=msk(2026, 11, 1, 15, 0), due_at=msk(2026, 11, 10, 23, 59))
    got = next_due_slot(
        s, now=msk(2026, 11, 5, 13, 0), last_slot_at=msk(2026, 11, 1, 15, 0), snoozed_until=None
    )
    assert to_msk(got.at) == msk(2026, 11, 5, 12, 0)


def test_snooze_suppresses_regular_but_not_hour_before():
    s = action_slots(available_from=msk(2026, 11, 10, 9, 0), due_at=msk(2026, 11, 10, 23, 59))
    got = next_due_slot(
        s,
        now=msk(2026, 11, 10, 22, 59),
        last_slot_at=msk(2026, 11, 10, 19, 59),
        snoozed_until=msk(2026, 11, 11, 9, 0),
    )
    assert got.kind == "hour_before"


def test_snooze_end_produces_snooze_slot():
    s = action_slots(available_from=msk(2026, 11, 1, 15, 0), due_at=msk(2026, 11, 10, 23, 59))
    got = next_due_slot(
        s,
        now=msk(2026, 11, 2, 20, 0),
        last_slot_at=msk(2026, 11, 2, 12, 0),
        snoozed_until=msk(2026, 11, 2, 20, 0),
    )
    assert (got.kind, to_msk(got.at)) == ("snooze", msk(2026, 11, 2, 20, 0))


def test_summary_slots():
    assert [to_msk(x) for x in summary_slots(msk(2026, 11, 10, 23, 59))] == [
        msk(2026, 11, 9, 12, 0),
        msk(2026, 11, 10, 20, 59),
    ]


def test_milestone_slots():
    assert [to_msk(x.at) for x in milestone_slots(msk(2026, 12, 14, 15, 0))] == [
        msk(2026, 12, 13, 15, 0),
        msk(2026, 12, 14, 14, 0),
    ]


# --- дополнительные контрактные тесты ---


def test_close_slots_merge_keeps_later():
    # initial 22:40 (не тихие), hour_before = 23:59-1ч = 22:59; разница 19 мин < 30.
    # last_day (11:59, 15:59, 19:59 на 11-10) < initial -> отброшены; дни после initial
    # уже за дедлайном. Остаётся более поздний: hour_before.
    s = action_slots(available_from=msk(2026, 11, 10, 22, 40), due_at=msk(2026, 11, 10, 23, 59))
    assert at(s) == [("11-10 22:59", "hour_before")]


def test_tie_at_equal_time_keeps_hour_before():
    # due 11-10 02:00: due-1h = 01:00 (тихие) -> hour_before 11-09 22:00.
    # last_day: due-24h = 11-09 02:00; 06:00 тихий; 10:00, 14:00, 18:00;
    # 22:00 (k=5) совпадает с hour_before -> остаётся hour_before; k=6 -> 02:00 не < 01:00.
    # День 11-09: due-12:00 = 14h, не twice/daily.
    s = action_slots(available_from=msk(2026, 11, 8, 12, 0), due_at=msk(2026, 11, 10, 2, 0))
    assert at(s) == [
        ("11-08 12:00", "initial"),
        ("11-09 10:00", "last_day"),
        ("11-09 14:00", "last_day"),
        ("11-09 18:00", "last_day"),
        ("11-09 22:00", "hour_before"),
    ]


def test_summary_slot_in_quiet_hours_moves_to_22_previous_evening():
    # due 11-10 10:00: 12:00 дня перед днём дедлайна = 11-09 12:00;
    # due-3h = 07:00 (тихие) -> 22:00 предыдущего вечера = 11-09 22:00.
    assert [to_msk(x) for x in summary_slots(msk(2026, 11, 10, 10, 0))] == [
        msk(2026, 11, 9, 12, 0),
        msk(2026, 11, 9, 22, 0),
    ]


def test_next_due_slot_none_when_nothing_new():
    # Слот 11-05 12:00 уже был (last_slot_at), следующий 11-06 12:00 > now.
    s = action_slots(available_from=msk(2026, 11, 1, 15, 0), due_at=msk(2026, 11, 10, 23, 59))
    got = next_due_slot(
        s, now=msk(2026, 11, 5, 13, 0), last_slot_at=msk(2026, 11, 5, 12, 0), snoozed_until=None
    )
    assert got is None


# --- R17 (решение контроллера) ---


def test_milestone_slots_kind_and_quiet_shift_to_previous_22():
    # Веха 12-15 00:30: at-24ч = 12-14 00:30 (тихие) -> последние 22:00 до неё = 12-13 22:00;
    # at-1ч = 12-14 23:30 (тихие) -> 22:00 того же дня = 12-14 22:00.
    s = milestone_slots(msk(2026, 12, 15, 0, 30))
    assert at(s) == [("12-13 22:00", "milestone"), ("12-14 22:00", "milestone")]
    assert not any(x.overrides_snooze for x in s)


def test_milestone_slot_hour_before_in_morning_quiet():
    # Веха 12-14 09:30: at-24ч = 12-13 09:30 (не тихие); at-1ч = 12-14 08:30 -> 12-13 22:00.
    assert at(milestone_slots(msk(2026, 12, 14, 9, 30))) == [
        ("12-13 09:30", "milestone"),
        ("12-13 22:00", "milestone"),
    ]


def test_hour_before_at_2330_moves_to_22_same_day():
    # due 11-11 00:30: due-1ч = 11-10 23:30 (тихие) -> 11-10 22:00.
    # initial 11-10 11:00. Дни после initial: 11-11 — 10:00/12:00/19:00 >= due -> отброшены.
    # last_day: due-24ч = 11-10 00:30; +4ч: 04:30 и 08:30 тихие, 12:30, 16:30, 20:30;
    # k=6 -> 11-11 00:30 не < 23:30.
    s = action_slots(available_from=msk(2026, 11, 10, 11, 0), due_at=msk(2026, 11, 11, 0, 30))
    assert at(s) == [
        ("11-10 11:00", "initial"),
        ("11-10 12:30", "last_day"),
        ("11-10 16:30", "last_day"),
        ("11-10 20:30", "last_day"),
        ("11-10 22:00", "hour_before"),
    ]
    assert [x.overrides_snooze for x in s] == [False, False, False, False, True]


def test_no_deadline_horizon_inclusive_60_days():
    # available 11-01 12:00 -> горизонт 12-31 12:00 включительно; даты 11-03, 11-05 … 12-31.
    s = action_slots(available_from=msk(2026, 11, 1, 12, 0), due_at=None)
    assert len(s) == 1 + 30
    assert at(s)[-1] == ("12-31 12:00", "no_deadline")
    # на минуту раньше -> 12-31 12:00 уже за горизонтом (11:59), последний 12-29
    s = action_slots(available_from=msk(2026, 11, 1, 11, 59), due_at=None)
    assert at(s)[-1] == ("12-29 12:00", "no_deadline")


def test_no_deadline_counts_from_shifted_initial_date():
    # available 11-01 23:30 -> initial 11-02 09:00; дальше initial.date+2 = 11-04 12:00.
    assert at(action_slots(available_from=msk(2026, 11, 1, 23, 30), due_at=None))[:3] == [
        ("11-02 09:00", "initial"),
        ("11-04 12:00", "no_deadline"),
        ("11-06 12:00", "no_deadline"),
    ]


def test_available_from_at_or_after_due_gives_nothing():
    due = msk(2026, 11, 10, 23, 59)
    assert action_slots(available_from=due, due_at=due) == []
    assert action_slots(available_from=msk(2026, 11, 11, 12, 0), due_at=due) == []


def test_twice_zone_judged_by_slot_own_time():
    # due 11-10 11:00. 11-07: 10:00 -> due-t = 3д1ч (не twice); 12:00 -> 2д23ч (не daily,
    # и 12:00 не бывает twice); 19:00 -> 2д16ч -> twice.
    s = action_slots(available_from=msk(2026, 11, 6, 15, 0), due_at=msk(2026, 11, 10, 11, 0))
    assert [x for x in at(s) if x[0].startswith("11-07")] == [("11-07 19:00", "twice")]


# Расписание для snooze-тестов: due 11-10 23:59 -> 11-08 10:00/19:00, 11-09 10:00/19:00 twice.
def _next(now, last, snoozed):
    s = action_slots(available_from=msk(2026, 11, 1, 15, 0), due_at=msk(2026, 11, 10, 23, 59))
    return next_due_slot(s, now=now, last_slot_at=last, snoozed_until=snoozed)


def test_regular_slot_inside_snooze_window_skipped():
    # Отложил 11-08 после 10:00 до 20:00: слот 19:00 внутри окна пропускается.
    got = _next(msk(2026, 11, 8, 19, 30), msk(2026, 11, 8, 10, 0), msk(2026, 11, 8, 20, 0))
    assert got is None
    got = _next(msk(2026, 11, 8, 20, 0), msk(2026, 11, 8, 10, 0), msk(2026, 11, 8, 20, 0))
    assert (got.kind, to_msk(got.at)) == ("snooze", msk(2026, 11, 8, 20, 0))


def test_snoozed_until_before_last_slot_gives_no_synthetic():
    # snoozed_until 11-08 20:00 < last_slot_at 11-09 10:00 -> синтетического слота нет.
    assert _next(msk(2026, 11, 9, 11, 0), msk(2026, 11, 9, 10, 0), msk(2026, 11, 8, 20, 0)) is None
    got = _next(msk(2026, 11, 9, 19, 5), msk(2026, 11, 9, 10, 0), msk(2026, 11, 8, 20, 0))
    assert (got.kind, to_msk(got.at)) == ("twice", msk(2026, 11, 9, 19, 0))


def test_latest_wins_between_snooze_and_regular():
    # Воркер лежал: snooze-слот 11-08 20:00 и обычный 11-09 10:00 — побеждает более поздний.
    got = _next(msk(2026, 11, 9, 10, 30), msk(2026, 11, 8, 10, 0), msk(2026, 11, 8, 20, 0))
    assert (got.kind, to_msk(got.at)) == ("twice", msk(2026, 11, 9, 10, 0))


def test_tie_between_snooze_and_regular_gives_snooze():
    got = _next(msk(2026, 11, 8, 19, 0), msk(2026, 11, 8, 10, 0), msk(2026, 11, 8, 19, 0))
    assert (got.kind, to_msk(got.at)) == ("snooze", msk(2026, 11, 8, 19, 0))


# --- R30: hour_before не съедается слиянием; после сдвинутого на 22:00 — ничего ---


def test_shifted_hour_before_not_swallowed_and_survives_snooze():
    # due 11-11 02:10: due-1ч = 01:10 (тихие) -> hour_before 11-10 22:00.
    # last_day: due-24ч = 11-10 02:10; +4ч: 06:10 тихий, 10:10, 14:10, 18:10, 22:10, 02:10 (k=6
    # не < 01:10). 22:10 — после сдвинутого hour_before и ближе 30 мин -> отброшен (раньше
    # он заменял hour_before). Дни после initial: 11-11 10/12/19 >= due -> отброшены.
    s = action_slots(available_from=msk(2026, 11, 10, 9, 0), due_at=msk(2026, 11, 11, 2, 10))
    assert at(s) == [
        ("11-10 09:00", "initial"),
        ("11-10 10:10", "last_day"),
        ("11-10 14:10", "last_day"),
        ("11-10 18:10", "last_day"),
        ("11-10 22:00", "hour_before"),
    ]
    # отложил до 09:00 — «за час» всё равно приходит (в 22:00 и при опоздании до 22:15)
    for now in (msk(2026, 11, 10, 22, 0), msk(2026, 11, 10, 22, 15)):
        got = next_due_slot(
            s, now=now, last_slot_at=msk(2026, 11, 10, 18, 10), snoozed_until=msk(2026, 11, 11, 9)
        )
        assert (got.kind, to_msk(got.at)) == ("hour_before", msk(2026, 11, 10, 22, 0))


def test_shifted_hour_before_is_last_due_0630():
    # due 11-11 06:30: hour_before 05:30 (тихие) -> 11-10 22:00. last_day от 11-10 06:30:
    # 10:30, 14:30, 18:30, 22:30, 02:30 (тихий); k=6 06:30 не < 05:30. 22:30 (ровно 30 мин
    # после) отброшен как слот после сдвинутого hour_before.
    s = action_slots(available_from=msk(2026, 11, 10, 9, 0), due_at=msk(2026, 11, 11, 6, 30))
    assert at(s) == [
        ("11-10 09:00", "initial"),
        ("11-10 10:30", "last_day"),
        ("11-10 14:30", "last_day"),
        ("11-10 18:30", "last_day"),
        ("11-10 22:00", "hour_before"),
    ]


def test_shifted_hour_before_is_last_due_0259():
    # due 11-11 02:59: hour_before 01:59 -> 11-10 22:00. last_day от 11-10 02:59: 06:59
    # тихий, 10:59, 14:59, 18:59, 22:59 (после 22:00 -> отброшен); k=6 02:59 не < 01:59.
    s = action_slots(available_from=msk(2026, 11, 10, 9, 0), due_at=msk(2026, 11, 11, 2, 59))
    assert at(s)[-2:] == [("11-10 18:59", "last_day"), ("11-10 22:00", "hour_before")]


def test_slot_close_before_unshifted_hour_before_dropped():
    # due 11-10 23:20: hour_before 22:20 (не тихий, не сдвинут). last_day от 11-09 23:20:
    # 03:20, 07:20 тихие, 11:20, 15:20, 19:20; k=6 23:20 не < 22:20. Добавим initial 22:00:
    # ближе 30 мин к hour_before -> отбрасывается initial, hour_before остаётся.
    s = action_slots(available_from=msk(2026, 11, 10, 22, 0), due_at=msk(2026, 11, 10, 23, 20))
    assert at(s) == [("11-10 22:20", "hour_before")]
