from datetime import timedelta

import pytest

from hackit import clock
from hackit.api.auth import InvalidInitData, TgUser, validate_init_data
from hackit.domain import people
from tests.api.conftest import BOT_TOKEN, sign_init_data, tma_headers
from tests.factories import make_user

USER = {"id": 42, "first_name": "Вася", "username": "vasya"}


def test_valid_init_data():
    now = clock.now()
    data = sign_init_data(BOT_TOKEN, USER, now - timedelta(minutes=5))
    assert validate_init_data(data, BOT_TOKEN, now) == TgUser(
        id=42, username="vasya", first_name="Вася"
    )


def test_user_without_username():
    now = clock.now()
    data = sign_init_data(BOT_TOKEN, {"id": 7, "first_name": "Петя"}, now)
    assert validate_init_data(data, BOT_TOKEN, now) == TgUser(
        id=7, username=None, first_name="Петя"
    )


def test_tampered_hash_rejected():
    now = clock.now()
    data = sign_init_data(BOT_TOKEN, USER, now)
    with pytest.raises(InvalidInitData):
        validate_init_data(data.replace("42", "43"), BOT_TOKEN, now)
    with pytest.raises(InvalidInitData):
        validate_init_data(data, "999:OTHER", now)
    with pytest.raises(InvalidInitData):
        validate_init_data(data.split("&hash=")[0], BOT_TOKEN, now)  # без hash


def test_expired_auth_date_rejected():
    now = clock.now()
    data = sign_init_data(BOT_TOKEN, USER, now - timedelta(days=31))
    with pytest.raises(InvalidInitData):
        validate_init_data(data, BOT_TOKEN, now)
    assert validate_init_data(data, BOT_TOKEN, now, max_age=timedelta(days=32)).id == 42


def test_desktop_window_kept_open_for_days_accepted():
    # прод 2026-11-05: десктопный Telegram прислал initData возрастом 35 ч → 401 и блокировка
    now = clock.now()
    data = sign_init_data(BOT_TOKEN, USER, now - timedelta(hours=35))
    assert validate_init_data(data, BOT_TOKEN, now).id == 42


async def test_missing_header_401(client):
    r = await client.get("/api/me")
    assert r.status_code == 401
    r = await client.get("/api/me", headers={"Authorization": "tma garbage"})
    assert r.status_code == 401
    r = await client.get("/api/me", headers={"Authorization": "Bearer x"})
    assert r.status_code == 401


async def test_not_whitelisted_403(client, monkeypatch):
    async def actor_for(s, tg_id, superadmin_tg_id):
        return None

    monkeypatch.setattr(people, "actor_for", actor_for)
    r = await client.get("/api/me", headers=tma_headers(555))
    assert r.status_code == 403


async def test_whitelisted_reaches_route(client, session):
    """Подпись верна и пользователь в вайтлисте → запрос доходит до маршрута."""
    user = await make_user(session)
    r = await client.get("/api/me", headers=tma_headers(user.tg_id))
    assert r.status_code == 200
    assert r.json()["user"]["id"] == user.id


def test_non_ascii_hash_rejected_not_crash():
    now = clock.now()
    data = sign_init_data(BOT_TOKEN, USER, now)
    forged = data.split("&hash=")[0] + "&hash=" + "%D1%84" * 32  # кириллица в hash
    with pytest.raises(InvalidInitData):
        validate_init_data(forged, BOT_TOKEN, now)


async def test_401_logs_reason_without_secrets(client, caplog):
    now = clock.now()
    good = sign_init_data(
        BOT_TOKEN, USER, now - timedelta(days=40), extra={"signature": "SIGSECRET"}
    )
    with caplog.at_level("WARNING", logger="hackit.api.deps"):
        await client.get(
            "/api/me",
            headers={"Authorization": f"tma {good}", "User-Agent": "Mozilla iPhone Telegram"},
        )
        await client.get("/api/me", headers={"User-Agent": "Mozilla Telegram Desktop"})
    text = caplog.text
    assert "auth_date вне допустимого окна" in text
    assert "age_s=3456000" in text or "age_s=3456001" in text
    assert "client=ios" in text
    assert "нет заголовка tma" in text
    assert "'signature'" in text
    # имена полей — да, значения — нет
    assert "SIGSECRET" not in text and "Вася" not in text
    assert good not in text


async def test_healthcheck_without_header_not_logged(client, caplog):
    with caplog.at_level("WARNING", logger="hackit.api.deps"):
        r = await client.get("/api/me", headers={"User-Agent": "Python-urllib/3.13"})
    assert r.status_code == 401
    assert "hackit.api.deps" not in caplog.text and "401" not in caplog.text


async def test_open_miniapp_first_login_is_private_and_idempotent(client, session, settings):
    from tests.factories import make_team

    settings.open_registration = True
    captain = await make_user(session)
    await make_team(session, captain)
    headers = tma_headers(5_000_002, first_name="Гость", username=None)
    first = await client.get("/api/me", headers=headers)
    assert first.status_code == 200
    me = first.json()
    assert me["user"]["display_name"] == "Гость"
    assert not me["is_superadmin"] and not me["teams"]
    assert (await client.get("/api/me", headers=headers)).json() == me
    assert (await client.get("/api/teams", headers=headers)).json() == []
    assert (await client.post("/api/admin/invite-links", headers=headers)).status_code == 403


async def test_open_miniapp_still_checks_signature_and_block(client, session, settings):
    settings.open_registration = True
    blocked = await make_user(session, is_active=False)
    headers = tma_headers(blocked.tg_id)
    assert (await client.get("/api/me", headers=headers)).status_code == 403
    assert not blocked.is_active
    forged = tma_headers(5_000_003)
    forged["Authorization"] += "0"
    assert (await client.get("/api/me", headers=forged)).status_code == 401
    assert (await client.get("/api/me")).status_code == 401
    assert await people.actor_for(session, 5_000_003, settings.superadmin_tg_id) is None
