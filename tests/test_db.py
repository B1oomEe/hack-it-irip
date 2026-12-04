from sqlalchemy import text


async def test_session_works(session):
    assert (await session.execute(text("select 1"))).scalar() == 1
