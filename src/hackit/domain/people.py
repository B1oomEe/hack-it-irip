"""Вайтлист, привязка Telegram по /start, ссылки-приглашения (§5).

Username хранится в нижнем регистре и без «@»; все функции, принимающие username,
нормализуют его (`"@Vasya_P"` → `"vasya_p"`).
"""

import secrets
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.db.models import InviteLink, Participation, Team, TeamMember, User
from hackit.domain import submissions, teams
from hackit.domain.errors import Forbidden, Invalid
from hackit.domain.types import Actor


def normalize_username(username: str) -> str:
    return username.strip().removeprefix("@").lower()


def _require_superadmin(actor: Actor) -> None:
    if not actor.is_superadmin:
        raise Forbidden("Только суперадмин")


async def start(
    s: AsyncSession,
    *,
    tg_id: int,
    username: str | None,
    first_name: str,
    token: str | None,
    superadmin_tg_id: int,
    now: datetime,
    open_registration: bool = False,
) -> User | None:
    """/start. Порядок проверки:

    1. есть пользователь с этим `tg_id` → он (неактивный → None; суперадмин всегда
       активен — неактивного реактивируем);
    2. есть активный пользователь без `tg_id` с тем же (нормализованным) username →
       привязать к нему `tg_id` и отправить его ждущие приглашения в команды (R42);
    3. `token` — существующий, неиспользованный (`used_by IS NULL`) и не истёкший
       (`expires_at > now`) InviteLink → создать пользователя (username нормализован),
       отметить ссылку `used_by`/`used_at=now`;
    4. суперадмин или открытая регистрация → создать пользователя;
    5. иначе None (ничего не создаётся).

    В случаях 1–4 `display_name = first_name`. Пишет flush.
    """
    if open_registration:
        # /start и первые запросы Mini App могут прийти одновременно. Блокируем
        # только регистрацию одного Telegram ID, а не все запросы пользователя.
        await s.execute(select(func.pg_advisory_xact_lock(tg_id)))
    existing = await s.scalar(select(User).where(User.tg_id == tg_id))
    if existing is not None:
        if not existing.is_active:
            if tg_id != superadmin_tg_id:
                return None
            existing.is_active = True
        existing.display_name = first_name
        await s.flush()
        return existing

    uname = normalize_username(username) if username else None
    if uname:
        pending = await s.scalar(select(User).where(User.username == uname).with_for_update())
        if pending is not None and pending.tg_id is None and pending.is_active:
            pending.tg_id = tg_id
            pending.display_name = first_name
            await s.flush()
            # R42: приглашения, созданные до /start, доходят сейчас
            await teams.deliver_pending_invitations(s, pending, now)
            return pending
        if pending is not None:
            # Логин мог сменить владельца. Другой Telegram ID не даёт прав на старый профиль.
            if pending.tg_id is None and tg_id != superadmin_tg_id:
                return None
            uname = None

    link = await s.get(InviteLink, token, with_for_update=True) if token else None
    valid_link = link is not None and link.used_by is None and link.expires_at > now
    if valid_link or tg_id == superadmin_tg_id or open_registration:
        user = User(tg_id=tg_id, username=uname, display_name=first_name)
        s.add(user)
        await s.flush()
        if valid_link:
            link.used_by = user.id
            link.used_at = now
            await s.flush()
        return user
    return None


async def miniapp_actor(
    s: AsyncSession,
    *,
    tg_id: int,
    username: str | None,
    first_name: str,
    superadmin_tg_id: int,
    now: datetime,
    open_registration: bool,
) -> Actor | None:
    """Вход по проверенным данным Telegram, в том числе без предварительного /start."""
    actor = await actor_for(s, tg_id, superadmin_tg_id)
    if actor is not None or not open_registration:
        return actor
    user = await start(
        s,
        tg_id=tg_id,
        username=username,
        first_name=first_name,
        token=None,
        superadmin_tg_id=superadmin_tg_id,
        now=now,
        open_registration=True,
    )
    if user is None:
        return None
    return Actor(user_id=user.id, is_superadmin=tg_id == superadmin_tg_id)


async def add_to_whitelist(s: AsyncSession, actor: Actor, username: str) -> User:
    """Только суперадмин (иначе Forbidden). Создаёт пользователя без tg_id
    (`display_name` = username), username нормализуется. Если пользователь с таким
    username уже есть — возвращает его (неактивного — реактивирует)."""
    _require_superadmin(actor)
    uname = normalize_username(username)
    user = await s.scalar(select(User).where(User.username == uname))
    if user is None:
        user = User(username=uname, display_name=uname)
        s.add(user)
    else:
        user.is_active = True
    await s.flush()
    return user


async def create_invite_link(
    s: AsyncSession, actor: Actor, now: datetime, ttl_days: int = 7
) -> str:
    """Только суперадмин. Создаёт InviteLink(expires_at = now + ttl_days), возвращает token."""
    _require_superadmin(actor)
    link = InviteLink(
        token=secrets.token_urlsafe(16),
        created_by=actor.user_id,
        expires_at=now + timedelta(days=ttl_days),
    )
    s.add(link)
    await s.flush()
    return link.token


async def deactivate(
    s: AsyncSession, actor: Actor, user_id: int, *, superadmin_tg_id: int | None = None
) -> None:
    """Только суперадмин. `is_active=False`; история, составы и медали не трогаются.
    Себя и пользователя с `tg_id == superadmin_tg_id` деактивировать нельзя → Invalid."""
    _require_superadmin(actor)
    if user_id == actor.user_id:
        raise Invalid("Нельзя деактивировать самого себя")
    user = await s.get(User, user_id)
    if user is not None and superadmin_tg_id is not None and user.tg_id == superadmin_tg_id:
        raise Invalid("Суперадмина деактивировать нельзя")
    if user is not None:
        # Тот же порядок, что у материалов: сначала команды, затем пользователь.
        await s.execute(
            select(Team.id)
            .join(TeamMember)
            .where(TeamMember.user_id == user_id)
            .order_by(Team.id)
            .with_for_update(of=Team)
        )
        user.is_active = False
        await s.flush()
        await submissions.release_assignees(s, select(Participation.id), [user_id])


async def list_users(s: AsyncSession, actor: Actor) -> list[User]:
    """Активные пользователи (и ещё не нажавшие /start), по display_name.
    Доступно любому из вайтлиста."""
    stmt = select(User).where(User.is_active.is_(True)).order_by(User.display_name, User.id)
    return list((await s.scalars(stmt)).all())


async def actor_for(s: AsyncSession, tg_id: int, superadmin_tg_id: int) -> Actor | None:
    """Actor по tg_id; None, если пользователя нет или он неактивен.
    `is_superadmin = tg_id == superadmin_tg_id`; суперадмин всегда активен (неактивного
    реактивируем — запереть себя нельзя)."""
    user = await s.scalar(select(User).where(User.tg_id == tg_id))
    if user is None:
        return None
    if not user.is_active:
        if tg_id != superadmin_tg_id:
            return None
        user.is_active = True
        await s.flush()
    return Actor(user_id=user.id, is_superadmin=tg_id == superadmin_tg_id)
