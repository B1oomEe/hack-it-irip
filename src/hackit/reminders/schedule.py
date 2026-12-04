"""Чистое расписание напоминаний (§10). Все времена — МСК, тихие часы 23:00–09:00."""

from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Literal

from hackit.clock import MSK, is_quiet, to_msk

SlotKind = Literal[
    "initial", "daily", "twice", "last_day", "hour_before", "no_deadline", "snooze", "milestone"
]


@dataclass(frozen=True)
class Slot:
    at: datetime
    kind: SlotKind
    overrides_snooze: bool = False


_DAY = timedelta(days=1)
_HOUR = timedelta(hours=1)
_MERGE_GAP = timedelta(minutes=30)
_NO_DEADLINE_HORIZON = timedelta(days=60)


def _at(d: date, hh: int, mm: int = 0) -> datetime:
    """d hh:mm МСК (aware)."""
    return datetime.combine(d, time(hh, mm), tzinfo=MSK)


def _utc(dt: datetime) -> datetime:
    """Слоты нормализуются в UTC: одно и то же мгновение -> одна строка isoformat
    (на ней держится dedup_key)."""
    return dt.astimezone(UTC)


def _next_9(dt: datetime) -> datetime:
    """Тихое время -> ближайшие 09:00 МСК вперёд; не тихое — как есть."""
    if not is_quiet(dt):
        return dt
    m = to_msk(dt)
    d = m.date() if m.time() < time(9, 0) else m.date() + _DAY
    return _at(d, 9)


def _prev_22(dt: datetime) -> datetime:
    """Тихое время -> последние 22:00 МСК не позже него (R17: 23:30 -> 22:00 того же
    дня; 01:00 -> 22:00 предыдущего); не тихое — как есть."""
    if not is_quiet(dt):
        return dt
    m = to_msk(dt)
    d = m.date() if m.time() >= time(22, 0) else m.date() - _DAY
    return _at(d, 22)


def action_slots(*, available_from: datetime, due_at: datetime | None) -> list[Slot]:
    """Слоты напоминаний по делу, по возрастанию времени.

    - `initial` = `available_from`; если в тихих часах -> ближайшие 09:00 вперёд.
    - С дедлайном: для каждого дня D от дня после дня `initial` до дня дедлайна
      включительно кандидаты D 12:00, D 10:00, D 19:00 (МСК); зона определяется
      по СОБСТВЕННОМУ времени кандидата t: 12:00 -> `daily` iff `due - t > 3 сут`;
      10:00 и 19:00 -> `twice` iff `1 сут < due - t <= 3 сут` (19:00 внутри
      последних 24ч — НЕ `twice`, это окно только `last_day`);
      `last_day` = `due - 24ч + 4ч*k` (k >= 1) пока
      `< due - 1ч`; `hour_before` = `due - 1ч` (`overrides_snooze=True`), если в
      тихих часах -> 22:00 предыдущего вечера.
    - Без дедлайна: `initial`, затем каждые 2 суток в 12:00 (`no_deadline`) —
      генерировать до `available_from + 60 сут`.
    - Слоты в тихих часах (кроме `initial`/`hour_before`, они уже сдвинуты)
      отбрасываются; слоты `< initial` и `>= due` отбрасываются; два слота ближе
      30 мин — остаётся более поздний, при равном времени — `hour_before`.
    - R30: `hour_before` слиянием не заменяется никогда — слот ближе 30 мин к нему
      (с любой стороны) отбрасывается сам; если `hour_before` сдвинут на 22:00 из-за
      тихих часов, все слоты после него отбрасываются (22:00 — последнее напоминание).
    - R17: без дедлайна — даты `initial.date + 2, +4, …` в 12:00, горизонт
      включительно `<= available_from + 60 сут`; `available_from >= due` -> [].
    Все `Slot.at` — в UTC.
    """
    if due_at is not None and available_from >= due_at:
        return []
    initial = _next_9(available_from)
    first_day = to_msk(initial).date()
    cands: list[Slot] = [Slot(initial, "initial")]

    if due_at is None:
        horizon = available_from + _NO_DEADLINE_HORIZON
        d = first_day + 2 * _DAY
        while (t := _at(d, 12)) <= horizon:
            cands.append(Slot(t, "no_deadline"))
            d += 2 * _DAY
    else:
        d = first_day + _DAY
        while d <= to_msk(due_at).date():
            for hh in (10, 12, 19):
                t = _at(d, hh)
                left = due_at - t
                if hh == 12 and left > 3 * _DAY:
                    cands.append(Slot(t, "daily"))
                elif hh != 12 and _DAY < left <= 3 * _DAY:
                    cands.append(Slot(t, "twice"))
            d += _DAY
        hour_before = due_at - _HOUR
        k = 1
        while (t := due_at - _DAY + 4 * k * _HOUR) < hour_before:
            cands.append(Slot(t, "last_day"))
            k += 1
        cands.append(Slot(_prev_22(hour_before), "hour_before", overrides_snooze=True))

    kept = [
        x
        for x in cands
        if x.at >= initial
        and (due_at is None or x.at < due_at)
        and (x.kind in ("initial", "hour_before") or not is_quiet(x.at))
    ]
    hb = next((x for x in kept if x.kind == "hour_before"), None)
    if hb is not None:
        shifted = due_at is not None and hb.at != due_at - _HOUR
        kept = [
            x
            for x in kept
            if x is hb or (abs(x.at - hb.at) >= _MERGE_GAP and not (shifted and x.at > hb.at))
        ]
    # hour_before теперь не ближе 30 мин ни к кому — слияние его не трогает
    kept.sort(key=lambda x: x.at)
    merged: list[Slot] = []
    for x in kept:
        if merged and x.at - merged[-1].at < _MERGE_GAP:
            merged.pop()
        merged.append(x)
    return [Slot(_utc(x.at), x.kind, x.overrides_snooze) for x in merged]


def milestone_slots(at: datetime) -> list[Slot]:
    """Слоты для вехи: `at - 24ч` и `at - 1ч`; в тихих часах -> 22:00 предыдущего вечера.
    R17: вид `milestone`, `overrides_snooze=False`."""
    return [Slot(_utc(_prev_22(at - delta)), "milestone") for delta in (_DAY, _HOUR)]


def summary_slots(due_at: datetime) -> list[datetime]:
    """Слоты сводки: 12:00 дня перед днём дедлайна и `due - 3ч`
    (в тихих часах -> 22:00 предыдущего вечера)."""
    noon = _at(to_msk(due_at).date() - _DAY, 12)
    return sorted({_utc(noon), _utc(_prev_22(due_at - 3 * _HOUR))})


def next_due_slot(
    slots: list[Slot],
    *,
    now: datetime,
    last_slot_at: datetime | None,
    snoozed_until: datetime | None,
) -> Slot | None:
    """**Последний** слот с `last_slot_at < at <= now`, пропуская слоты
    `< snoozed_until`, кроме `overrides_snooze`; плюс если `snoozed_until` в
    `(last_slot_at, now]` — синтетический слот `snooze` в `snoozed_until`.
    Ничего нового — None. R17: при равном времени синтетического и обычного
    слота — `snooze`."""

    def fresh(t: datetime) -> bool:
        return (last_slot_at is None or t > last_slot_at) and t <= now

    best: Slot | None = None
    for x in slots:
        if not fresh(x.at):
            continue
        if snoozed_until is not None and x.at < snoozed_until and not x.overrides_snooze:
            continue
        if best is None or x.at >= best.at:
            best = x
    if snoozed_until is not None and fresh(snoozed_until):
        if best is None or snoozed_until >= best.at:
            best = Slot(_utc(snoozed_until), "snooze")
    return best
