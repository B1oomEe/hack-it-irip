"""Тексты бота: чистые функции, обычный текст (без parse_mode), по-русски, время по МСК."""

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

from hackit.clock import to_msk

TG_TEXT_LIMIT = 4096  # предел длины текста сообщения Telegram

_MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"]


@dataclass(frozen=True)
class Button:
    text: str
    callback_data: str | None = None
    url: str | None = None
    web_app_url: str | None = None  # кнопка, открывающая мини-апп (WebAppInfo), — только в личке


@dataclass(frozen=True)
class Msg:
    text: str
    buttons: list[list[Button]] | None = None


def fmt_dt(dt: datetime) -> str:
    """12 ноя, 23:59 (МСК)."""
    d = to_msk(dt)
    return f"{d.day} {_MONTHS[d.month - 1]}, {d:%H:%M}"


def fmt_day(d: date) -> str:
    """12 ноя."""
    return f"{d.day} {_MONTHS[d.month - 1]}"


def fmt_days(start: date | None, end: date | None) -> str | None:
    """Диапазон дат: «12–14 ноя», «30 ноя – 2 дек», «12 ноя», «с 12 ноя», «до 14 ноя»."""
    if start and end:
        if start == end:
            return fmt_day(start)
        if (start.year, start.month) == (end.year, end.month):
            return f"{start.day}–{fmt_day(end)}"
        return f"{fmt_day(start)} – {fmt_day(end)}"
    if start:
        return f"с {fmt_day(start)}"
    if end:
        return f"до {fmt_day(end)}"
    return None


def _when(dt: datetime | None) -> str:
    return fmt_dt(dt) if dt else "без дедлайна"


def msg_to_payload(msg: Msg) -> dict:
    payload: dict = {"text": msg.text}
    if msg.buttons:
        payload["buttons"] = [
            [
                {
                    "text": b.text,
                    **({"callback_data": b.callback_data} if b.callback_data else {}),
                    **({"url": b.url} if b.url else {}),
                    **({"web_app_url": b.web_app_url} if b.web_app_url else {}),
                }
                for b in row
            ]
            for row in msg.buttons
        ]
    return payload


def payload_to_msg(d: dict) -> Msg:
    rows = d.get("buttons")
    buttons = (
        [
            [
                Button(b["text"], b.get("callback_data"), b.get("url"), b.get("web_app_url"))
                for b in row
            ]
            for row in rows
        ]
        if rows
        else None
    )
    return Msg(d["text"], buttons)


def _lines(*lines: str | None) -> str:
    return "\n".join(x for x in lines if x)


def _clip(text: str, limit: int = TG_TEXT_LIMIT) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def reminder(
    team_name: str,
    hack_title: str,
    event_title: str,
    due_at: datetime | None,
    action_url: str | None,
    state_id: int,
) -> Msg:
    deadline = f"до {fmt_dt(due_at)}" if due_at else "без дедлайна"
    text = _lines(
        f"⏰ «{hack_title}» · команда «{team_name}»",
        f"Нужно: {event_title} ({deadline})",
        f"👉 {action_url}" if action_url else None,
    )
    return Msg(
        text,
        [
            [
                Button("✅ Сделал", callback_data=f"mark:done:{state_id}"),
                Button("⏰ Отложить до вечера", callback_data=f"mark:snooze:{state_id}"),
            ]
        ],
    )


def reminder_done(event_title: str) -> Msg:
    return Msg(f"✅ Сделано: {event_title}")


def milestone(team_name: str, hack_title: str, event_title: str, at: datetime) -> Msg:
    return Msg(
        _lines(
            f"📌 «{hack_title}» · команда «{team_name}»",
            f"{event_title} — {fmt_dt(at)}",
        )
    )


def group_summary(
    hack_title: str,
    event_title: str,
    due_at: datetime,
    action_url: str | None,
    done: list[str],
    not_done: list[str],
    not_started: list[str],
    now: datetime,
) -> Msg:
    due = to_msk(due_at)
    today = to_msk(now).date()
    if due.date() == today:
        when = f"сегодня в {due:%H:%M}"
    elif due.date() == today + timedelta(days=1):
        when = f"завтра в {due:%H:%M}"
    else:
        when = f"{due.day} {_MONTHS[due.month - 1]} в {due:%H:%M}"
    text = _lines(
        f"⏰ «{hack_title}»: {when} закрывается {event_title}",
        f"👉 {action_url}" if action_url else None,
        f"✅ Отметились: {', '.join(done)}" if done else None,
        f"❌ Не отметились: {', '.join(not_done)}" if not_done else None,
        f"🤖 Не запустили бота: {', '.join(not_started)}" if not_started else None,
    )
    return Msg(text)


def team_summary(
    hack_title: str, event_title: str, due_at: datetime | None, assignee: str, done: bool
) -> Msg:
    status = "уже сделано ✅" if done else "ещё не сделано"
    return Msg(
        _lines(
            f"⏰ «{hack_title}»: {event_title} (до {fmt_dt(due_at)})"
            if due_at
            else f"⏰ «{hack_title}»: {event_title}",
            f"Ответственный {assignee}, {status}",
        )
    )


def participating_announce(
    team_name: str,
    hack_title: str,
    roster: list[str],
    cases: list[str],
    action_url: str | None,
) -> Msg:
    return Msg(
        _lines(
            f"🚀 Команда «{team_name}» участвует в «{hack_title}»!",
            f"Состав: {', '.join(roster)}" if roster else None,
            f"Кейс: {', '.join(cases)}" if cases else None,
            f"👉 {action_url}" if action_url else None,
        )
    )


def deadline_moved(
    team_name: str, hack_title: str, event_title: str, old: datetime | None, new: datetime | None
) -> Msg:
    return Msg(
        _lines(
            f"📅 «{hack_title}» · команда «{team_name}»",
            f"Дедлайн «{event_title}» изменился: {_when(old)} → {_when(new)}",
        )
    )


def override_question(
    team_event_id: int,
    hack_title: str,
    event_title: str,
    team_due: datetime | None,
    pool_due: datetime | None,
) -> Msg:
    return Msg(
        _lines(
            f"📅 «{hack_title}»: организатор изменил дедлайн «{event_title}».",
            f"У вас: {_when(team_due)}",
            f"Новый: {_when(pool_due)}",
            "Какой оставить?",
        ),
        [
            [
                Button("Оставить мой", callback_data=f"ovr:keep:{team_event_id}"),
                Button("Взять новый", callback_data=f"ovr:take:{team_event_id}"),
            ]
        ],
    )


@dataclass(frozen=True)
class BriefText:
    """Досье хака для анонса и сообщения суперадмину (готовые строки, см. domain.briefs)."""

    dates: str | None  # «12–14 ноя»
    registration: str | None  # «до 10 ноя, через 3 дн.» / «закрыта»
    verdict: str  # «Брать» / «Подумать» / «Мимо»
    verdict_reason: str
    summary: str
    flags: list[str] = field(default_factory=list)


def _brief_lines(brief: BriefText) -> list[str | None]:
    when = " · ".join(
        x
        for x in (
            f"🗓 {brief.dates}" if brief.dates else None,
            f"⏳ Регистрация {brief.registration}" if brief.registration else None,
        )
        if x
    )
    verdict = f"🧭 ИИ: {brief.verdict}"
    if brief.verdict_reason:
        verdict += f" — {brief.verdict_reason}"
    return [
        when,
        verdict,
        brief.summary,
        f"⚠️ {'; '.join(brief.flags)}" if brief.flags else None,
    ]


def review_request(
    hack_id: int,
    title: str,
    submitter: str,
    *,
    source_url: str | None = None,
    brief: BriefText | None = None,
    note: str | None = None,
) -> Msg:
    """Суперадмину: новый хак на ревью. С досье — сводка (строки без данных пропускаются),
    без досье — прежний текст и «ИИ-досье не собралось». `note` — строка «⚠️ …» перед
    ссылкой (почему хак не опубликован сам)."""
    buttons = [
        [
            Button("✅ Одобрить", callback_data=f"rev:ok:{hack_id}"),
            Button("🚫 Отклонить", callback_data=f"rev:no:{hack_id}"),
        ]
    ]
    if brief is None:
        head = [
            f"🆕 {submitter} предлагает хакатон «{title}». Одобрить для общего каталога?",
            "ИИ-досье не собралось",
        ]
    else:
        head = [f"🆕 {submitter} предлагает «{title}»", *_brief_lines(brief)]
    text = _lines(*head, f"⚠️ {note}" if note else None, f"🔗 {source_url}" if source_url else None)
    return Msg(_clip(text), buttons)


def old_edition_notice(team_name: str, hack_title: str, edition: str, closed: str) -> Msg:
    """Капитану: взятый командой хак оказался прошлым выпуском и убран из каталога
    (уведомление о разовой правке каталога)."""
    return Msg(
        f"ℹ️ «{hack_title}», который взяла команда «{team_name}», оказался прошлым выпуском: "
        f"это {edition}, регистрация закрылась {closed}. Мы убрали его из каталога.\n"
        "Участие команды и её ивенты остаются как были — решите сами, нужен ли он вам. "
        "Простите за путаницу!"
    )


def hack_announce(
    hack_id: int,
    title: str,
    submitter: str | None,
    *,
    source_url: str | None = None,
    brief: BriefText | None = None,
    captain_teams: Sequence[tuple[int, str]] = (),
    has_team: bool = False,
    can_unpublish: bool = False,
) -> Msg:
    """Всем: новый хак в каталоге. Шапка и досье — как в review_request; submitter=None —
    хак из ленты («Новый хакатон»). captain_teams — пары (team_id, имя) команд, где
    получатель капитан: по кнопке «Берём» на команду. Последняя строка — подпись по роли,
    её не съедает обрезка длинного досье."""
    if brief is None:
        who = f"{submitter} предлагает хакатон" if submitter else "Новый хакатон"
        head = [f"🆕 {who} «{title}»", "ИИ-досье не собралось"]
    else:
        who = f"{submitter} предлагает" if submitter else "Новый хакатон"
        head = [f"🆕 {who} «{title}»", *_brief_lines(brief)]
    body = _lines(*head, f"🔗 {source_url}" if source_url else None)
    if captain_teams:
        footer = "Берёте? Хак закрепится за командой."
    elif has_team:
        footer = "Брать ли хак, решает капитан команды."
    else:
        footer = "Чтобы брать хаки, создай команду в Mini App — можно из одного человека."
    text = _clip(body, TG_TEXT_LIMIT - len(footer) - 1) + "\n" + footer

    # callback_data — f-строками: notify не зависит от bot (формат как в bot.callbacks)
    if len(captain_teams) == 1:
        ((team_id, _name),) = captain_teams
        buttons = [[Button("✅ Берём", callback_data=f"take:{team_id}:{hack_id}")]]
    else:
        buttons = [
            [Button(f"✅ Берём в «{name}»", callback_data=f"take:{team_id}:{hack_id}")]
            for team_id, name in captain_teams
        ]
    if can_unpublish:
        buttons.append([Button("🚫 Снять с каталога", callback_data=f"rev:no:{hack_id}")])
    return Msg(text, buttons or None)


def review_result(title: str, approved: bool) -> Msg:
    if approved:
        return Msg(f"✅ Хакатон «{title}» одобрен и добавлен в каталог.")
    return Msg(f"🚫 Хакатон «{title}» отклонён.")


def team_invite(invitation_id: int, team_name: str, captain: str) -> Msg:
    return Msg(
        f"👥 {captain} приглашает вас в команду «{team_name}».",
        [
            [
                Button("Принять", callback_data=f"inv:acc:{invitation_id}"),
                Button("Отклонить", callback_data=f"inv:dec:{invitation_id}"),
            ]
        ],
    )


def team_join_welcome(team_name: str, hack_titles: Sequence[str], miniapp_url: str | None) -> Msg:
    """Новичку после принятия приглашения: хаки команды в работе и кнопка «Открыть Дела»
    (мини-апп на `/my`; без адреса — без кнопки)."""
    if hack_titles:
        body = f"Команда в деле: {', '.join(hack_titles)}. Что сделать — в Делах."
    else:
        body = "Хаков в работе пока нет — их выбирает капитан в Пуле."
    buttons = [[Button("Открыть Дела", web_app_url=miniapp_url)]] if miniapp_url else None
    return Msg(_clip(f"👋 Ты в команде «{team_name}». {body}"), buttons)


def team_join_captain(name: str, team_name: str, hack_titles: Sequence[str]) -> Msg:
    """Капитану: новичок вступил и добавлен в составы хаков в работе (без хаков — без хвоста)."""
    tail = f" и добавлен(а) в составы: {', '.join(hack_titles)}" if hack_titles else ""
    return Msg(_clip(f"{name} вступил(а) в «{team_name}»{tail}."))


def date_proposal(
    proposal_id: int,
    proposer: str,
    hack_title: str,
    event_title: str,
    old_due: datetime | None,
    new_due: datetime | None,
    comment: str | None,
) -> Msg:
    return Msg(
        _lines(
            f"📅 {proposer} предлагает поменять дату в «{hack_title}»:",
            f"{event_title}: {_when(old_due)} → {_when(new_due)}",
            f"Комментарий: {comment}" if comment else None,
        ),
        [
            [
                Button("Принять", callback_data=f"prop:ok:{proposal_id}"),
                Button("Отклонить", callback_data=f"prop:no:{proposal_id}"),
            ]
        ],
    )


def important_note(
    author: str, hack_title: str, kind: str, title_or_text: str, url: str | None
) -> Msg:
    what = "ссылку" if kind == "link" else "заметку"
    return Msg(
        _clip(
            _lines(
                f"📌 {author} добавил {what} к «{hack_title}»:",
                title_or_text,
                f"🔗 {url}" if url else None,
            )
        )
    )


def prize_post(team_name: str, hack_title: str, place: int | str) -> Msg:
    medal = {"1": "🥇", "2": "🥈", "3": "🥉"}.get(str(place), "🏆")
    return Msg(f"{medal} Команда «{team_name}» заняла {place} место в «{hack_title}»! Поздравляем!")


def post_failed(team_name: str, hack_title: str, reason: str) -> Msg:
    """R39: пост в чат команды не отправился (капитану в личку)."""
    return Msg(
        _lines(
            f"Пост не удалось отправить: «{hack_title}» · команда «{team_name}».",
            f"Причина: {reason}",
            "Опросы тоже не отправлены. Создайте пост заново в мини-аппе.",
        )
    )
