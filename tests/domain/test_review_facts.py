"""Факты досье кодом (`domain.review_facts`): чистая функция, без БД."""

from datetime import UTC, date, datetime

import pytest

from hackit.db.models import BaseEvent, Hackathon, Stage
from hackit.domain.review_facts import review_facts
from hackit.domain.types import EventKind
from tests.helpers import msk

NOW = msk(2026, 11, 3, 12, 0)
DESCRIPTION = "Хакатон про цифровые сервисы для городов, кейсы от трёх компаний."

ALL_FLAGS = {
    "Нет даты окончания регистрации",
    "Регистрация уже закрыта",
    "Хакатон уже начался",
    "Хакатон уже прошёл",
    "Нет дат проведения",
    "Нет ссылки на регистрацию",
    "Регистрация ведёт на агрегатор, а не к организатору",
    "Пустое описание",
}


def _hack(**kw) -> Hackathon:
    kw.setdefault("title", "Хак")
    kw.setdefault("description", DESCRIPTION)
    kw.setdefault("registration_url", "https://x.ru/reg")
    kw.setdefault("starts_on", date(2026, 11, 20))
    kw.setdefault("ends_on", date(2026, 11, 22))
    return Hackathon(**kw)


def _stage(title: str, sort: int = 0, starts_on: date | None = None) -> Stage:
    return Stage(title=title, sort=sort, starts_on=starts_on)


def _ev(title: str, due_at: datetime | None, opens_at: datetime | None = None) -> BaseEvent:
    return BaseEvent(title=title, kind=EventKind.team, due_at=due_at, opens_at=opens_at)


def _facts(hack=None, stages=(), events=(), ai_reg=None, now=NOW):
    return review_facts(hack or _hack(), list(stages), list(events), ai_reg, now)


# --- регистрация ---


def test_registration_from_earliest_registration_event():
    events = [
        _ev("Подать заявку", msk(2026, 11, 7, 23, 59)),
        _ev("Закрытие РЕГИСТРАЦИИ команд", msk(2026, 11, 12, 18, 0)),
        _ev("Регистрация участников", msk(2026, 11, 10, 23, 59)),
        _ev("Регистрация без срока", None),
    ]
    f = _facts(events=events, ai_reg="2026-11-01")
    assert f.registration_closes_at == "2026-11-10T23:59"
    assert f.registration_source == "event"


def test_registration_event_due_converted_to_moscow():
    f = _facts(events=[_ev("Регистрация", datetime(2026, 11, 10, 20, 30, tzinfo=UTC))])
    assert f.registration_closes_at == "2026-11-10T23:30"


def test_registration_from_ai_when_no_event():
    f = _facts(events=[_ev("Подать заявку", msk(2026, 11, 7))], ai_reg="2026-11-09")
    assert (f.registration_closes_at, f.registration_source) == ("2026-11-09", "ai")
    f = _facts(ai_reg="2026‑11‑09 18:00")  # юникод-дефисы и пробел вместо T
    assert (f.registration_closes_at, f.registration_source) == ("2026-11-09T18:00", "ai")


def test_registration_from_hack_field_first():
    hack = _hack(registration_closes_at=datetime(2026, 11, 14, 9, 0, tzinfo=UTC))
    events = [_ev("Регистрация участников", msk(2026, 11, 10, 23, 59))]
    f = _facts(hack, events=events, ai_reg="2026-11-09")
    assert (f.registration_closes_at, f.registration_source) == ("2026-11-14T12:00", "hack")
    assert "Нет даты окончания регистрации" not in f.flags
    # событие регистрации не теряется из таймлайна: источник — поле хака
    assert [(p.kind, p.label, p.at) for p in f.timeline][:2] == [
        ("deadline", "Регистрация участников", "2026-11-10T23:59"),
        ("registration", "Конец регистрации", "2026-11-14T12:00"),
    ]


def test_registration_no_start_fallback():
    """Фолбэк «день старта» в досье не попадает: это не факт со страницы."""
    f = _facts(_hack(starts_on=date(2026, 11, 20)))
    assert (f.registration_closes_at, f.registration_source) == (None, None)
    assert "Нет даты окончания регистрации" in f.flags


@pytest.mark.parametrize("ai_reg", [None, "", "скоро", "2026-13-40"])
def test_no_registration(ai_reg):
    f = _facts(ai_reg=ai_reg)
    assert (f.registration_closes_at, f.registration_source) == (None, None)
    assert "Нет даты окончания регистрации" in f.flags


# --- даты и длительность ---


def test_dates_and_duration():
    f = _facts()
    assert (f.starts_on, f.ends_on, f.duration_days) == (date(2026, 11, 20), date(2026, 11, 22), 3)
    f = _facts(_hack(ends_on=None))
    assert (f.starts_on, f.ends_on, f.duration_days) == (date(2026, 11, 20), None, None)


# --- таймлайн ---


def test_timeline_points_sorted():
    stages = [
        _stage("Отбор", 0, date(2026, 11, 5)),
        _stage("Финал", 1, date(2026, 11, 21)),
        _stage("После итогов", 2, None),
    ]
    events = [
        _ev("Загрузить решение", msk(2026, 11, 21, 18, 0)),
        _ev("Регистрация", msk(2026, 11, 10, 23, 59)),
        _ev("Без срока", None, opens_at=msk(2026, 11, 6)),
    ]
    f = _facts(stages=stages, events=events)
    assert [(p.kind, p.label, p.at) for p in f.timeline] == [
        ("registration", "Конец регистрации", "2026-11-10T23:59"),
        ("start", "Старт", "2026-11-20"),
        ("stage", "Финал", "2026-11-21"),
        ("deadline", "Загрузить решение", "2026-11-21T18:00"),
        ("end", "Финиш", "2026-11-22"),
    ]


def test_timeline_dedups_same_day_and_label():
    events = [
        _ev("Защита", msk(2026, 11, 21, 10, 0)),
        _ev("Защита", msk(2026, 11, 21, 15, 0)),
        _ev("Защита", msk(2026, 11, 22, 15, 0)),
    ]
    f = _facts(events=events)
    assert [(p.label, p.at[:10]) for p in f.timeline if p.kind == "deadline"] == [
        ("Защита", "2026-11-21"),
        ("Защита", "2026-11-22"),
    ]


def test_timeline_capped_at_8_keeps_key_points_and_nearest():
    events = [_ev("Регистрация", msk(2026, 11, 10, 23, 59))]
    # 10 дедлайнов: 1–10 декабря (после финиша, далеко от NOW) и один близкий
    events += [_ev(f"Шаг {d}", msk(2026, 12, d, 12, 0)) for d in range(1, 11)]
    events.append(_ev("Близкий", msk(2026, 11, 4, 12, 0)))
    f = _facts(events=events)
    assert len(f.timeline) == 8
    kinds = [p.kind for p in f.timeline]
    assert {"registration", "start", "end"} <= set(kinds)
    labels = [p.label for p in f.timeline]
    assert "Близкий" in labels
    assert labels.count("Шаг 1") == 1 and "Шаг 5" not in labels  # ближайшие к сегодня
    assert [p.at for p in f.timeline] == sorted(p.at for p in f.timeline)


def _deadlines(f):
    return [(p.label, p.at) for p in f.timeline if p.kind == "deadline"]


def test_timeline_no_duplicate_registration_point():
    events = [
        _ev("Регистрация участников", msk(2026, 11, 10, 18, 0)),  # источник `event`
        _ev("Конец регистрации команд", msk(2026, 11, 10, 23, 59)),  # тот же день — дубль
        _ev("Загрузить решение", msk(2026, 11, 21, 18, 0)),
    ]
    f = _facts(events=events)
    assert f.registration_source == "event"
    assert [p.kind for p in f.timeline].count("registration") == 1
    assert _deadlines(f) == [("Загрузить решение", "2026-11-21T18:00")]


def test_timeline_keeps_registration_event_on_other_day():
    events = [
        _ev("Регистрация участников", msk(2026, 11, 10, 18, 0)),
        _ev("Регистрация на финал", msk(2026, 11, 15, 12, 0)),
    ]
    f = _facts(events=events)
    assert _deadlines(f) == [("Регистрация на финал", "2026-11-15T12:00")]


def test_timeline_no_duplicate_when_reg_from_hack_field():
    hack = _hack(registration_closes_at=datetime(2026, 11, 14, 9, 0, tzinfo=UTC))  # 12:00 МСК
    events = [
        _ev("Регистрация участников", msk(2026, 11, 14, 23, 59)),  # день `reg` — дубль
        _ev("Регистрация на финал", msk(2026, 11, 18, 12, 0)),
        # 23:30 UTC 13-го — уже 14-е по Москве
        _ev("Закрытие регистрации", datetime(2026, 11, 13, 23, 30, tzinfo=UTC)),
    ]
    f = _facts(hack, events=events)
    assert f.registration_source == "hack"
    assert [(p.kind, p.at) for p in f.timeline if p.kind == "registration"] == [
        ("registration", "2026-11-14T12:00")
    ]
    assert _deadlines(f) == [("Регистрация на финал", "2026-11-18T12:00")]


# --- флажки ---


def test_no_flags_for_good_hack():
    f = _facts(events=[_ev("Регистрация", msk(2026, 11, 10, 23, 59))])
    assert f.flags == []


def test_registration_closed_flag():
    f = _facts(events=[_ev("Регистрация", msk(2026, 11, 3, 11, 59))])
    assert "Регистрация уже закрыта" in f.flags
    f = _facts(events=[_ev("Регистрация", msk(2026, 11, 3, 12, 1))])
    assert "Регистрация уже закрыта" not in f.flags
    # дата без времени от ИИ — до 23:59 этого дня по Москве
    assert "Регистрация уже закрыта" not in _facts(ai_reg="2026-11-03").flags
    assert "Регистрация уже закрыта" in _facts(ai_reg="2026-11-02").flags


def test_started_and_past_flags():
    reg = [_ev("Регистрация", msk(2026, 11, 10, 23, 59))]
    started = _facts(_hack(starts_on=date(2026, 11, 1), ends_on=date(2026, 11, 3)), events=reg)
    assert "Хакатон уже начался" in started.flags and "Хакатон уже прошёл" not in started.flags
    today = _facts(_hack(starts_on=date(2026, 11, 3), ends_on=date(2026, 11, 5)), events=reg)
    assert "Хакатон уже начался" not in today.flags
    past = _facts(_hack(starts_on=date(2026, 10, 1), ends_on=date(2026, 11, 2)), events=reg)
    assert "Хакатон уже прошёл" in past.flags and "Хакатон уже начался" not in past.flags


def test_moscow_day_boundary():
    """21:30 UTC 10 ноября — уже 11 ноября в Москве."""
    now = datetime(2026, 11, 10, 21, 30, tzinfo=UTC)
    hack = _hack(starts_on=date(2026, 11, 8), ends_on=date(2026, 11, 10))
    assert "Хакатон уже прошёл" in _facts(hack, now=now).flags
    hack = _hack(starts_on=date(2026, 11, 11), ends_on=date(2026, 11, 12))
    assert "Хакатон уже начался" not in _facts(hack, now=now).flags  # стартует сегодня (МСК)
    # дата регистрации без времени = 23:59 МСК 10 ноября — уже прошла
    assert "Регистрация уже закрыта" in _facts(ai_reg="2026-11-10", now=now).flags


def test_no_dates_flag():
    f = _facts(_hack(starts_on=None, ends_on=None))
    assert "Нет дат проведения" in f.flags
    assert "Нет дат проведения" not in _facts(_hack(starts_on=None)).flags


def test_no_registration_url_and_empty_description_flags():
    f = _facts(_hack(registration_url=" ", description="Коротко о хакатоне."))
    assert "Нет ссылки на регистрацию" in f.flags
    assert "Пустое описание" in f.flags


def test_all_flags_texts_and_order():
    f = _facts(
        _hack(starts_on=None, ends_on=None, registration_url="", description=""),
    )
    assert f.flags == [
        "Нет даты окончания регистрации",
        "Нет дат проведения",
        "Нет ссылки на регистрацию",
        "Пустое описание",
    ]
    assert set(f.flags) <= ALL_FLAGS


def test_aggregator_registration_url_flag():
    f = _facts(_hack(registration_url="https://hackrus.ru/137401"))
    assert "Регистрация ведёт на агрегатор, а не к организатору" in f.flags
    assert "Нет ссылки на регистрацию" not in f.flags
    assert "Регистрация ведёт на агрегатор, а не к организатору" not in _facts(_hack()).flags


def test_registration_url_without_scheme_is_not_called_aggregator():
    f = _facts(_hack(registration_url="forms.yandex.ru/u/abc"))
    assert "Нет ссылки на регистрацию" in f.flags
    assert "Регистрация ведёт на агрегатор, а не к организатору" not in f.flags
