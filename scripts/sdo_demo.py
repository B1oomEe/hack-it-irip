"""Локальная приёмка готового dist. Только новый Testcontainer, без .env и worker."""

import argparse
import asyncio
from datetime import timedelta
from pathlib import Path
from uuid import uuid4

import uvicorn
from starlette.staticfiles import StaticFiles
from testcontainers.community.postgres import PostgresContainer
from tests.factories import make_pool_hack, make_user

from hackit import clock
from hackit.api.app import create_app
from hackit.config import Settings
from hackit.db.base import Base, make_engine, make_sessionmaker
from hackit.domain import pool
from hackit.domain.types import HackFormat, HackStatus

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "frontend/dist"


async def prepare(sm):
    now = clock.to_msk(clock.now())
    title = f"Город в движении · {uuid4().hex[:8]}"
    async with sm.begin() as s:
        author = await make_user(s, tg_id=None, username=None, display_name="Учебный организатор")
        start = now.date() + timedelta(days=14)
        control = await make_pool_hack(
            s,
            status=HackStatus.review,
            submitter=author,
            title=title,
            organizer="Лаборатория городских проектов",
            format=HackFormat.online,
            starts_on=start,
            ends_on=start + timedelta(days=2),
            registration_closes_at=(now + timedelta(days=7)).replace(
                hour=18, minute=0, second=0, microsecond=0
            ),
            description="Спроектируйте маршрут между учебными корпусами. Предложите способ "
            "сравнить время в пути и доступность разных вариантов.",
            website="https://example.org/city",
            registration_url="https://example.org/city/register",
            prize="Стажировка в лаборатории",
            team_size="3–5 человек",
            cases=[{"title": "Доступная среда", "description": "Найдите путь без лестниц."}],
            stages=[
                {"title": "Разработка", "starts_on": start},
                {"title": "Защита", "starts_on": start + timedelta(days=2)},
            ],
        )
    return control, author


async def publish(sm, control, author):
    """Используем тот же переход из review, что и при штатной модерации."""
    now = clock.to_msk(clock.now())
    async with sm.begin() as s:
        if not await pool.publish(s, control.id, now):
            raise RuntimeError("Контрольный анонс не опубликован")
        examples = [
            ("Данные для науки", "Клуб открытых данных", HackFormat.hybrid),
            ("Навигация в кампусе", "Студенческое бюро", HackFormat.offline),
            ("Цифровой музей", "Мастерская интерактивных медиа", HackFormat.online),
            ("Карта зелёных маршрутов", "Лаборатория экологии", HackFormat.hybrid),
            ("Роботы на практике", "Клуб инженерных проектов", HackFormat.offline),
        ]
        for n, (title, organizer, fmt) in enumerate(examples):
            deadline = (now + timedelta(days=10 + n)).replace(hour=19, minute=0, second=0)
            item = await make_pool_hack(
                s,
                submitter=author,
                title=title,
                organizer=organizer,
                format=fmt,
                status=HackStatus.review,
                stages=[],
                location="" if fmt == HackFormat.online else "Москва",
                starts_on=deadline.date() + timedelta(days=3),
                registration_closes_at=deadline if n < len(examples) - 1 else None,
            )
            await pool.publish(s, item.id, now)


async def run(url: str, port: int, smoke: Path | None):
    origin = f"http://127.0.0.1:{port}"
    settings = Settings.model_construct(
        database_url=url,
        bot_token="-",
        webhook_secret="-",
        public_base_url=origin,
        superadmin_tg_id=-1,
        bot_username="local_demo",
    )
    engine = make_engine(url)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sm = make_sessionmaker(engine)
        control, author = await prepare(sm)
        app = create_app(settings, sm)
        app.mount("/", StaticFiles(directory=DIST, html=True))
        server = uvicorn.Server(
            uvicorn.Config(
                app,
                host="127.0.0.1",
                port=port,
                lifespan="off",
                access_log=False,
            )
        )
        if smoke is None:
            await publish(sm, control, author)
            print(f"Откройте {origin}/sdo/ · для выхода Ctrl+C", flush=True)
            await server.serve()
            return

        from scripts.sdo_smoke import verify

        task = asyncio.create_task(server.serve())
        try:
            while not server.started:
                if task.done():
                    await task
                    raise RuntimeError("Не удалось запустить локальный сервер")
                await asyncio.sleep(0.05)
            await verify(sm, origin, control, author, publish, smoke, server, task)
        finally:
            server.should_exit = True
            await task
    finally:
        await engine.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=18317)
    parser.add_argument(
        "--smoke", type=Path, help="Запустить Playwright и сохранить снимки в каталог"
    )
    args = parser.parse_args()
    if not (DIST / "sdo/docs/openapi.yaml").exists():
        parser.error("Сначала соберите frontend: npm run build")
    with PostgresContainer("postgres:16-alpine", driver="asyncpg") as pg:
        asyncio.run(run(pg.get_connection_url(), args.port, args.smoke))
