"""Учебные среды. Все операции, включая создание и сброс, атомарны в БД демо."""

import hashlib
import hmac
import secrets
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID, uuid4

from sqlalchemy import MetaData, func, select, text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.schema import CreateSchema, DropSchema

from hackit import clock
from hackit.db.base import Base
from hackit.db.models import TS, User
from hackit.domain.demo_team import populate
from hackit.domain.types import Actor

Profile = Literal["vera", "maxim"]
TTL = timedelta(hours=2)
MAX_ACTIVE = 100
STARTS_PER_MINUTE = 30


class Expired(Exception):
    pass


class Full(Exception):
    pass


class Registry(DeclarativeBase):
    # Не часть Base: реестр никогда не мигрирует в рабочую БД или схему команды.
    metadata = MetaData(schema="public")


class Workspace(Registry):
    __tablename__ = "demo_workspace"

    digest: Mapped[str] = mapped_column(primary_key=True)
    generation: Mapped[UUID] = mapped_column(unique=True)
    created_at: Mapped[datetime] = mapped_column(TS)
    expires_at: Mapped[datetime] = mapped_column(TS, index=True)
    reset_at: Mapped[datetime | None] = mapped_column(TS)
    vera: Mapped[int]
    maxim: Mapped[int]
    part_id: Mapped[int]
    case_id: Mapped[int]

    @property
    def schema(self) -> str:
        return f"play_{self.generation.hex}"

    def key(self, cookie: str, profile: Profile) -> str:
        # Вкладке выдаётся только один ключ, бесполезный без HttpOnly cookie.
        message = f"{self.generation}:{profile}".encode()
        return hmac.digest(cookie.encode(), message, "sha256").hex()


async def initialize(conn: AsyncConnection) -> None:
    # Проверяем также фактическое соединение, а не только параметры URL.
    safe = await conn.scalar(
        text("""
        SELECT current_database() = 'hackit_demo' AND NOT rolsuper AND NOT rolcreatedb
            AND NOT rolcreaterole AND NOT rolreplication
            AND to_regclass('public.alembic_version') IS NULL
            AND to_regclass('public.team') IS NULL AND to_regclass('public."user"') IS NULL
        FROM pg_roles WHERE rolname = current_user
    """)
    )
    if not safe:
        raise ValueError("Нужна отдельная БД hackit_demo и непривилегированная роль")
    await _allocation_lock(conn)
    await conn.run_sync(Registry.metadata.create_all)


async def _allocation_lock(db: AsyncSession | AsyncConnection) -> None:
    # Лимиты едины для всех процессов; обычные запросы этот замок не берут.
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtext('hackit.demo.allocate'))"))


def _digest(cookie: str) -> str:
    return hashlib.sha256(cookie.encode()).hexdigest()


async def _select_schema(s: AsyncSession, w: Workspace) -> None:
    # Только серверный UUID, только до конца текущей транзакции. Нет fallback на public.
    await s.execute(text("SELECT set_config('search_path', :schema, true)"), {"schema": w.schema})


async def _create(s: AsyncSession, w: Workspace, now: datetime) -> None:
    await s.execute(CreateSchema(w.schema))
    await _select_schema(s, w)
    conn = await s.connection()
    await conn.run_sync(Base.metadata.create_all, checkfirst=False)
    # Не превращать скопированный из другой среды URL в ссылку на одноимённый объект.
    # Изоляция обеспечивается схемой и сессией, а не непредсказуемостью числовых id.
    await s.execute(
        text("""
        SELECT setval(oid::regclass, :start, false) FROM pg_class
        WHERE relnamespace = current_schema()::regnamespace AND relkind = 'S'
    """),
        {"start": 1 + secrets.randbelow(1_000_000_000)},
    )
    w.vera, w.maxim, w.part_id, w.case_id = await populate(s, now)


async def cleanup(s: AsyncSession, now: datetime) -> None:
    expired = await s.scalars(
        select(Workspace)
        .where(Workspace.expires_at <= now)
        .limit(10)
        .with_for_update(skip_locked=True)
    )
    for w in expired:
        await s.execute(DropSchema(w.schema, cascade=True))
        await s.delete(w)
    await s.flush()


async def _lookup(s: AsyncSession, cookie: str, *, exclusive: bool = False) -> Workspace | None:
    if not cookie:
        return None
    # FOR SHARE держится до commit/rollback обработчика: reset не снесёт схему под ним.
    w = await s.scalar(
        select(Workspace)
        .where(Workspace.digest == _digest(cookie))
        .with_for_update(read=not exclusive)
    )
    return w if w and w.expires_at > clock.now() else None


async def enter(s: AsyncSession, cookie: str) -> tuple[Workspace, str]:
    existing = await _lookup(s, cookie)
    if existing:
        return existing, cookie
    await _allocation_lock(s)
    now = clock.now()
    await cleanup(s, now)
    total, recent = (
        await s.execute(
            select(
                func.count(Workspace.digest),
                func.count().filter(Workspace.created_at > now - timedelta(minutes=1)),
            )
        )
    ).one()
    if total >= MAX_ACTIVE or recent >= STARTS_PER_MINUTE:
        raise Full
    cookie = secrets.token_urlsafe(32)
    w = Workspace(digest=_digest(cookie), generation=uuid4(), created_at=now, expires_at=now + TTL)
    await _create(s, w, now)
    s.add(w)
    return w, cookie


async def authorize(
    s: AsyncSession, cookie: str, key: str, *, exclusive: bool = False
) -> tuple[Workspace, Profile, Actor]:
    w = await _lookup(s, cookie, exclusive=exclusive)
    if w and key:
        for profile in ("vera", "maxim"):
            if hmac.compare_digest(w.key(cookie, profile).encode(), key.encode()):
                await _select_schema(s, w)
                uid = w.vera if profile == "vera" else w.maxim
                user = await s.get(User, uid)
                if user and user.is_active:
                    return w, profile, Actor(user_id=uid, is_superadmin=False)
    raise Expired


async def reset(s: AsyncSession, cookie: str, key: str) -> None:
    w, _, _ = await authorize(s, cookie, key, exclusive=True)
    now = clock.now()
    if w.reset_at and now - w.reset_at < timedelta(seconds=10):
        raise Full
    await s.execute(DropSchema(w.schema, cascade=True))
    w.generation = uuid4()  # старые ключи вкладок больше не сработают даже с той же cookie
    w.reset_at = now
    await _create(s, w, now)
