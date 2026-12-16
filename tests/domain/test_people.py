"""Контракт hackit.domain.people (Task 9)."""

from datetime import timedelta

import pytest
from sqlalchemy import func, select

from hackit.db.models import InviteLink, User
from hackit.domain import people
from hackit.domain.errors import Forbidden, Invalid
from hackit.domain.types import Actor
from tests.factories import actor, make_user
from tests.helpers import msk

SA_TG = 42
NOW = msk(2026, 11, 10, 12, 0)


async def _sa(s):
    return await make_user(s, tg_id=SA_TG, username="boss", display_name="Рома")


async def _start(s, tg_id, username=None, first_name="Имя", token=None, now=NOW):
    return await people.start(
        s,
        tg_id=tg_id,
        username=username,
        first_name=first_name,
        token=token,
        superadmin_tg_id=SA_TG,
        now=now,
    )


async def test_start_binds_pending_username(session):
    sa = await _sa(session)
    pending = await people.add_to_whitelist(session, actor(sa, True), "@Vasya_P")
    assert pending.username == "vasya_p"  # нижний регистр, без «@»
    assert pending.tg_id is None and pending.is_active

    u = await _start(session, 555, username="Vasya_P", first_name="Вася")
    assert u is not None and u.id == pending.id
    assert u.tg_id == 555
    assert u.display_name == "Вася"

    again = await _start(session, 555, username="Vasya_P", first_name="Василий")
    assert again.id == pending.id
    assert again.display_name == "Василий"  # display_name обновляется при каждом /start
    n = await session.scalar(select(func.count()).select_from(User).where(User.tg_id == 555))
    assert n == 1


async def test_add_to_whitelist_is_superadmin_only_and_idempotent(session):
    sa = await _sa(session)
    u = await make_user(session)
    with pytest.raises(Forbidden):
        await people.add_to_whitelist(session, actor(u), "someone")
    a = await people.add_to_whitelist(session, actor(sa, True), "Someone")
    b = await people.add_to_whitelist(session, actor(sa, True), "@someone")
    assert a.id == b.id and b.username == "someone"


async def test_start_with_valid_token_creates_user(session):
    sa = await _sa(session)
    token = await people.create_invite_link(session, actor(sa, True), NOW)
    assert isinstance(token, str) and token

    u = await _start(session, 777, username=None, first_name="Петя", token=token)
    assert u is not None
    assert u.tg_id == 777 and u.display_name == "Петя" and u.is_active

    link = await session.get(InviteLink, token)
    await session.refresh(link)
    assert link.used_by == u.id
    assert link.used_at == NOW
    assert link.expires_at == NOW + timedelta(days=7)

    a = await people.actor_for(session, 777, SA_TG)
    assert a == Actor(user_id=u.id, is_superadmin=False)


async def test_create_invite_link_is_superadmin_only(session):
    u = await make_user(session)
    with pytest.raises(Forbidden):
        await people.create_invite_link(session, actor(u), NOW)


async def test_start_superadmin_bootstraps(session):
    u = await _start(session, SA_TG, username="Boss", first_name="Рома")
    assert u is not None
    assert u.tg_id == SA_TG and u.username == "boss" and u.display_name == "Рома"

    again = await _start(session, SA_TG, username="Boss", first_name="Рома")
    assert again.id == u.id
    assert await people.actor_for(session, SA_TG, SA_TG) == Actor(u.id, True)


async def test_start_stranger_returns_none(session):
    await _sa(session)
    assert await _start(session, 999, username="stranger") is None
    assert await _start(session, 999, username="stranger", token="no-such-token") is None
    n = await session.scalar(select(func.count()).select_from(User).where(User.tg_id == 999))
    assert n == 0
    assert await people.actor_for(session, 999, SA_TG) is None


async def test_used_token_rejected(session):
    sa = await _sa(session)
    token = await people.create_invite_link(session, actor(sa, True), NOW)
    first = await _start(session, 777, first_name="Петя", token=token)
    assert first is not None
    assert await _start(session, 778, first_name="Вася", token=token) is None

    # просроченная ссылка тоже не пускает
    old = await people.create_invite_link(session, actor(sa, True), NOW, ttl_days=7)
    assert await _start(session, 779, token=old, now=NOW + timedelta(days=8)) is None
    n = await session.scalar(
        select(func.count()).select_from(User).where(User.tg_id.in_([778, 779]))
    )
    assert n == 0


async def test_deactivated_actor_for_is_none(session):
    sa = await _sa(session)
    u = await make_user(session)
    assert await people.actor_for(session, u.tg_id, SA_TG) == Actor(u.id, False)

    with pytest.raises(Forbidden):
        await people.deactivate(session, actor(u), sa.id)
    await people.deactivate(session, actor(sa, True), u.id)

    assert await people.actor_for(session, u.tg_id, SA_TG) is None
    assert await _start(session, u.tg_id, username=u.username) is None
    ids = [x.id for x in await people.list_users(session, actor(sa, True))]
    assert u.id not in ids and sa.id in ids


async def test_superadmin_cannot_deactivate_self(session):
    """I2: суперадмин не может запереть сам себя."""
    sa = await _sa(session)
    with pytest.raises(Invalid):
        await people.deactivate(session, actor(sa, True), sa.id, superadmin_tg_id=SA_TG)
    assert sa.is_active


async def test_superadmin_tg_user_cannot_be_deactivated_by_other_superadmin_actor(session):
    """Пользователь с tg_id суперадмина неуязвим, даже если актор — другой (напр. бот-скрипт)."""
    sa = await _sa(session)
    other = await make_user(session)
    with pytest.raises(Invalid):
        await people.deactivate(session, actor(other, True), sa.id, superadmin_tg_id=SA_TG)
    assert sa.is_active


async def test_inactive_superadmin_is_reactivated(session):
    """I2: даже если суперадмина как-то деактивировали, вход по SUPERADMIN_TG_ID работает."""
    sa = await _sa(session)
    sa.is_active = False
    await session.flush()
    assert await people.actor_for(session, SA_TG, SA_TG) == Actor(sa.id, True)
    assert sa.is_active

    sa.is_active = False
    await session.flush()
    again = await _start(session, SA_TG, username="boss", first_name="Рома")
    assert again is not None and again.id == sa.id and again.is_active


async def test_open_registration_does_not_inherit_another_telegram_account(session):
    admin = await _sa(session)
    other = await people.start(
        session,
        tg_id=555,
        username=admin.username,
        first_name="Тёзка",
        token=None,
        superadmin_tg_id=SA_TG,
        now=NOW,
        open_registration=True,
    )
    assert other is not None and other.id != admin.id and other.username is None
    assert await people.actor_for(session, 555, SA_TG) == Actor(other.id, False)
    assert await people.actor_for(session, SA_TG, SA_TG) == Actor(admin.id, True)


async def test_concurrent_open_registration_creates_one_profile(engine):
    import asyncio

    from sqlalchemy import delete

    from hackit.db.base import make_sessionmaker

    sm = make_sessionmaker(engine)
    tg_id = 8_100_000_005

    async def join():
        async with sm.begin() as s:
            u = await people.start(
                s,
                tg_id=tg_id,
                username=None,
                first_name="Гость",
                token=None,
                superadmin_tg_id=SA_TG,
                now=NOW,
                open_registration=True,
            )
            return u.id

    try:
        left, right = await asyncio.gather(join(), join())
        assert left == right
    finally:
        async with sm.begin() as s:
            await s.execute(delete(User).where(User.tg_id == tg_id))
