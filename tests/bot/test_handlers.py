"""Контрактные тесты бота: красные, пока домен не реализован (NotImplementedError)."""

from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select

from hackit import clock
from hackit.ai.provider import AIError
from hackit.db.models import (
    DateProposal,
    Hackathon,
    Note,
    Outbox,
    Participation,
    Poll,
    PollVote,
    TeamInvitation,
    TeamMember,
)
from hackit.domain.types import (
    EventKind,
    HackathonDraft,
    HackStatus,
    InviteStatus,
    PartStatus,
    ProposalStatus,
)
from hackit.importer.extract import ExtractError
from hackit.notify.messages import payload_to_msg
from tests.factories import (
    make_participation,
    make_pool_hack,
    make_state,
    make_team,
    make_team_event,
    make_user,
)


async def _open_task(session, user, *, kind=EventKind.personal):
    team = await make_team(session, user)
    hack = await make_pool_hack(session, stages=[{"title": "Отбор", "events": []}])
    part = await make_participation(session, team, hack, PartStatus.participating, roster=[user])
    from tests.factories import stages_of

    stage = (await stages_of(session, hack))[0]
    te = await make_team_event(
        session,
        part,
        stage=stage,
        title="Подать заявку",
        kind=kind,
        due_at=clock.now() + timedelta(days=2),
    )
    state = await make_state(session, te, user)
    return team, hack, part, te, state


async def test_start_stranger_gets_access_closed(feed, tg_session):
    await feed.message(5_000_001, "/start")
    assert tg_session.texts == ["Доступ закрыт"]


async def test_start_member_gets_miniapp_button(feed, tg_session, session):
    user = await make_user(session)
    await feed.message(user.tg_id, "/start")
    (sent,) = tg_session.named("SendMessage")
    button = sent.reply_markup.inline_keyboard[0][0]
    assert button.web_app.url == "https://example.com"


async def test_mark_done_edits_message(feed, tg_session, session):
    user = await make_user(session)
    *_, state = await _open_task(session, user)
    await feed.callback(user.tg_id, f"mark:done:{state.id}")
    (edit,) = tg_session.named("EditMessageText")
    assert edit.text == "✅ Сделано: Подать заявку"
    await session.refresh(state)
    assert state.done_at is not None


async def test_snooze_replies_with_time(feed, tg_session, session):
    user = await make_user(session)
    *_, state = await _open_task(session, user)
    await feed.callback(user.tg_id, f"mark:snooze:{state.id}")
    (answer,) = tg_session.named("AnswerCallbackQuery")
    assert answer.text.startswith("Напомню в ")
    assert answer.text.removeprefix("Напомню в ") in ("20:00", "09:00")


async def test_bindchat_by_non_captain_refused(feed, tg_session, session):
    captain = await make_user(session)
    member = await make_user(session)
    await make_team(session, captain, [member])
    await feed.message(member.tg_id, "/bindchat", chat_id=-100, chat_type="supergroup")
    assert tg_session.texts == ["Только капитан команды"]


async def test_bindchat_in_private_chat_refused(feed, tg_session, session):
    captain = await make_user(session)
    await make_team(session, captain)
    await feed.message(captain.tg_id, "/bindchat")
    assert tg_session.texts == ["Команду нужно отправить в группе команды"]


async def test_bindchat_single_team_binds(feed, tg_session, session):
    captain = await make_user(session)
    team = await make_team(session, captain)
    await feed.message(captain.tg_id, "/bindchat", chat_id=-100, chat_type="group")
    await session.refresh(team)
    assert team.chat_id == -100


async def test_bindchat_multi_team_offers_choice(feed, tg_session, session):
    captain = await make_user(session)
    t1 = await make_team(session, captain)
    t2 = await make_team(session, captain)
    await feed.message(captain.tg_id, "/bindchat", chat_id=-100, chat_type="group")
    (sent,) = tg_session.named("SendMessage")
    data = {b.callback_data for row in sent.reply_markup.inline_keyboard for b in row}
    assert data == {f"bind:{t1.id}", f"bind:{t2.id}"}


async def test_forward_flow_creates_note(feed, tg_session, session):
    user = await make_user(session)
    _, _, part, *_ = await _open_task(session, user)
    url = "https://example.com/materials"
    await feed.message(
        user.tg_id,
        f"Глянь {url}",
        entities=[{"type": "url", "offset": 6, "length": len(url)}],
    )
    (ask,) = tg_session.named("SendMessage")
    assert ask.reply_markup.inline_keyboard[0][0].callback_data == f"fwd:part:{part.id}"
    await feed.callback(user.tg_id, f"fwd:part:{part.id}")
    await feed.callback(user.tg_id, "fwd:kind:link")
    note = await session.scalar(select(Note).where(Note.participation_id == part.id))
    assert note is not None and note.url == url


async def test_add_command_reports_duplicate(feed, tg_session, session, monkeypatch):
    user = await make_user(session)
    url = "https://example.com/dup-hack"
    hack = await make_pool_hack(session, stages=[], source_url=url, title="Дубль")
    draft = HackathonDraft(title="Дубль", starts_on="2026-11-01", ends_on="2026-11-02")

    async def fake_extract(_url, _llm):
        return draft

    monkeypatch.setattr("hackit.importer.extract.extract", fake_extract)
    await feed.message(user.tg_id, f"/add {url}")
    assert hack.title in tg_session.texts[-1]
    assert tg_session.texts[-1].startswith("Уже есть")


async def test_poll_answer_recorded(feed, session):
    user = await make_user(session)
    team = await make_team(session, user)
    hack = await make_pool_hack(session, stages=[])
    part = await make_participation(session, team, hack, PartStatus.participating, roster=[user])
    poll = Poll(
        participation_id=part.id,
        tg_poll_id="poll-1",
        tg_message_id=1,
        kind="interest",
        options=[{"label": "Да", "case_id": None}, {"label": "Нет", "case_id": None}],
    )
    session.add(poll)
    await session.flush()
    await feed.poll_answer(user.tg_id, "poll-1", [0])
    vote = await session.scalar(select(PollVote).where(PollVote.poll_id == poll.id))
    assert vote is not None and vote.option_ids == [0]


@pytest.mark.parametrize("data", ["mark:done:1", "inv:acc:1"])
async def test_stranger_callback_denied(feed, tg_session, data):
    """Не из вайтлиста — отказ (зависит от people.actor_for)."""
    await feed.callback(5_000_002, data)
    (answer,) = tg_session.named("AnswerCallbackQuery")
    assert answer.text == "Доступ закрыт" and answer.show_alert


@pytest.mark.parametrize("text", ["/my", "/start", "/add https://example.com/x"])
async def test_bot_silent_in_group_for_personal_commands(feed, tg_session, session, text):
    user = await make_user(session)
    await feed.message(user.tg_id, text, chat_id=-100, chat_type="supergroup")
    await feed.message(5_000_003, text, chat_id=-100, chat_type="supergroup")
    assert tg_session.calls == []


async def test_bindchat_stranger_in_group_ignored(feed, tg_session):
    await feed.message(5_000_004, "/bindchat", chat_id=-100, chat_type="supergroup")
    assert tg_session.calls == []


SUPERADMIN = 999_000


async def _superadmin(session):
    return await make_user(session, tg_id=SUPERADMIN, display_name="Admin")


async def _invitation(session):
    captain = await make_user(session)
    invitee = await make_user(session)
    team = await make_team(session, captain)
    inv = TeamInvitation(team_id=team.id, user_id=invitee.id, invited_by=captain.id)
    session.add(inv)
    await session.flush()
    return team, invitee, inv


async def test_inv_accept_adds_member(feed, tg_session, session):
    team, invitee, inv = await _invitation(session)
    await feed.callback(invitee.tg_id, f"inv:acc:{inv.id}")
    (edit,) = tg_session.named("EditMessageText")
    assert edit.text == "старый текст\n\nПриглашение принято ✅"  # исходный текст сохраняется
    await session.refresh(inv)
    assert inv.status == InviteStatus.accepted
    member = await session.scalar(
        select(TeamMember).where(TeamMember.team_id == team.id, TeamMember.user_id == invitee.id)
    )
    assert member is not None
    # приветствие новичку с кнопкой мини-аппа на «Дела» (Task 39a)
    welcome = await session.scalar(select(Outbox).where(Outbox.dedup_key == f"join:{inv.id}"))
    assert welcome is not None and welcome.chat_id == invitee.tg_id
    [[button]] = payload_to_msg(welcome.payload).buttons
    assert (button.text, button.web_app_url) == ("Открыть Дела", "https://example.com/my")


async def test_inv_decline(feed, tg_session, session):
    _, invitee, inv = await _invitation(session)
    await feed.callback(invitee.tg_id, f"inv:dec:{inv.id}")
    assert tg_session.named("EditMessageText")[0].text == "старый текст\n\nПриглашение отклонено"
    await session.refresh(inv)
    assert inv.status == InviteStatus.declined


async def test_inv_for_someone_else_refused(feed, tg_session, session):
    _, _, inv = await _invitation(session)
    intruder = await make_user(session)
    await feed.callback(intruder.tg_id, f"inv:acc:{inv.id}")
    (answer,) = tg_session.named("AnswerCallbackQuery")
    assert (
        answer.show_alert
    )  # (откат сессии в middleware сносит тестовые данные — состояние не проверяем)


@pytest.mark.parametrize(
    ("arg", "status", "text"),
    [("ok", HackStatus.pool, "Опубликовано ✅"), ("no", HackStatus.rejected, "Отклонено 🚫")],
)
async def test_rev_superadmin_decides(feed, tg_session, session, arg, status, text):
    await _superadmin(session)
    hack = await make_pool_hack(session, stages=[], status=HackStatus.review)
    await feed.callback(SUPERADMIN, f"rev:{arg}:{hack.id}")
    # исходный текст (название, автор, ссылка) остаётся, решение дописывается с названием
    edited = tg_session.named("EditMessageText")[0].text
    assert edited == f"старый текст\n\n{text} «{hack.title}»"
    await session.refresh(hack)
    assert hack.status == status


async def test_rev_ok_closed_hack_goes_to_archive(feed, tg_session, session):
    await _superadmin(session)
    hack = await make_pool_hack(
        session,
        stages=[],
        status=HackStatus.review,
        registration_closes_at=clock.now() - timedelta(days=1),
    )
    await feed.callback(SUPERADMIN, f"rev:ok:{hack.id}")
    edited = tg_session.named("EditMessageText")[0].text
    assert edited == f"старый текст\n\nРегистрация закрыта — хак в архиве «{hack.title}»"
    await session.refresh(hack)
    assert hack.status == HackStatus.archived


async def test_rev_by_regular_user_refused(feed, tg_session, session):
    user = await make_user(session)
    hack = await make_pool_hack(session, stages=[], status=HackStatus.review)
    await feed.callback(user.tg_id, f"rev:ok:{hack.id}")
    (answer,) = tg_session.named("AnswerCallbackQuery")
    assert answer.show_alert


async def test_take_captain_attaches_hack(feed, tg_session, session):
    cap = await make_user(session)
    team = await make_team(session, cap)  # команда из одного человека
    hack = await make_pool_hack(session, stages=[])
    await feed.callback(cap.tg_id, f"take:{team.id}:{hack.id}")
    edited = tg_session.named("EditMessageText")[0]
    assert edited.text == f"старый текст\n\n✅ Закреплено за «{team.name}»"
    part = await session.scalar(select(Participation).where(Participation.hackathon_id == hack.id))
    assert (part.team_id, part.status) == (team.id, PartStatus.considering)


async def test_take_keeps_other_team_buttons(feed, tg_session, session):
    cap = await make_user(session)
    a, b = await make_team(session, cap), await make_team(session, cap)
    hack = await make_pool_hack(session, stages=[])
    kb = {
        "inline_keyboard": [
            [{"text": "A", "callback_data": f"take:{a.id}:{hack.id}"}],
            [{"text": "B", "callback_data": f"take:{b.id}:{hack.id}"}],
        ]
    }
    await feed.callback(cap.tg_id, f"take:{a.id}:{hack.id}", reply_markup=kb)
    markup = tg_session.named("EditMessageText")[0].reply_markup
    assert [[btn.callback_data for btn in row] for row in markup.inline_keyboard] == [
        [f"take:{b.id}:{hack.id}"]
    ]


async def test_take_by_non_captain_refused(feed, tg_session, session):
    cap, member = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [member])
    hack = await make_pool_hack(session, stages=[])
    await feed.callback(member.tg_id, f"take:{team.id}:{hack.id}")
    (answer,) = tg_session.named("AnswerCallbackQuery")
    assert answer.show_alert


async def test_take_twice_shows_conflict(feed, tg_session, session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    hack = await make_pool_hack(session, stages=[])
    await make_participation(session, team, hack)
    await feed.callback(cap.tg_id, f"take:{team.id}:{hack.id}")
    (answer,) = tg_session.named("AnswerCallbackQuery")
    assert answer.show_alert and "уже взяла" in answer.text


async def test_take_archived_hack_refused(feed, tg_session, session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    hack = await make_pool_hack(session, stages=[], status=HackStatus.archived)
    await feed.callback(cap.tg_id, f"take:{team.id}:{hack.id}")
    (answer,) = tg_session.named("AnswerCallbackQuery")
    assert answer.show_alert and answer.text == "Регистрация на хак закрыта"


async def test_take_bad_team_arg(feed, tg_session, session):
    cap = await make_user(session)
    await feed.callback(cap.tg_id, "take:x:5")
    (answer,) = tg_session.named("AnswerCallbackQuery")
    assert answer.show_alert and answer.text == "Нельзя"


async def test_prop_reject_keeps_and_accept_moves_date(feed, tg_session, session):
    captain = await make_user(session)
    _, _, _, te, _ = await _open_task(session, captain)
    old_due = te.due_at
    new_due = old_due + timedelta(days=3)
    accept = DateProposal(team_event_id=te.id, proposer_id=captain.id, new_due_at=new_due)
    reject = DateProposal(
        team_event_id=te.id, proposer_id=captain.id, new_due_at=old_due + timedelta(days=9)
    )
    session.add_all([accept, reject])
    await session.flush()
    await feed.callback(captain.tg_id, f"prop:no:{reject.id}")
    await session.refresh(reject)
    await session.refresh(te)
    assert reject.status == ProposalStatus.rejected and te.due_at == old_due
    await feed.callback(captain.tg_id, f"prop:ok:{accept.id}")
    await session.refresh(accept)
    await session.refresh(te)
    assert accept.status == ProposalStatus.accepted and te.due_at == new_due
    assert [e.text for e in tg_session.named("EditMessageText")] == [
        "старый текст\n\nПредложение отклонено",
        "старый текст\n\nПредложение принято ✅",
    ]


async def test_ovr_keep_then_take(feed, tg_session, session):
    from tests.factories import base_events_of

    captain = await make_user(session)
    team = await make_team(session, captain)
    pool_due = clock.now() + timedelta(days=5)
    hack = await make_pool_hack(
        session,
        stages=[{"title": "Отбор", "events": [{"title": "Заявка", "due_at": pool_due}]}],
    )
    part = await make_participation(session, team, hack, PartStatus.participating, roster=[captain])
    base = (await base_events_of(session, hack))[0]
    mine = clock.now() + timedelta(days=1)
    te = await make_team_event(session, part, base_event=base, due_at=mine, overridden=True)
    await feed.callback(captain.tg_id, f"ovr:keep:{te.id}")
    await session.refresh(te)
    assert te.due_at == mine
    assert tg_session.named("EditMessageText")[-1].text == "старый текст\n\nОставили ваш срок"
    await feed.callback(captain.tg_id, f"ovr:take:{te.id}")
    await session.refresh(te)
    assert te.due_at == pool_due and te.overridden is False
    assert tg_session.named("EditMessageText")[-1].text == "старый текст\n\nВзяли новый срок"


async def test_add_no_cancels_and_yes_submits(feed, tg_session, session, monkeypatch):
    user = await make_user(session)
    url = "https://example.com/new-hack"
    draft = HackathonDraft(title="Новый", starts_on="2026-11-01", ends_on="2026-11-02")

    async def fake_extract(_url, _llm):
        return draft

    async def no_dups(*_a, **_kw):
        return []

    monkeypatch.setattr("hackit.importer.extract.extract", fake_extract)
    monkeypatch.setattr("hackit.importer.dedup.find_duplicates", no_dups)

    await feed.message(user.tg_id, f"/add {url}")
    (ask,) = tg_session.named("SendMessage")
    assert ask.text.splitlines()[-1] == "Добавить в каталог? Как соберу досье — разошлю всем."
    assert {b.callback_data for b in ask.reply_markup.inline_keyboard[0]} == {"add:yes", "add:no"}
    await feed.callback(user.tg_id, "add:no")
    assert await session.scalar(select(Hackathon).where(Hackathon.title == "Новый")) is None

    await feed.message(user.tg_id, f"/add {url}")
    await feed.callback(user.tg_id, "add:yes")
    assert tg_session.named("AnswerCallbackQuery")[-1].text == "Добавлено"
    edited = tg_session.named("EditMessageText")[-1].text
    assert edited == "Добавлено ✅ Как соберу досье — разошлю всем."
    hack = await session.scalar(select(Hackathon).where(Hackathon.title == "Новый"))
    assert hack is not None and hack.status == HackStatus.review
    assert hack.submitted_by == user.id


@pytest.mark.parametrize(("reg", "warned"), [("2020-01-01T10:00", True), ("2099-01-01", False)])
async def test_add_warns_when_registration_closed(
    feed, tg_session, session, monkeypatch, reg, warned
):
    """Дедлайн по черновику прошёл — предупреждаем, но подать всё равно можно."""
    user = await make_user(session)
    draft = HackathonDraft(
        title="Поздно", starts_on="2099-02-01", ends_on="2099-02-02", registration_closes_at=reg
    )

    async def fake_extract(_url, _llm):
        return draft

    async def no_dups(*_a, **_kw):
        return []

    monkeypatch.setattr("hackit.importer.extract.extract", fake_extract)
    monkeypatch.setattr("hackit.importer.dedup.find_duplicates", no_dups)
    await feed.message(user.tg_id, "/add https://example.com/late")
    (ask,) = tg_session.named("SendMessage")
    warning = "Регистрация, похоже, уже закрыта — хак сразу уйдёт в архив"
    assert (warning in ask.text.splitlines()) is warned
    assert ask.text.splitlines()[-1] == "Добавить в каталог? Как соберу досье — разошлю всем."
    assert {b.callback_data for b in ask.reply_markup.inline_keyboard[0]} == {"add:yes", "add:no"}


async def test_add_archived_url_refused_without_extract(feed, tg_session, session, monkeypatch):
    """URL архивного хака: сразу «уже есть в архиве», без разбора страницы и ИИ."""
    user = await make_user(session)
    await make_pool_hack(
        session,
        stages=[],
        title="Прошлый",
        status=HackStatus.archived,
        source_url="https://example.com/old",
    )

    async def no_extract(_url, _llm):
        raise AssertionError("extract не должен вызываться")

    monkeypatch.setattr("hackit.importer.extract.extract", no_extract)
    await feed.message(user.tg_id, "/add https://www.example.com/old/?utm_source=tg")
    assert tg_session.texts == ["Этот хакатон уже есть в архиве: «Прошлый»"]


@pytest.mark.parametrize(
    "exc", [AIError("x"), httpx.ConnectError("x"), ExtractError("Страница не открылась")]
)
async def test_add_extract_failure_reports(feed, tg_session, session, monkeypatch, exc):
    user = await make_user(session)

    async def boom(_url, _llm):
        raise exc

    monkeypatch.setattr("hackit.importer.extract.extract", boom)
    await feed.message(user.tg_id, "/add https://example.com/x")
    assert tg_session.texts == ["Не удалось разобрать страницу"]


async def test_add_bad_url_usage(feed, tg_session, session):
    user = await make_user(session)
    await feed.message(user.tg_id, "/add не-ссылка")
    assert tg_session.texts[-1].startswith("Использование")


async def test_group_migrated_to_supergroup_updates_team_chat(feed, tg_session, session):
    from datetime import UTC, datetime

    captain = await make_user(session)
    team = await make_team(session, captain)
    team.chat_id = -100
    await session.flush()
    await feed._feed(
        message={
            "message_id": 77,
            "date": int(datetime.now(UTC).timestamp()),
            "chat": {"id": -100, "type": "group"},
            "from": feed._user(captain.tg_id),
            "migrate_to_chat_id": -1001234567890,
        }
    )
    await session.refresh(team)
    assert team.chat_id == -1001234567890
    assert tg_session.texts == []  # молча


async def test_add_yes_after_restart_asks_to_start_over(feed, tg_session, session):
    user = await make_user(session)
    await feed.callback(user.tg_id, "add:yes")  # FSM пуст: бот перезапускался
    assert "Начните заново: отправьте /add <ссылка>" in tg_session.texts
    await feed.callback(user.tg_id, "add:no")
    assert "Ок, отменено" in tg_session.texts


# --- /start bind-{id}: привязка чата по ссылке startgroup ---


def _cmd(text: str) -> list[dict]:
    """Entity команды, как её ставит Telegram (до пробела, с упоминанием бота)."""
    return [{"type": "bot_command", "offset": 0, "length": len(text.split()[0])}]


async def _start_in_group(feed, tg_id: int, text: str, chat_id: int = -100) -> None:
    await feed.message(tg_id, text, chat_id=chat_id, chat_type="group", entities=_cmd(text))


async def test_start_bind_by_captain_binds(feed, tg_session, session):
    captain = await make_user(session)
    team = await make_team(session, captain)
    await _start_in_group(feed, captain.tg_id, f"/start bind-{team.id}")
    await session.refresh(team)
    assert team.chat_id == -100
    assert tg_session.texts == [f"Чат привязан к команде «{team.name}»"]


async def test_start_bind_by_non_captain_refused(feed, tg_session, session):
    captain, member = await make_user(session), await make_user(session)
    team = await make_team(session, captain, [member])
    await _start_in_group(feed, member.tg_id, f"/start bind-{team.id}")
    await session.refresh(team)
    assert team.chat_id is None
    assert tg_session.texts == ["Привязать чат может только капитан команды"]


async def test_start_bind_foreign_team_refused(feed, tg_session, session):
    captain, other_captain = await make_user(session), await make_user(session)
    await make_team(session, captain)
    foreign = await make_team(session, other_captain)
    await _start_in_group(feed, captain.tg_id, f"/start bind-{foreign.id}")
    await session.refresh(foreign)
    assert foreign.chat_id is None
    assert tg_session.texts == ["Привязать чат может только капитан команды"]


async def test_start_bind_in_private_ignored(feed, tg_session, session):
    captain = await make_user(session)
    team = await make_team(session, captain)
    await feed.message(captain.tg_id, f"/start bind-{team.id}")
    await session.refresh(team)
    assert team.chat_id is None
    (text,) = tg_session.texts
    assert text.startswith("Привет, ")  # прежний ответ /start в личке


@pytest.mark.parametrize("arg", ["bind-", "bind-abc", "bind-5x", "foo", "bind-1234567890123"])
async def test_start_bind_garbage_arg_ignored(feed, tg_session, session, arg):
    captain = await make_user(session)
    await make_team(session, captain)
    await _start_in_group(feed, captain.tg_id, f"/start {arg}")
    assert tg_session.calls == []


async def test_start_bind_missing_team_or_stranger_silent(feed, tg_session, session):
    captain = await make_user(session)
    team = await make_team(session, captain)
    await _start_in_group(feed, captain.tg_id, f"/start bind-{team.id + 10_000}")
    await _start_in_group(feed, captain.tg_id, "/start bind-99999999999")  # > int4
    await _start_in_group(feed, 5_000_005, f"/start bind-{team.id}")  # не из вайтлиста
    await session.refresh(team)
    assert team.chat_id is None
    assert tg_session.calls == []


async def test_start_bind_with_mention_binds(feed, tg_session, session):
    captain = await make_user(session)
    team = await make_team(session, captain)
    await _start_in_group(feed, captain.tg_id, f"/start@hackit_test_bot bind-{team.id}")
    await session.refresh(team)
    assert team.chat_id == -100
    assert tg_session.texts == [f"Чат привязан к команде «{team.name}»"]


async def test_start_bind_for_other_bot_ignored(feed, tg_session, session):
    captain = await make_user(session)
    team = await make_team(session, captain)
    await _start_in_group(feed, captain.tg_id, f"/start@other_bot bind-{team.id}")
    await session.refresh(team)
    assert team.chat_id is None
    assert tg_session.texts == []


async def test_start_bind_by_superadmin_binds(feed, tg_session, session):
    admin = await _superadmin(session)
    captain = await make_user(session)
    team = await make_team(session, captain)
    await _start_in_group(feed, admin.tg_id, f"/start bind-{team.id}", chat_id=-200)
    await session.refresh(team)
    assert team.chat_id == -200
    assert tg_session.texts == [f"Чат привязан к команде «{team.name}»"]


async def test_open_registration_start_without_invite(feed, settings, tg_session, session):
    from hackit.domain import people

    settings.open_registration = True
    await feed.message(5_000_001, "/start")
    (sent,) = tg_session.named("SendMessage")
    assert sent.reply_markup.inline_keyboard[0][0].web_app.url == settings.public_base_url
    actor = await people.actor_for(session, 5_000_001, settings.superadmin_tg_id)
    assert actor and not actor.is_superadmin


async def test_open_registration_cannot_restore_blocked_user(feed, settings, tg_session, session):
    settings.open_registration = True
    u = await make_user(session, is_active=False)
    await feed.message(u.tg_id, "/start")
    assert tg_session.texts == ["Доступ закрыт"]
    assert not u.is_active
