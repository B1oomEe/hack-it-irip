from hackit.notify.messages import (
    Button,
    Msg,
    deadline_moved,
    group_summary,
    hack_announce,
    msg_to_payload,
    override_question,
    payload_to_msg,
    reminder,
    team_invite,
    team_join_captain,
    team_join_welcome,
)
from tests.helpers import msk


def test_group_summary_matches_spec_format():
    m = group_summary(
        "Цифровой прорыв",
        "регистрация",
        msk(2026, 11, 10, 23, 59),
        "https://x.ru/reg",
        done=["Рома", "Дима"],
        not_done=["Вася", "Петя"],
        not_started=[],
        now=msk(2026, 11, 9, 12, 0),
    )
    assert m.text.splitlines()[:4] == [
        "⏰ «Цифровой прорыв»: завтра в 23:59 закрывается регистрация",
        "👉 https://x.ru/reg",
        "✅ Отметились: Рома, Дима",
        "❌ Не отметились: Вася, Петя",
    ]


def test_group_summary_today_and_not_started():
    m = group_summary(
        "Хак", "сдача", msk(2026, 11, 9, 18, 0), None,
        done=[], not_done=["Вася"], not_started=["Петя"], now=msk(2026, 11, 9, 15, 0),
    )  # fmt: skip
    assert m.text.splitlines() == [
        "⏰ «Хак»: сегодня в 18:00 закрывается сдача",
        "❌ Не отметились: Вася",
        "🤖 Не запустили бота: Петя",
    ]


def test_group_summary_later_date():
    m = group_summary(
        "Хак", "сдача", msk(2026, 11, 12, 23, 59), None, [], ["А"], [], msk(2026, 11, 9)
    )
    assert m.text.startswith("⏰ «Хак»: 12 ноя в 23:59 закрывается сдача")


def test_reminder_has_done_and_snooze_buttons():
    m = reminder("Бетон", "Хак", "Регистрация", msk(2026, 11, 10, 23, 59), None, state_id=7)
    assert [b.callback_data for b in m.buttons[0]] == ["mark:done:7", "mark:snooze:7"]


def test_reminder_mentions_team_name():
    assert "Бетон" in reminder("Бетон", "Хак", "Регистрация", None, None, 1).text


def test_reminder_has_action_link_and_date():
    m = reminder("Б", "Хак", "Рег", msk(2026, 11, 12, 23, 59), "https://x.ru", 1)
    assert "12 ноя, 23:59" in m.text and "https://x.ru" in m.text


def test_deadline_moved_and_buttons():
    m = deadline_moved("Б", "Хак", "Рег", msk(2026, 11, 10, 23, 59), msk(2026, 11, 12, 23, 59))
    assert "10 ноя, 23:59" in m.text and "12 ноя, 23:59" in m.text
    m = override_question(5, "Хак", "Рег", msk(2026, 11, 10, 23, 59), msk(2026, 11, 12, 23, 59))
    assert [b.callback_data for b in m.buttons[0]] == ["ovr:keep:5", "ovr:take:5"]
    m = team_invite(3, "Бетон", "Рома")
    assert [b.callback_data for b in m.buttons[0]] == ["inv:acc:3", "inv:dec:3"]


def test_payload_roundtrip():
    m = Msg("hi", [[Button("a", callback_data="x"), Button("b", url="https://u")]])
    p = msg_to_payload(m)
    assert p == {
        "text": "hi",
        "buttons": [[{"text": "a", "callback_data": "x"}, {"text": "b", "url": "https://u"}]],
    }
    assert payload_to_msg(p) == m
    assert payload_to_msg(msg_to_payload(Msg("t"))) == Msg("t")


def test_button_web_app_url_roundtrip():
    m = Msg("hi", [[Button("Открыть Дела", web_app_url="https://app.example/my")]])
    p = msg_to_payload(m)
    assert p["buttons"] == [[{"text": "Открыть Дела", "web_app_url": "https://app.example/my"}]]
    assert payload_to_msg(p) == m


def test_team_join_texts():
    m = team_join_welcome("Бетон", ["Хак А", "Хак Б"], "https://app.example/my")
    assert m.text == "👋 Ты в команде «Бетон». Команда в деле: Хак А, Хак Б. Что сделать — в Делах."
    assert m.buttons == [[Button("Открыть Дела", web_app_url="https://app.example/my")]]
    empty = team_join_welcome("Бетон", [], None)
    assert empty.text == (
        "👋 Ты в команде «Бетон». Хаков в работе пока нет — их выбирает капитан в Пуле."
    )
    assert empty.buttons is None  # без адреса мини-аппа кнопки нет
    cap = team_join_captain("Рома", "Бетон", ["Хак А", "Хак Б"])
    assert cap.text == "Рома вступил(а) в «Бетон» и добавлен(а) в составы: Хак А, Хак Б."
    assert team_join_captain("Рома", "Бетон", []).text == "Рома вступил(а) в «Бетон»."


def test_important_note_clipped_to_telegram_limit():
    from hackit.notify.messages import important_note

    msg = important_note("Дима", "Хак", "note", "я" * 10_000, "https://x.ru/" + "a" * 50)
    assert len(msg.text) == 4096 and msg.text.endswith("…")
    short = important_note("Дима", "Хак", "note", "коротко", None)
    assert short.text.endswith("коротко")


def test_review_request_has_source_url_line():
    from hackit.notify.messages import review_request

    msg = review_request(5, "Хак", "Дима", source_url="https://x.ru/h")
    assert msg.text.splitlines()[-1] == "🔗 https://x.ru/h"
    assert "🔗" not in review_request(5, "Хак", "Дима").text


def _brief(**kw):
    from hackit.notify.messages import BriefText

    fields = {
        "dates": "12–14 ноя",
        "registration": "до 10 ноя, через 3 дн.",
        "verdict": "Брать",
        "verdict_reason": "Приз большой, кейсы по нашему стеку",
        "summary": "Онлайн-хакатон по ИИ для городов.",
        "flags": ["Нет ссылки на регистрацию", "Мало призов"],
    }
    return BriefText(**{**fields, **kw})


def test_review_request_with_brief_layout():
    from hackit.notify.messages import review_request

    msg = review_request(5, "Хак", "Дима", source_url="https://x.ru/h", brief=_brief())
    assert msg.text.splitlines() == [
        "🆕 Дима предлагает «Хак»",
        "🗓 12–14 ноя · ⏳ Регистрация до 10 ноя, через 3 дн.",
        "🧭 ИИ: Брать — Приз большой, кейсы по нашему стеку",
        "Онлайн-хакатон по ИИ для городов.",
        "⚠️ Нет ссылки на регистрацию; Мало призов",
        "🔗 https://x.ru/h",
    ]
    assert [b.callback_data for b in msg.buttons[0]] == ["rev:ok:5", "rev:no:5"]


def test_review_request_with_brief_skips_empty_lines():
    from hackit.notify.messages import review_request

    brief = _brief(dates=None, registration=None, summary="", flags=[])
    msg = review_request(5, "Хак", "Дима", brief=brief)
    assert msg.text.splitlines() == [
        "🆕 Дима предлагает «Хак»",
        "🧭 ИИ: Брать — Приз большой, кейсы по нашему стеку",
    ]
    only_reg = review_request(5, "Хак", "Дима", brief=_brief(dates=None, registration="закрыта"))
    assert only_reg.text.splitlines()[1] == "⏳ Регистрация закрыта"
    only_dates = review_request(5, "Хак", "Дима", brief=_brief(registration=None))
    assert only_dates.text.splitlines()[1] == "🗓 12–14 ноя"
    no_reason = review_request(5, "Хак", "Дима", brief=_brief(verdict_reason=""))
    assert no_reason.text.splitlines()[2] == "🧭 ИИ: Брать"


def test_review_request_without_brief():
    from hackit.notify.messages import review_request

    msg = review_request(5, "Хак", "Дима", source_url="https://x.ru/h")
    assert msg.text.splitlines() == [
        "🆕 Дима предлагает хакатон «Хак». Одобрить для общего каталога?",
        "ИИ-досье не собралось",
        "🔗 https://x.ru/h",
    ]
    assert [b.callback_data for b in msg.buttons[0]] == ["rev:ok:5", "rev:no:5"]


NO_TEAM = "Чтобы брать хаки, создай команду в Mini App — можно из одного человека."
CAPTAIN_DECIDES = "Брать ли хак, решает капитан команды."


def test_hack_announce_with_brief_layout():
    msg = hack_announce(5, "Хак", "Дима", source_url="https://x.ru/h", brief=_brief())
    assert msg.text.splitlines() == [
        "🆕 Дима предлагает «Хак»",
        "🗓 12–14 ноя · ⏳ Регистрация до 10 ноя, через 3 дн.",
        "🧭 ИИ: Брать — Приз большой, кейсы по нашему стеку",
        "Онлайн-хакатон по ИИ для городов.",
        "⚠️ Нет ссылки на регистрацию; Мало призов",
        "🔗 https://x.ru/h",
        NO_TEAM,
    ]
    assert msg.buttons is None


def test_hack_announce_without_brief_head():
    msg = hack_announce(5, "Хак", "Дима")
    assert msg.text.splitlines() == [
        "🆕 Дима предлагает хакатон «Хак»",
        "ИИ-досье не собралось",
        NO_TEAM,
    ]


def test_hack_announce_from_feed_has_no_submitter():
    assert hack_announce(5, "Хак", None).text.startswith("🆕 Новый хакатон «Хак»\nИИ-досье")
    with_brief = hack_announce(5, "Хак", None, brief=_brief())
    assert with_brief.text.splitlines()[0] == "🆕 Новый хакатон «Хак»"


def test_hack_announce_single_captain_team_one_button():
    msg = hack_announce(5, "Хак", "Дима", captain_teams=[(7, "Альфа")], has_team=True)
    assert msg.buttons == [[Button("✅ Берём", callback_data="take:7:5")]]
    assert msg.text.endswith("Берёте? Хак закрепится за командой.")


def test_hack_announce_several_captain_teams_button_per_team():
    teams = [(7, "Альфа"), (9, "Бета")]
    msg = hack_announce(5, "Хак", "Дима", captain_teams=teams, has_team=True)
    assert msg.buttons == [
        [Button("✅ Берём в «Альфа»", callback_data="take:7:5")],
        [Button("✅ Берём в «Бета»", callback_data="take:9:5")],
    ]


def test_hack_announce_member_without_captaincy():
    msg = hack_announce(5, "Хак", "Дима", has_team=True)
    assert msg.buttons is None
    assert msg.text.endswith(CAPTAIN_DECIDES)


def test_hack_announce_without_team():
    msg = hack_announce(5, "Хак", "Дима")
    assert msg.buttons is None
    assert msg.text.endswith(NO_TEAM)


def test_hack_announce_superadmin_unpublish_button_last():
    msg = hack_announce(
        5, "Хак", "Дима", captain_teams=[(7, "А")], has_team=True, can_unpublish=True
    )
    assert msg.buttons == [
        [Button("✅ Берём", callback_data="take:7:5")],
        [Button("🚫 Снять с каталога", callback_data="rev:no:5")],
    ]


def test_hack_announce_long_brief_clipped_keeps_footer():
    msg = hack_announce(5, "Хак", "Дима", brief=_brief(summary="я" * 5000))
    assert len(msg.text) <= 4096
    assert msg.text.endswith("…\n" + NO_TEAM)


def test_fmt_days():
    from datetime import date

    from hackit.notify.messages import fmt_day, fmt_days

    assert fmt_day(date(2026, 11, 12)) == "12 ноя"
    assert fmt_days(date(2026, 11, 12), date(2026, 11, 14)) == "12–14 ноя"
    assert fmt_days(date(2026, 11, 30), date(2026, 12, 2)) == "30 ноя – 2 дек"
    assert fmt_days(date(2026, 12, 30), date(2027, 1, 2)) == "30 дек – 2 янв"
    assert fmt_days(date(2026, 11, 12), date(2026, 11, 12)) == "12 ноя"
    assert fmt_days(date(2026, 11, 12), None) == "с 12 ноя"
    assert fmt_days(None, date(2026, 11, 14)) == "до 14 ноя"
    assert fmt_days(None, None) is None
