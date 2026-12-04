from sqlalchemy import select

from hackit.db.models import Poll, PostDraft
from hackit.domain.types import ImageKind, OutboxStatus
from hackit.notify import outbox, sender
from hackit.notify.messages import Msg
from hackit.notify.sender import Blocked, RetryAfter, drain
from tests.factories import make_participation, make_pool_hack, make_team, make_user
from tests.helpers import msk, outbox_row

NOW = msk(2026, 11, 10, 12)


class FakeSender:
    def __init__(self, blocked=(), retry_after=None):
        self.calls: list[tuple] = []
        self.blocked = set(blocked)
        self.retry_after = retry_after
        self._id = 100

    def _check(self, chat_id):
        if chat_id in self.blocked:
            raise Blocked("403")
        if self.retry_after is not None:
            raise RetryAfter(self.retry_after)
        self._id += 1
        return self._id

    async def send_message(self, chat_id, msg: Msg):
        i = self._check(chat_id)
        self.calls.append(("message", chat_id, msg))
        return i

    async def send_photo(self, chat_id, photo, caption, buttons):
        i = self._check(chat_id)
        self.calls.append(("photo", chat_id, photo, caption))
        return i

    async def send_poll(self, chat_id, question, options, allows_multiple):
        i = self._check(chat_id)
        self.calls.append(("poll", chat_id, question, options, allows_multiple))
        return i, f"poll-{i}"

    async def edit(self, chat_id, message_id, msg):
        self._check(chat_id)
        self.calls.append(("edit", chat_id, message_id, msg))


async def _enq(s, key, chat=1, method="message", payload=None, after=NOW):
    await outbox.enqueue(
        s,
        dedup_key=key,
        chat_id=chat,
        method=method,
        payload=payload or {"text": key},
        send_after=after,
    )


async def test_sends_and_marks_sent(session, monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)
    await _enq(session, "a")
    fake = FakeSender()
    assert await drain(session, fake, NOW) == 1
    row = await outbox_row(session, "a")
    assert row.status == OutboxStatus.sent and row.tg_message_id == 101
    assert fake.calls[0][2].text == "a"


async def test_blocked_user_failed_without_retry_and_others_still_sent(session, monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)
    await _enq(session, "a", chat=1)
    await _enq(session, "b", chat=2)
    await _enq(session, "c", chat=3)
    fake = FakeSender(blocked={2})
    assert await drain(session, fake, NOW) == 2
    a, b, c = [await outbox_row(session, k) for k in "abc"]
    assert (a.status, c.status) == (OutboxStatus.sent, OutboxStatus.sent)
    assert b.status == OutboxStatus.failed and b.attempts == 0 and b.last_error
    assert await drain(session, FakeSender(), NOW) == 0  # повторно не берётся


async def test_unknown_error_retries_with_backoff(session, monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)
    await _enq(session, "a")

    class Boom(FakeSender):
        async def send_message(self, chat_id, msg):
            raise RuntimeError("boom")

    await drain(session, Boom(), NOW)
    row = await outbox_row(session, "a")
    assert row.status == OutboxStatus.pending and row.attempts == 1 and row.send_after > NOW


async def test_retry_after_postpones_batch(session, monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)
    await _enq(session, "a")
    await _enq(session, "b")
    fake = FakeSender(retry_after=30)
    assert await drain(session, fake, NOW) == 0
    a, b = await outbox_row(session, "a"), await outbox_row(session, "b")
    assert a.status == b.status == OutboxStatus.pending
    assert a.send_after == NOW.replace(second=30) and a.attempts == 0
    assert b.send_after == NOW  # пачка остановлена на первом


async def test_quiet_hours_postpones_to_9(session):
    await _enq(session, "a", after=msk(2026, 11, 10, 20))
    late = msk(2026, 11, 10, 23, 30)
    fake = FakeSender()
    assert await drain(session, fake, late) == 0 and not fake.calls
    assert (await outbox_row(session, "a")).send_after == msk(2026, 11, 11, 9)
    await _enq(session, "b", after=msk(2026, 11, 10, 20))
    assert await drain(session, fake, msk(2026, 11, 11, 3)) == 0
    assert (await outbox_row(session, "b")).send_after == msk(2026, 11, 11, 9)
    assert await drain(session, fake, msk(2026, 11, 11, 9)) == 2


async def test_photo_from_draft_bytes_and_url(session, monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)
    cap = await make_user(session)
    team = await make_team(session, cap)
    hack = await make_pool_hack(session, stages=[])
    part = await make_participation(session, team, hack, roster=[cap])
    d = PostDraft(
        participation_id=part.id, text="t", image_kind=ImageKind.generated, image_bytes=b"png"
    )
    session.add(d)
    await session.flush()
    await _enq(session, "p1", method="photo", payload={"post_draft_id": d.id, "caption": "c"})
    await _enq(
        session, "p2", method="photo", payload={"photo_url": "http://x/y.png", "caption": "d"}
    )
    fake = FakeSender()
    assert await drain(session, fake, NOW) == 2
    assert fake.calls[0][2] == b"png" and fake.calls[1][2] == "http://x/y.png"


async def test_poll_send_records_poll(session, monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)
    cap = await make_user(session)
    team = await make_team(session, cap)
    hack = await make_pool_hack(session, stages=[])
    part = await make_participation(session, team, hack, roster=[cap])
    payload = {
        "question": "Едем?",
        "options": ["Газ 🔥", "Не участвуем"],
        "option_case_ids": [None, None],
        "is_anonymous": False,
        "allows_multiple_answers": False,
        "part_id": part.id,
        "kind": "interest",
    }
    await _enq(session, "poll:i:1", chat=-5, method="poll", payload=payload)
    fake = FakeSender()
    assert await drain(session, fake, NOW) == 1
    poll = await session.scalar(select(Poll).where(Poll.participation_id == part.id))
    assert poll.tg_poll_id == "poll-101" and poll.tg_message_id == 101 and poll.kind == "interest"
    assert poll.options == [
        {"label": "Газ 🔥", "case_id": None},
        {"label": "Не участвуем", "case_id": None},
    ]
    assert (await outbox_row(session, "poll:i:1")).status == OutboxStatus.sent


async def test_record_poll_failure_does_not_poison_transaction(session, monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)
    payload = {
        "question": "q",
        "options": ["a", "b"],
        "option_case_ids": [None, None],
        "allows_multiple_answers": False,
        "part_id": 999_999,  # нет такого участия -> FK violation
        "kind": "interest",
    }
    await _enq(session, "poll:bad", method="poll", payload=payload)
    await _enq(session, "after")
    assert await drain(session, FakeSender(), NOW) == 2
    row = await outbox_row(session, "poll:bad")
    assert row.status == OutboxStatus.sent and "record_poll failed" in row.last_error
    assert (await outbox_row(session, "after")).status == OutboxStatus.sent


async def test_edit_method(session, monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)
    await _enq(session, "e", method="edit", payload={"message_id": 55, "text": "новый"})
    fake = FakeSender()
    assert await drain(session, fake, NOW) == 1
    assert fake.calls[0][:3] == ("edit", 1, 55) and fake.calls[0][3].text == "новый"
    assert (await outbox_row(session, "e")).tg_message_id == 55


async def _tg_err(cls, *args):
    from aiogram.methods import SendMessage

    return cls(SendMessage(chat_id=1, text="x"), *args)


async def test_telegram_sender_maps_exceptions():
    from unittest.mock import AsyncMock

    import pytest
    from aiogram import Bot
    from aiogram.exceptions import TelegramBadRequest, TelegramForbiddenError, TelegramRetryAfter

    bot = Bot("123:abc")
    ts = sender.TelegramSender(bot)
    cases = [
        (await _tg_err(TelegramForbiddenError, "Forbidden: bot was blocked"), Blocked),
        (await _tg_err(TelegramBadRequest, "Bad Request: chat not found"), Blocked),
        (await _tg_err(TelegramRetryAfter, "Too Many Requests", 7), RetryAfter),
    ]
    for exc, expected in cases:
        bot.send_message = AsyncMock(side_effect=exc)
        with pytest.raises(expected) as ei:
            await ts.send_message(1, Msg("x"))
        if expected is RetryAfter:
            assert ei.value.seconds == 7
    bot.send_message = AsyncMock(
        side_effect=await _tg_err(TelegramBadRequest, "Bad Request: message is too long")
    )
    with pytest.raises(TelegramBadRequest):
        await ts.send_message(1, Msg("x"))
    bot.edit_message_text = AsyncMock(
        side_effect=await _tg_err(TelegramForbiddenError, "Forbidden")
    )
    with pytest.raises(Blocked):
        await ts.edit(1, 2, Msg("x"))


async def test_should_stop_checked_between_rows(session, monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)
    for k in ("a", "b", "c"):
        await _enq(session, k)
    fake = FakeSender()
    assert await drain(session, fake, NOW, should_stop=lambda: len(fake.calls) >= 1) == 1
    assert [c[2].text for c in fake.calls] == ["a"]
    assert (await outbox_row(session, "b")).status == OutboxStatus.pending
    assert await drain(session, fake, NOW, should_stop=lambda: False) == 2


# --- I6 / R39: баннер не принят → текст; опросы после поста; капитану — о сбое ---


async def _post_setup(s, *, chat=-100500):
    cap = await make_user(s, tg_id=5_550_001)
    team = await make_team(s, cap)
    team.chat_id = chat
    hack = await make_pool_hack(s, stages=[], title="Цифровой прорыв")
    part = await make_participation(s, team, hack, roster=[cap])
    d = PostDraft(participation_id=part.id, text="Едем!", image_kind=ImageKind.banner)
    s.add(d)
    await s.flush()
    return cap, part, d


def _poll_payload(part_id, draft_id):
    return {
        "question": "Едем?",
        "options": ["Газ 🔥", "Не участвуем"],
        "option_case_ids": [None, None],
        "allows_multiple_answers": False,
        "part_id": part_id,
        "kind": "interest",
        "after": f"post:{draft_id}",
    }


async def test_rejected_banner_falls_back_to_text(session, monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)

    class NoWebp(FakeSender):
        async def send_photo(self, chat_id, photo, caption, buttons):
            raise sender.PhotoRejected("Bad Request: wrong file type")

    _, _, d = await _post_setup(session)
    await _enq(
        session,
        f"post:{d.id}",
        chat=-100500,
        method="photo",
        payload={"photo_url": "http://x/b.webp", "caption": "Едем!"},
    )
    fake = NoWebp()
    assert await drain(session, fake, NOW) == 1
    assert fake.calls == [("message", -100500, Msg("Едем!"))]
    row = await outbox_row(session, f"post:{d.id}")
    assert row.status == OutboxStatus.sent and "photo fallback" in row.last_error


async def test_poll_waits_for_pending_post(session, monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)
    _, part, d = await _post_setup(session)
    # пост ждёт бэкофф, опрос уже созрел
    await _enq(
        session, f"post:{d.id}", chat=-100500, payload={"text": "Едем!"}, after=NOW.replace(hour=13)
    )
    await _enq(
        session, f"poll:i:{d.id}", chat=-100500, method="poll", payload=_poll_payload(part.id, d.id)
    )
    fake = FakeSender()
    assert await drain(session, fake, NOW) == 0 and fake.calls == []
    poll = await outbox_row(session, f"poll:i:{d.id}")
    assert poll.status == OutboxStatus.pending and poll.send_after == NOW.replace(minute=1)

    later = NOW.replace(hour=13)
    assert await drain(session, fake, later) == 1  # пост ушёл, опрос снова подождал минуту
    assert await drain(session, fake, later.replace(minute=1)) == 1
    assert [c[0] for c in fake.calls] == ["message", "poll"]


async def test_failed_post_skips_polls_and_tells_captain(session, monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)
    cap, part, d = await _post_setup(session)
    await _enq(session, f"post:{d.id}", chat=-100500, payload={"text": "Едем!"})
    await _enq(
        session, f"poll:i:{d.id}", chat=-100500, method="poll", payload=_poll_payload(part.id, d.id)
    )
    fake = FakeSender(blocked={-100500})  # бота выкинули из чата — навсегда
    await drain(session, fake, NOW)

    assert (await outbox_row(session, f"post:{d.id}")).status == OutboxStatus.failed
    poll = await outbox_row(session, f"poll:i:{d.id}")
    assert poll.status == OutboxStatus.skipped and poll.last_error == "dependency_failed"
    dm = await outbox_row(session, f"postfail:{d.id}")
    assert dm is not None and dm.chat_id == cap.tg_id
    assert dm.payload["text"].startswith("Пост не удалось отправить")
    assert "Цифровой прорыв" in dm.payload["text"]
    assert ("message", cap.tg_id) in [c[:2] for c in fake.calls]  # DM ушёл в том же проходе


async def test_telegram_sender_photo_url_rejections():
    from unittest.mock import AsyncMock

    import pytest
    from aiogram import Bot
    from aiogram.exceptions import TelegramBadRequest

    bot = Bot("123:abc")
    ts = sender.TelegramSender(bot)
    for text in (
        "Bad Request: wrong file type",
        "Bad Request: failed to get HTTP URL content",
        "Bad Request: wrong type of the web page content",
        "Bad Request: file is too big",
    ):
        bot.send_photo = AsyncMock(side_effect=await _tg_err(TelegramBadRequest, text))
        with pytest.raises(sender.PhotoRejected):
            await ts.send_photo(1, "http://x/b.webp", "c", None)
    # байты (сгенерированная картинка) — не «отклонённый баннер»
    bot.send_photo = AsyncMock(side_effect=await _tg_err(TelegramBadRequest, "wrong file type"))
    with pytest.raises(TelegramBadRequest):
        await ts.send_photo(1, b"png", "c", None)


async def test_inactive_user_dm_skipped(session, monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)
    gone = await make_user(session, tg_id=7_700_001, is_active=False)
    alive = await make_user(session, tg_id=7_700_002)
    await _enq(session, "moved:1", chat=gone.tg_id)
    await _enq(session, "moved:2", chat=alive.tg_id)
    await _enq(session, "group", chat=-100)
    fake = FakeSender()
    assert await drain(session, fake, NOW) == 2
    row = await outbox_row(session, "moved:1")
    assert row.status == OutboxStatus.skipped and row.last_error == "user_inactive"
    assert {c[1] for c in fake.calls} == {alive.tg_id, -100}


async def test_chat_migrated_updates_team_and_retries_once(session, monkeypatch):
    monkeypatch.setattr(sender, "PAUSE_SECONDS", 0)
    cap = await make_user(session)
    team = await make_team(session, cap)
    team.chat_id = -100
    await session.flush()

    class Migrating(FakeSender):
        async def send_message(self, chat_id, msg):
            if chat_id == -100:
                raise sender.ChatMigrated(-1009)
            return await super().send_message(chat_id, msg)

    await _enq(session, "a", chat=-100)
    await _enq(session, "b", chat=-100, after=NOW.replace(hour=13))
    fake = Migrating()
    assert await drain(session, fake, NOW) == 1
    assert [c[1] for c in fake.calls] == [-1009]
    await session.refresh(team)
    assert team.chat_id == -1009
    a, b = await outbox_row(session, "a"), await outbox_row(session, "b")
    assert a.status == OutboxStatus.sent and a.chat_id == -1009
    assert b.chat_id == -1009  # ждущие строки тоже переехали


async def test_telegram_sender_maps_migrate_to_chat():
    from unittest.mock import AsyncMock

    import pytest
    from aiogram import Bot
    from aiogram.exceptions import TelegramMigrateToChat

    bot = Bot("123:abc")
    ts = sender.TelegramSender(bot)
    bot.send_message = AsyncMock(
        side_effect=await _tg_err(TelegramMigrateToChat, "group upgraded", -1007)
    )
    with pytest.raises(sender.ChatMigrated) as ei:
        await ts.send_message(-1, Msg("x"))
    assert ei.value.new_chat_id == -1007


def test_markup_web_app_button():
    from hackit.notify.messages import Button

    markup = sender._markup([[Button("Открыть Дела", web_app_url="https://app.example/my")]])
    (btn,) = markup.inline_keyboard[0]
    assert btn.web_app is not None and btn.web_app.url == "https://app.example/my"
    assert btn.url is None and btn.callback_data is None


def test_bot_msg_markup_web_app_button():
    from hackit.bot.keyboards import msg_markup
    from hackit.notify.messages import Button

    markup = msg_markup(Msg("x", [[Button("Открыть Дела", web_app_url="https://app.example/my")]]))
    (btn,) = markup.inline_keyboard[0]
    assert btn.web_app is not None and btn.web_app.url == "https://app.example/my"
