"""Очередь ревью с досье и пересборка (`/api/review`, `/api/hackathons/{id}/brief`)."""

from datetime import timedelta

from sqlalchemy import select

from hackit import clock
from hackit.db.models import ReviewBrief
from hackit.domain.types import BriefStatus, HackStatus
from tests.api.conftest import SUPERADMIN_TG_ID, tma_headers
from tests.factories import make_pool_hack, make_user

AI = {
    "summary": "Хак про ИИ",
    "audience": "Бэкендеры",
    "highlights": ["Призы"],
    "red_flags": ["Мутный регламент"],
    "verdict": "take",
    "verdict_reason": "Годно",
    "registration_closes_at": None,
}


def h(user):
    return tma_headers(user.tg_id)


async def _admin(session):
    return await make_user(session, tg_id=SUPERADMIN_TG_ID)


async def test_list_review_cards_oldest_first_review_only(client, session):
    admin = await _admin(session)
    author = await make_user(session, display_name="Автор")
    now = clock.now()
    newer = await make_pool_hack(
        session, stages=[], status=HackStatus.review, submitter=author, title="Новый"
    )
    older = await make_pool_hack(
        session,
        stages=[{"title": "Отбор", "events": [{"title": "e"}]}],
        cases=[{"title": "К1"}, {"title": "К2"}],
        status=HackStatus.review,
        submitter=author,
        title="Старый",
    )
    await make_pool_hack(session, stages=[], status=HackStatus.pool)
    older.created_at = now - timedelta(days=2)
    newer.created_at = now - timedelta(days=1)
    await session.flush()
    await session.refresh(older)
    session.add(
        ReviewBrief(
            hackathon_id=older.id,
            status=BriefStatus.ready,
            data=AI,
            duplicates=[{"id": 77, "title": "Похожий"}],
            source_updated_at=older.updated_at,  # досье собрано по текущей версии хака
        )
    )
    await session.flush()

    r = await client.get("/api/review", headers=h(admin))
    assert r.status_code == 200
    cards = r.json()
    assert [c["hack"]["title"] for c in cards] == ["Старый", "Новый"]
    old, new = cards
    assert old["brief_status"] == "ready"
    assert old["brief"]["summary"] == "Хак про ИИ"
    assert old["duplicates"] == [{"id": 77, "title": "Похожий"}]
    assert old["stage_count"] == 1 and old["case_count"] == 2
    assert old["submitted_by"]["display_name"] == "Автор"
    assert old["source_url"] == older.source_url
    assert "Мутный регламент" in old["flags"]
    assert old["facts"]["flags"][0] in old["flags"]
    assert old["brief_error"] == ""
    assert new["brief_status"] == "pending"
    assert new["brief"] is None
    assert new["duplicates"] == [] and new["stage_count"] == 0


async def test_list_review_failed_brief_has_error(client, session):
    admin = await _admin(session)
    hack = await make_pool_hack(session, stages=[], status=HackStatus.review)
    session.add(ReviewBrief(hackathon_id=hack.id, status=BriefStatus.failed, error="сломалось"))
    await session.flush()
    card = (await client.get("/api/review", headers=h(admin))).json()[0]
    assert card["brief_status"] == "failed"
    assert card["brief_error"] == "сломалось"
    assert card["brief"] is None


async def test_list_review_stale_ready_brief_reported_pending_with_old_data(client, session):
    """Хак правили после сборки досье — воркер пересоберёт его: карточка `pending`,
    но старый текст досье остаётся в ответе (интерфейс покажет его приглушённым)."""
    admin = await _admin(session)
    hack = await make_pool_hack(session, stages=[], status=HackStatus.review)
    await session.refresh(hack)
    session.add(
        ReviewBrief(
            hackathon_id=hack.id,
            status=BriefStatus.ready,
            data=AI,
            source_updated_at=hack.updated_at - timedelta(minutes=5),
        )
    )
    await session.flush()
    card = (await client.get("/api/review", headers=h(admin))).json()[0]
    assert card["brief_status"] == "pending"
    assert card["brief"]["summary"] == "Хак про ИИ"


async def test_list_review_forbidden_for_regular_user(client, session):
    user = await make_user(session)
    assert (await client.get("/api/review", headers=h(user))).status_code == 403


async def test_regenerate_resets_to_pending(client, session):
    admin = await _admin(session)
    hack = await make_pool_hack(session, stages=[], status=HackStatus.review)
    session.add(
        ReviewBrief(
            hackathon_id=hack.id, status=BriefStatus.failed, attempts=3, error="x", generation=4
        )
    )
    await session.flush()

    r = await client.post(f"/api/hackathons/{hack.id}/brief", headers=h(admin))
    assert r.status_code == 202
    b = await session.scalar(
        select(ReviewBrief)
        .where(ReviewBrief.hackathon_id == hack.id)
        .execution_options(populate_existing=True)
    )
    assert b.status == BriefStatus.pending
    assert b.attempts == 0 and b.error == "" and b.generation == 5


async def test_regenerate_without_row_creates_pending(client, session):
    admin = await _admin(session)
    hack = await make_pool_hack(session, stages=[], status=HackStatus.review)
    assert (
        await client.post(f"/api/hackathons/{hack.id}/brief", headers=h(admin))
    ).status_code == 202
    b = await session.get(ReviewBrief, hack.id)
    assert b is not None and b.status == BriefStatus.pending


async def test_regenerate_pool_hack_conflict(client, session):
    admin = await _admin(session)
    hack = await make_pool_hack(session, stages=[], status=HackStatus.pool)
    r = await client.post(f"/api/hackathons/{hack.id}/brief", headers=h(admin))
    assert r.status_code == 409


async def test_regenerate_unknown_404_and_forbidden_403(client, session):
    admin = await _admin(session)
    user = await make_user(session)
    hack = await make_pool_hack(session, stages=[], status=HackStatus.review)
    assert (await client.post("/api/hackathons/999999/brief", headers=h(admin))).status_code == 404
    assert (
        await client.post(f"/api/hackathons/{hack.id}/brief", headers=h(user))
    ).status_code == 403
