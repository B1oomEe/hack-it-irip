"""Анонимное чтение только опубликованных анонсов."""

from typing import Annotated

from fastapi import APIRouter, HTTPException, Path, Query, Response
from pydantic import BaseModel, BeforeValidator

from hackit.api.deps import NowDep, SessionDep
from hackit.domain import sdo_catalog
from hackit.domain.types import HackFormat

router = APIRouter(prefix="/integration/v1/hackathons", tags=["Хакатоны"])
_NO_STORE = {"Cache-Control": "no-store"}
_EXAMPLE = {
    "id": 1,
    "title": "Город в движении",
    "organizer": "Лаборатория примеров",
    "format": "online",
    "location": "",
    "starts_on": "2031-04-04",
    "ends_on": "2031-04-06",
    "registration_deadline": "2031-04-01T18:00:00+03:00",
}


def _decimal(value: str) -> str:
    # По умолчанию int в Pydantic принимает также «1.0», «1_0», «+1».
    if not value.isascii() or not value.isdecimal():
        raise ValueError("Ожидается целое число из цифр 0–9")
    return value


class SdoNotFound(BaseModel):
    detail: str


def _ok(example: dict) -> dict:
    return {"description": "Успешный запрос", "content": {"application/json": {"example": example}}}


@router.get(
    "",
    summary="Список опубликованных хакатонов",
    responses={
        200: _ok({"items": [_EXAMPLE], "total": 1, "limit": 20, "offset": 0}),
    },
)
async def catalog(
    response: Response,
    s: SessionDep,
    now: NowDep,
    q: Annotated[
        str,
        Query(max_length=120, pattern=r"^[^\x00]*$", description="Часть названия или организатора"),
    ] = "",
    format: Annotated[HackFormat | None, Query(description="Формат участия")] = None,
    sort: Annotated[
        sdo_catalog.Sort, Query(description="По сроку регистрации или названию")
    ] = "deadline",
    limit: Annotated[int, Query(ge=1, le=100, description="Размер страницы")] = 20,
    offset: Annotated[int, Query(ge=0, description="Сколько записей пропустить")] = 0,
) -> sdo_catalog.SdoPage:
    """Без авторизации. Поиск без учёта регистра. Неизвестные сроки — в конце при сортировке
    по сроку. При совпадениях — по возрастанию id."""
    response.headers.update(_NO_STORE)
    return await sdo_catalog.catalog(
        s, now, q=q, format=format, sort=sort, limit=limit, offset=offset
    )


@router.get(
    "/{id}",
    summary="Карточка опубликованного хакатона",
    responses={
        200: _ok(
            {
                **_EXAMPLE,
                "description": "Проектируем доступный транспорт.",
                "prize": "",
                "team_size": "3–5",
                "website": "https://example.org/city",
                "registration_url": "https://example.org/city/register",
                "cases": [],
                "stages": [],
            }
        ),
        404: {"model": SdoNotFound, "description": "Анонс отсутствует или недоступен"},
    },
)
async def card(
    response: Response,
    s: SessionDep,
    now: NowDep,
    id: Annotated[
        int,
        Path(ge=1, le=2147483647, description="Идентификатор из списка (цифры 0–9)"),
        BeforeValidator(_decimal),
    ],
) -> sdo_catalog.SdoDetail:
    """Без авторизации. Недоступные записи неотличимы от отсутствующих."""
    result = await sdo_catalog.detail(s, now, id)
    if result is None:
        raise HTTPException(404, "Хакатон не найден", headers=_NO_STORE)
    response.headers.update(_NO_STORE)
    return result
