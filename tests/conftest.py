import pytest
import pytest_asyncio
from testcontainers.community.postgres import PostgresContainer

import hackit.db.models  # noqa: F401  (регистрирует модели на Base)
from hackit.db.base import Base, make_engine, make_sessionmaker


@pytest.fixture(scope="session")
def pg_url():
    with PostgresContainer("postgres:16-alpine", driver="asyncpg") as pg:
        yield pg.get_connection_url()


@pytest_asyncio.fixture(scope="session")
async def engine(pg_url):
    eng = make_engine(pg_url)
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield eng
    await eng.dispose()


@pytest_asyncio.fixture
async def session(engine):
    """Сессия в транзакции, которая откатывается после теста."""
    async with engine.connect() as conn:
        trans = await conn.begin()
        sm = make_sessionmaker(engine)
        async with sm(bind=conn, join_transaction_mode="create_savepoint") as s:
            yield s
        await trans.rollback()
