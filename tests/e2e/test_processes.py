"""web_main и worker_main: вебхук, настройка бота, тик воркера, цикл и остановка."""

import asyncio
import logging
import os
import signal

import httpx
from aiogram.methods import SetChatMenuButton, SetWebhook
from aiogram.types import MenuButtonWebApp
from sqlalchemy import select

from hackit import web_main, worker_main
from hackit.ai.fake import FakeImageGen
from hackit.api.deps import get_imagegen, get_llm
from hackit.db.models import FeedItem, Outbox
from hackit.domain.types import OutboxStatus
from hackit.web_main import ALLOWED_UPDATES, create_web_app, setup_bot, webhook_path_token
from hackit.worker_main import feeds_once, run, stop_on_signals, tick
from tests.e2e.conftest import (
    HOOK_HEADERS,
    HOOK_URL,
    SUPERADMIN_TG_ID,
    WEBHOOK_SECRET,
    FakeSender,
    settle,
)
from tests.factories import make_user
from tests.helpers import msk
from tests.reminders._helpers import T0, _personal, _setup

NOW = msk(2026, 11, 10, 12, 0)


# --- web ---


async def test_setup_bot_sets_webhook_and_menu_button(bot, tg_session, settings):
    await setup_bot(bot, settings)
    (hook,) = tg_session.named("SetWebhook")
    assert isinstance(hook, SetWebhook)
    assert hook.url == "https://hackit.example.com/tg/webhook/" + webhook_path_token("hook-secret")
    assert hook.secret_token == "hook-secret"
    assert set(hook.allowed_updates) == {
        "message",
        "callback_query",
        "poll_answer",
        "my_chat_member",
    }
    assert set(ALLOWED_UPDATES) == set(hook.allowed_updates)
    (menu,) = tg_session.named("SetChatMenuButton")
    assert isinstance(menu, SetChatMenuButton)
    assert isinstance(menu.menu_button, MenuButtonWebApp)
    assert menu.menu_button.web_app.url == "https://hackit.example.com"


async def test_webhook_rejects_wrong_path_secret_or_header(client, tg_session):
    body = {"update_id": 1}
    r = await client.post("/tg/webhook/nope", json=body, headers=HOOK_HEADERS)
    assert r.status_code == 404
    r = await client.post(HOOK_URL, json=body, headers={"X-Telegram-Bot-Api-Secret-Token": "x"})
    assert r.status_code == 403
    assert (await client.post(HOOK_URL, json=body)).status_code == 403
    assert tg_session.calls == []


async def test_webhook_feeds_dispatcher(telegram, tg_session, session):
    stranger = 4_242_424
    await telegram.message(stranger, "/start")
    assert tg_session.texts == ["Доступ закрыт"]


async def test_webhook_handler_error_is_logged_not_retried(telegram, web_app, monkeypatch, caplog):
    async def boom(*_a, **_kw):
        raise RuntimeError("handler exploded")

    monkeypatch.setattr(web_app.state.dispatcher, "feed_update", boom)
    await telegram.message(1, "/start")  # 200, иначе Telegram будет повторять апдейт
    assert "handler exploded" in caplog.text


def _update(n: int = 1) -> dict:
    return {
        "update_id": n,
        "message": {
            "message_id": n,
            "date": 1_800_000_000,
            "chat": {"id": 1, "type": "private"},
            "from": {"id": 1, "is_bot": False, "first_name": "Вася"},
            "text": "привет",
        },
    }


async def test_webhook_path_is_derived_not_the_secret(client, tg_session):
    token = webhook_path_token(WEBHOOK_SECRET)
    assert WEBHOOK_SECRET not in token and len(token) == 32
    assert token != webhook_path_token(WEBHOOK_SECRET + "x")
    # по самому секрету вебхук не принимает (секрет — только в заголовке)
    r = await client.post(f"/tg/webhook/{WEBHOOK_SECRET}", json=_update(), headers=HOOK_HEADERS)
    assert r.status_code == 404


async def test_secret_never_logged(bot, settings, telegram, web_app, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)

    async def boom(*_a, **_kw):
        raise RuntimeError("handler exploded")

    await setup_bot(bot, settings)
    monkeypatch.setattr(web_app.state.dispatcher, "feed_update", boom)
    await telegram.message(1, "/start")
    assert "handler exploded" in caplog.text
    assert WEBHOOK_SECRET not in caplog.text

    # uvicorn — без access-лога (путь вебхука не попадает в логи)
    seen: dict = {}
    monkeypatch.setattr(web_main, "build", lambda: (web_app, settings))
    monkeypatch.setattr("uvicorn.run", lambda app, **kw: seen.update(kw))
    web_main.main()
    assert seen["access_log"] is False


async def test_webhook_answers_before_slow_handler_finishes(client, web_app, monkeypatch):
    release = asyncio.Event()
    handled: list[int] = []

    async def slow(_bot, update, **_kw):
        await release.wait()
        handled.append(update.update_id)

    monkeypatch.setattr(web_app.state.dispatcher, "feed_update", slow)
    r = await asyncio.wait_for(
        client.post(HOOK_URL, json=_update(7), headers=HOOK_HEADERS), timeout=1
    )
    assert r.status_code == 200
    assert handled == [] and len(web_app.state.webhook_tasks) == 1
    release.set()
    await settle(web_app)
    assert handled == [7] and not web_app.state.webhook_tasks


async def test_shutdown_awaits_pending_updates(client, web_app, monkeypatch):
    handled: list[int] = []

    async def slow(_bot, update, **_kw):
        await asyncio.sleep(0.05)
        handled.append(update.update_id)

    monkeypatch.setattr(web_app.state.dispatcher, "feed_update", slow)
    async with web_app.router.lifespan_context(web_app):
        r = await client.post(HOOK_URL, json=_update(3), headers=HOOK_HEADERS)
        assert r.status_code == 200 and handled == []
    assert handled == [3]


async def test_shutdown_cancels_stuck_updates_after_timeout(
    settings, sessionmaker, bot, fake_llm, monkeypatch, caplog
):
    app = create_web_app(
        settings, sessionmaker, bot, llm=fake_llm, imagegen=FakeImageGen(), shutdown_timeout=0.05
    )
    cancelled = asyncio.Event()

    async def stuck(*_a, **_kw):
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.set()
            raise

    monkeypatch.setattr(app.state.dispatcher, "feed_update", stuck)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as c:
        async with app.router.lifespan_context(app):
            await c.post(HOOK_URL, json=_update(), headers=HOOK_HEADERS)
    assert cancelled.is_set() and not app.state.webhook_tasks


async def test_providers_built_once_and_injected(web_app, fake_llm):
    llm_dep = web_app.dependency_overrides[get_llm]
    assert llm_dep() is fake_llm and llm_dep() is fake_llm
    img = web_app.dependency_overrides[get_imagegen]()
    assert img is web_app.dependency_overrides[get_imagegen]()


async def test_dispatcher_uses_injected_llm(web_app, fake_llm):
    assert web_app.state.dispatcher is not None
    # llm_factory диспетчера отдаёт тот же экземпляр, что и API
    from hackit.bot.app import DbMiddleware

    (mw,) = [
        m for m in web_app.state.dispatcher.update.outer_middleware if isinstance(m, DbMiddleware)
    ]
    assert mw.llm_factory(mw.settings) is fake_llm


# --- worker: тик ---


async def test_tick_plans_and_drains(session, sessionmaker):
    cap, _, _ = await _setup(session, [_personal()])
    sender = FakeSender()
    await tick(sessionmaker, sender, T0)
    assert [c for c, _ in sender.messages] == [cap.tg_id]
    (row,) = await session.scalars(select(Outbox).where(Outbox.dedup_key.startswith("rem:")))
    assert row.status == OutboxStatus.sent


async def test_tick_part_failure_logged_others_continue(session, sessionmaker, monkeypatch, caplog):
    cap, _, _ = await _setup(session, [_personal()], chat_id=-1)
    calls: list[str] = []

    async def boom(_s, _now):
        calls.append("milestones")
        raise RuntimeError("planner exploded")

    async def summaries(_s, _now):
        calls.append("summaries")
        return 0

    monkeypatch.setattr(worker_main, "plan_milestones", boom)
    monkeypatch.setattr(worker_main, "plan_summaries", summaries)
    sender = FakeSender()
    await tick(sessionmaker, sender, T0)
    assert calls == ["milestones", "summaries"]
    assert "planner exploded" in caplog.text
    assert cap.tg_id in [c for c, _ in sender.messages]


async def test_tick_commits_planning_before_drain(session, sessionmaker, monkeypatch, caplog):
    """M-5: упавший drain не откатывает поставленное планировщиком."""
    await _setup(session, [_personal()])

    async def boom(*_a, **_kw):
        raise RuntimeError("drain exploded")

    monkeypatch.setattr(worker_main, "drain", boom)
    await tick(sessionmaker, FakeSender(), T0)
    assert "drain exploded" in caplog.text
    (row,) = await session.scalars(select(Outbox).where(Outbox.dedup_key.startswith("rem:")))
    assert row.status == OutboxStatus.pending


async def test_tick_passes_should_stop_to_drain(session, sessionmaker, monkeypatch):
    seen: dict = {}

    async def fake_drain(_s, _sender, _now, **kw):
        seen.update(kw)
        return 0

    monkeypatch.setattr(worker_main, "drain", fake_drain)

    def flag():
        return False

    await tick(sessionmaker, FakeSender(), T0, should_stop=flag)
    assert seen["should_stop"] is flag


async def test_tick_generates_brief_and_sends_it_same_tick(session, sessionmaker):
    from hackit.ai.fake import FakeLLM
    from hackit.db.models import ReviewBrief, User
    from hackit.domain.types import BriefAI, BriefStatus, HackStatus
    from tests.factories import make_pool_hack

    hack = await make_pool_hack(session, stages=[], status=HackStatus.review, title="Хак Х")
    ai = BriefAI(summary="Коротко.", audience="Всем", verdict="maybe", verdict_reason="Посмотрим")
    sender = FakeSender()
    await tick(sessionmaker, sender, NOW, llm=FakeLLM([ai]), superadmin_tg_id=SUPERADMIN_TG_ID)
    brief = await session.get(ReviewBrief, hack.id)
    assert brief.status == BriefStatus.ready
    submitter = await session.get(User, hack.submitted_by)
    ((chat, msg),) = sender.messages
    assert chat == submitter.tg_id and "🧭 ИИ: Подумать — Посмотрим" in msg.text


async def test_tick_archives_expired_hack(session, sessionmaker):
    from datetime import timedelta

    from hackit.domain.types import HackStatus
    from tests.factories import make_pool_hack

    closed = await make_pool_hack(
        session, stages=[], registration_closes_at=NOW - timedelta(days=1)
    )
    open_ = await make_pool_hack(session, stages=[], registration_closes_at=NOW + timedelta(days=1))
    await tick(sessionmaker, FakeSender(), NOW)
    await session.refresh(closed)
    await session.refresh(open_)
    assert (closed.status, open_.status) == (HackStatus.archived, HackStatus.pool)


async def test_tick_cleans_old_import_jobs(session, sessionmaker):
    from datetime import timedelta

    from sqlalchemy import update

    from hackit.db.models import ImportJob
    from hackit.domain import imports
    from hackit.domain.types import Actor

    u = await make_user(session)
    old = await imports.start(session, Actor(u.id, False), "https://h.example.org/a")
    await imports.finish(session, old.id, {})
    fresh = await imports.start(session, Actor(u.id, False), "https://h.example.org/b")
    await session.execute(
        update(ImportJob).where(ImportJob.id == old.id).values(created_at=NOW - timedelta(days=2))
    )
    await session.execute(update(ImportJob).where(ImportJob.id == fresh.id).values(created_at=NOW))
    await tick(sessionmaker, FakeSender(), NOW)
    left = list(await session.scalars(select(ImportJob.id).where(ImportJob.user_id == u.id)))
    assert left == [fresh.id]


async def test_tick_without_llm_skips_briefs(session, sessionmaker, monkeypatch):
    async def boom(*_a, **_kw):
        raise AssertionError("досье без llm")

    monkeypatch.setattr(worker_main, "generate_pending", boom)
    await tick(sessionmaker, FakeSender(), NOW)


async def test_tick_brief_failure_logged_drain_continues(
    session, sessionmaker, monkeypatch, caplog
):
    cap, _, _ = await _setup(session, [_personal()])
    seen: dict = {}

    async def boom(_sm, llm, now, **kw):
        seen.update(kw, llm=llm, now=now)
        raise RuntimeError("briefs exploded")

    monkeypatch.setattr(worker_main, "generate_pending", boom)
    sender = FakeSender()
    llm = object()
    await tick(sessionmaker, sender, T0, llm=llm, superadmin_tg_id=SUPERADMIN_TG_ID)
    assert "briefs exploded" in caplog.text
    assert seen == {"llm": llm, "now": T0, "superadmin_tg_id": SUPERADMIN_TG_ID}
    assert cap.tg_id in [c for c, _ in sender.messages]


# --- worker: ленты ---


class _Feed:
    name = "test"

    def __init__(self):
        self.fetched = 0

    async def fetch(self):
        self.fetched += 1
        return []


async def test_feeds_once_runs_as_superadmin(session, sessionmaker, fake_llm):
    await make_user(session, tg_id=SUPERADMIN_TG_ID)
    feed = _Feed()
    assert await feeds_once(sessionmaker, [feed], fake_llm, NOW, SUPERADMIN_TG_ID) == 0
    assert feed.fetched == 1


async def test_feeds_once_without_superadmin_skips(session, sessionmaker, fake_llm, caplog):
    feed = _Feed()
    assert await feeds_once(sessionmaker, [feed], fake_llm, NOW, SUPERADMIN_TG_ID) == 0
    assert feed.fetched == 0
    assert await session.scalar(select(FeedItem)) is None


# --- worker: цикл и остановка ---


async def test_run_ticks_until_stopped_and_survives_errors(sessionmaker, fake_llm, monkeypatch):
    stop = asyncio.Event()
    ticks: list[object] = []

    stop_checks: list[object] = []

    brief_args: list[tuple] = []

    async def fake_tick(_sm, _sender, now, *, should_stop=None, llm=None, superadmin_tg_id=None):
        ticks.append(now)
        stop_checks.append(should_stop)
        brief_args.append((llm, superadmin_tg_id))
        if len(ticks) == 1:
            raise RuntimeError("tick exploded")
        if len(ticks) == 3:
            stop.set()

    feeds_runs: list[object] = []

    async def fake_feeds(*_a, **_kw):
        feeds_runs.append(1)
        raise RuntimeError("feeds exploded")

    monkeypatch.setattr(worker_main, "tick", fake_tick)
    monkeypatch.setattr(worker_main, "feeds_once", fake_feeds)
    await asyncio.wait_for(
        run(
            sessionmaker,
            FakeSender(),
            llm=fake_llm,
            feeds=[],
            superadmin_tg_id=SUPERADMIN_TG_ID,
            stop=stop,
            tick_seconds=0.01,
            feeds_seconds=3600,
            now=lambda: NOW,
        ),
        timeout=5,
    )
    assert ticks == [NOW, NOW, NOW]
    assert stop_checks == [stop.is_set] * 3  # drain бросает очередь по SIGTERM
    assert brief_args == [(fake_llm, SUPERADMIN_TG_ID)] * 3  # досье в тике
    assert feeds_runs == [1]  # сразу при старте, следующий — через feeds_seconds


async def test_run_stops_promptly_while_sleeping(sessionmaker, fake_llm):
    stop = asyncio.Event()
    task = asyncio.create_task(
        run(
            sessionmaker,
            FakeSender(),
            llm=fake_llm,
            feeds=[],
            superadmin_tg_id=SUPERADMIN_TG_ID,
            stop=stop,
            tick_seconds=3600,
            feeds_seconds=3600,
            now=lambda: msk(2026, 11, 10, 3, 0),  # тихие часы: тик ничего не делает
        )
    )
    await asyncio.sleep(0.05)
    stop.set()
    await asyncio.wait_for(task, timeout=2)


async def test_sigterm_sets_stop():
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    stop_on_signals(loop, stop)
    try:
        os.kill(os.getpid(), signal.SIGTERM)
        await asyncio.wait_for(stop.wait(), timeout=2)
    finally:
        for sig in (signal.SIGTERM, signal.SIGINT):
            loop.remove_signal_handler(sig)


async def test_lifespan_survives_telegram_failure(web_app, tg_session, client, caplog):
    async def down(*_a, **_kw):
        raise RuntimeError("telegram down")

    tg_session.make_request = down
    async with web_app.router.lifespan_context(web_app):
        r = await client.get("/api/me")
        assert r.status_code == 401  # API работает, хоть вебхук и не настроен
    assert "telegram down" in caplog.text


# --- режим polling (хостер режет входящие от Telegram) ---


async def test_setup_bot_polling_deletes_webhook_keeps_menu(bot, tg_session, settings):
    await setup_bot(bot, settings.model_copy(update={"telegram_mode": "polling"}))
    assert tg_session.named("SetWebhook") == []
    assert len(tg_session.named("DeleteWebhook")) == 1
    assert len(tg_session.named("SetChatMenuButton")) == 1


async def test_polling_mode_runs_dispatcher_polling_and_stops(
    bot, tg_session, settings, sessionmaker, fake_llm, monkeypatch
):
    calls: dict = {}
    started = asyncio.Event()
    release = asyncio.Event()

    app = create_web_app(
        settings.model_copy(update={"telegram_mode": "polling"}),
        sessionmaker,
        bot,
        llm=fake_llm,
        imagegen=FakeImageGen(b"png"),
    )
    dp = app.state.dispatcher

    async def fake_start_polling(*bots, **kw):
        calls["bots"] = bots
        calls["kw"] = kw
        started.set()
        await release.wait()

    async def fake_stop_polling():
        calls["stopped"] = True
        release.set()

    monkeypatch.setattr(dp, "start_polling", fake_start_polling)
    monkeypatch.setattr(dp, "stop_polling", fake_stop_polling)

    async with app.router.lifespan_context(app):
        await asyncio.wait_for(started.wait(), 5)
        assert calls["bots"] == (bot,)
        assert calls["kw"]["allowed_updates"] == ALLOWED_UPDATES
        assert calls["kw"]["handle_signals"] is False
        assert calls["kw"]["close_bot_session"] is False
    assert calls["stopped"] is True


def test_telegram_mode_validated(settings):
    import pytest
    from pydantic import ValidationError

    from hackit.config import Settings

    data = settings.model_dump()
    assert Settings(**{**data, "_env_file": None}).telegram_mode == "webhook"
    with pytest.raises(ValidationError):
        Settings(**{**data, "telegram_mode": "longpoll", "_env_file": None})


async def test_slow_brief_does_not_hold_due_reminder(session, sessionmaker):
    from hackit.ai.provider import AIError
    from hackit.domain.types import HackStatus
    from tests.factories import make_pool_hack

    cap, _, _ = await _setup(session, [_personal()])
    await make_pool_hack(session, stages=[], status=HackStatus.review)
    started, release = asyncio.Event(), asyncio.Event()

    class SlowLLM:
        async def structured(self, **kwargs):
            started.set()
            await release.wait()
            raise AIError("таймаут ИИ")

    sender = FakeSender()
    task = asyncio.create_task(
        tick(sessionmaker, sender, T0, llm=SlowLLM(), superadmin_tg_id=SUPERADMIN_TG_ID)
    )
    try:
        await asyncio.wait_for(started.wait(), 3)
        assert [chat for chat, _ in sender.messages] == [cap.tg_id]
        assert await session.scalar(select(Outbox.status)) == OutboxStatus.sent
    finally:
        release.set()
        await asyncio.wait_for(task, 3)
    await tick(sessionmaker, sender, T0)
    assert len(sender.messages) == 1


async def test_tick_does_not_resume_batch_after_retry_after(session, sessionmaker, fake_llm):
    from datetime import timedelta

    from hackit.notify.outbox import enqueue
    from hackit.notify.sender import RetryAfter

    class Throttled(FakeSender):
        async def send_message(self, chat_id, msg):
            if chat_id == 1:
                raise RetryAfter(30)
            return await super().send_message(chat_id, msg)

    for n in (1, 2):
        await enqueue(
            session,
            dedup_key=f"test:{n}",
            chat_id=n,
            method="message",
            payload={"text": "Напоминание"},
            send_after=NOW,
        )
    sender = Throttled()
    await tick(sessionmaker, sender, NOW, llm=fake_llm, superadmin_tg_id=SUPERADMIN_TG_ID)
    assert sender.messages == []
    rows = (await session.scalars(select(Outbox).order_by(Outbox.id))).all()
    assert [r.send_after for r in rows] == [NOW + timedelta(seconds=30), NOW]
    assert all(r.status == OutboxStatus.pending and r.attempts == 0 for r in rows)
    healthy = FakeSender()
    await tick(sessionmaker, healthy, NOW + timedelta(minutes=1))
    assert [chat for chat, _ in healthy.messages] == [2, 1]
