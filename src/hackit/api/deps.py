"""Зависимости FastAPI: сессия, настройки, актор, ИИ."""

import logging
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager
from datetime import datetime
from typing import Annotated
from urllib.parse import parse_qsl

from fastapi import Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.ai.factory import make_image, make_llm
from hackit.ai.provider import LLM, ImageGen
from hackit.api.auth import InvalidInitData, validate_init_data
from hackit.config import Settings
from hackit.domain import people
from hackit.domain.types import Actor

log = logging.getLogger(__name__)


def get_app_settings(request: Request) -> Settings:
    return request.app.state.settings


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    """Сессия на запрос: commit при успехе, rollback при любой ошибке.

    Подключается со `scope="function"`: commit идёт сразу после обработчика и до отправки
    ответа, поэтому сбой commit превращается в 500, а не теряется после 2xx."""
    async with request.app.state.sessionmaker() as s:
        try:
            yield s
            await s.commit()
        except BaseException:
            await s.rollback()
            raise


SessionMaker = Callable[[], AbstractAsyncContextManager[AsyncSession]]


def get_sessionmaker(request: Request) -> SessionMaker:
    """Фабрика сессий приложения — для фоновых задач после ответа (импорт), которым
    сессия запроса уже не годится."""
    return request.app.state.sessionmaker


def get_now() -> datetime:
    return clock.now()


SessionDep = Annotated[AsyncSession, Depends(get_session, scope="function")]
SettingsDep = Annotated[Settings, Depends(get_app_settings)]
NowDep = Annotated[datetime, Depends(get_now)]
SessionMakerDep = Annotated[SessionMaker, Depends(get_sessionmaker)]


def _client_platform(user_agent: str) -> str:
    for mark, name in (("iPhone", "ios"), ("iPad", "ios"), ("Android", "android")):
        if mark in user_agent:
            return name
    return "desktop" if "Mozilla" in user_agent else "other"


def _log_unauthorized(request: Request, reason: str, init_data: str, now: datetime) -> None:
    """Причина 401 для разбора. Значения initData и подписи в лог не попадают: только имена
    полей, длина и возраст `auth_date`."""
    fields = dict(parse_qsl(init_data, keep_blank_values=True))
    try:
        age = int(now.timestamp()) - int(fields["auth_date"])
    except (KeyError, ValueError):
        age = None
    log.warning(
        "401 %s %s: reason=%r age_s=%s fields=%s len=%d client=%s",
        request.method,
        request.url.path,
        reason,
        age,
        sorted(fields),
        len(init_data),
        _client_platform(request.headers.get("User-Agent", "")),
    )


async def get_actor(request: Request, s: SessionDep, settings: SettingsDep, now: NowDep) -> Actor:
    """`Authorization: tma <initData>` → Actor. Нет/невалидно → 401; доступ закрыт → 403."""
    scheme, _, init_data = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "tma" or not init_data:
        # healthcheck контейнера ходит сюда без заголовка и без браузера — это не клиент
        if _client_platform(request.headers.get("User-Agent", "")) != "other":
            _log_unauthorized(request, "нет заголовка tma", "", now)
        raise HTTPException(401, "Нужна авторизация Telegram Mini App")
    try:
        tg = validate_init_data(init_data, settings.bot_token, now)
    except InvalidInitData as e:
        _log_unauthorized(request, str(e), init_data, now)
        raise HTTPException(401, "Неверные данные авторизации Telegram") from e
    actor = await people.miniapp_actor(
        s,
        tg_id=tg.id,
        username=tg.username,
        first_name=tg.first_name,
        superadmin_tg_id=settings.superadmin_tg_id,
        now=now,
        open_registration=settings.open_registration,
    )
    if actor is None:
        raise HTTPException(403, "Вас нет в списке участников")
    return actor


ActorDep = Annotated[Actor, Depends(get_actor)]


def get_llm(settings: SettingsDep) -> LLM:
    return make_llm(settings)


def get_imagegen(settings: SettingsDep) -> ImageGen:
    return make_image(settings)


LLMDep = Annotated[LLM, Depends(get_llm)]
ImageGenDep = Annotated[ImageGen, Depends(get_imagegen)]
