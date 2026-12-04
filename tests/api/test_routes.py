"""Сценарии по группам маршрутов. Красные до Task 19 (домен пока заглушки);
`test_openapi_up_to_date` зелёный уже сейчас."""

import json
from datetime import UTC, date, datetime
from pathlib import Path

from hackit.api.app import create_app
from hackit.db.base import make_engine, make_sessionmaker
from hackit.domain.types import EventKind, HackStatus, PartStatus
from tests.api.conftest import SUPERADMIN_TG_ID, tma_headers
from tests.factories import (
    make_participation,
    make_pool_hack,
    make_team,
    make_team_event,
    make_user,
    stages_of,
)
from tests.helpers import msk

OPENAPI = Path(__file__).resolve().parents[2] / "contracts" / "openapi.json"

STAGES = [
    {
        "title": "Регистрация",
        "events": [
            {
                "title": "Подать заявку",
                "kind": EventKind.personal,
                "due_at": msk(2026, 12, 1, 23, 59),
            }
        ],
    }
]

DRAFT = {
    "title": "Хак Тест",
    # далеко в будущем: NowDep — реальные часы, прошедший старт увёл бы хак в архив
    "starts_on": "2030-12-05",
    "ends_on": "2030-12-07",
    "registration_url": "https://example.com/h/1/register",
    "stages": [{"title": "Отбор", "events": [{"title": "Заявка", "kind": "personal"}]}],
}


def h(user):
    return tma_headers(user.tg_id)


async def test_me_lists_teams_with_captain_flag(client, session):
    me, other = await make_user(session), await make_user(session)
    mine = await make_team(session, me)
    joined = await make_team(session, other, [me])
    await make_team(session, other)

    r = await client.get("/api/me", headers=h(me))
    assert r.status_code == 200
    body = r.json()
    assert body["user"]["id"] == me.id
    assert body["is_superadmin"] is False
    flags = {t["id"]: t["is_captain"] for t in body["teams"]}
    assert flags == {mine.id: True, joined.id: False}


async def test_pool_hides_review_from_regular_user(client, session):
    user = await make_user(session)
    admin = await make_user(session, tg_id=SUPERADMIN_TG_ID)
    pooled = await make_pool_hack(session, stages=[])
    await make_pool_hack(session, stages=[], status=HackStatus.review)

    r = await client.get("/api/hackathons", headers=h(user))
    assert [x["id"] for x in r.json()] == [pooled.id]
    assert (await client.get("/api/hackathons?status=review", headers=h(user))).status_code == 403
    r = await client.get("/api/hackathons?status=review", headers=h(admin))
    assert r.status_code == 200 and len(r.json()) == 1


async def test_submit_then_review_flow(client, session):
    author = await make_user(session)
    admin = await make_user(session, tg_id=SUPERADMIN_TG_ID)

    r = await client.post(
        "/api/hackathons",
        json={"draft": DRAFT, "source_url": "https://www.Example.com/h/1/?utm_source=x"},
        headers=h(author),
    )
    assert r.status_code == 200
    hack_id = r.json()["id"]
    assert r.json()["status"] == "review"

    r = await client.get("/api/hackathons", headers=h(author))
    assert r.json() == []
    r = await client.post(
        f"/api/hackathons/{hack_id}/review", json={"approve": True}, headers=h(author)
    )
    assert r.status_code == 403
    r = await client.post(
        f"/api/hackathons/{hack_id}/review", json={"approve": True}, headers=h(admin)
    )
    assert r.status_code == 204
    r = await client.get("/api/hackathons", headers=h(author))
    assert [x["id"] for x in r.json()] == [hack_id]
    r = await client.get(f"/api/hackathons/{hack_id}", headers=h(author))
    assert r.json()["stages"][0]["events"][0]["title"] == "Заявка"


async def test_approve_without_real_registration_conflicts(client, session):
    author = await make_user(session)
    admin = await make_user(session, tg_id=SUPERADMIN_TG_ID)
    draft = {**DRAFT, "registration_url": "https://hackrus.ru/137401"}  # не раскрылся
    r = await client.post(
        "/api/hackathons",
        json={"draft": draft, "source_url": "https://example.com/h/2"},
        headers=h(author),
    )
    hack_id = r.json()["id"]
    r = await client.post(
        f"/api/hackathons/{hack_id}/review", json={"approve": True}, headers=h(admin)
    )
    assert r.status_code == 409
    assert "ссылки на регистрацию" in r.json()["detail"]
    assert (await client.get("/api/hackathons", headers=h(author))).json() == []


async def test_take_and_participate_flow_creates_my_actions(client, session):
    cap, member = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [member])
    hack = await make_pool_hack(session, stages=STAGES)

    r = await client.post(
        f"/api/teams/{team.id}/participations", json={"hackathon_id": hack.id}, headers=h(cap)
    )
    assert r.status_code == 200
    part_id = r.json()["id"]
    assert r.json()["status"] == "considering"
    assert (await client.get("/api/me/actions", headers=h(member))).json() == []

    r = await client.post(
        f"/api/participations/{part_id}/status", json={"status": "participating"}, headers=h(cap)
    )
    assert r.status_code == 200
    assert r.json()["status"] == PartStatus.participating

    r = await client.get("/api/me/actions", headers=h(member))
    actions = {a["event_title"]: a for a in r.json()}
    # у хака нет ивента регистрации — участию заведено своё дело (Task 39a)
    assert set(actions) == {"Подать заявку", "Зарегистрироваться на хакатон"}
    r = await client.post(
        f"/api/actions/{actions['Подать заявку']['state_id']}/done", headers=h(member)
    )
    assert r.status_code == 200 and r.json()["done_at"] is not None
    left = (await client.get("/api/me/actions", headers=h(member))).json()
    assert [a["event_title"] for a in left] == ["Зарегистрироваться на хакатон"]


async def test_other_team_participation_403(client, session):
    cap, stranger = await make_user(session), await make_user(session)
    team = await make_team(session, cap)
    hack = await make_pool_hack(session, stages=STAGES)
    part = await make_participation(session, team, hack, roster=[cap])

    assert (await client.get(f"/api/participations/{part.id}", headers=h(cap))).status_code == 200
    r = await client.get(f"/api/participations/{part.id}", headers=h(stranger))
    assert r.status_code == 403
    admin = await make_user(session, tg_id=SUPERADMIN_TG_ID)
    assert (await client.get(f"/api/participations/{part.id}", headers=h(admin))).status_code == 200


async def test_conflict_maps_to_409(client, session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    hack = await make_pool_hack(session, stages=STAGES)
    url = f"/api/teams/{team.id}/participations"

    assert (
        await client.post(url, json={"hackathon_id": hack.id}, headers=h(cap))
    ).status_code == 200
    r = await client.post(url, json={"hackathon_id": hack.id}, headers=h(cap))
    assert r.status_code == 409
    assert r.json()["detail"]


async def test_openapi_up_to_date(settings):
    app = create_app(settings, make_sessionmaker(make_engine(settings.database_url)))
    committed = json.loads(OPENAPI.read_text(encoding="utf-8"))
    assert app.openapi() == committed, "Запустите `uv run python scripts/export_openapi.py`"


async def test_participation_view_mapping(client, session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    hack = await make_pool_hack(session, stages=STAGES)
    part = await make_participation(session, team, hack, roster=[cap])

    r = await client.get(f"/api/participations/{part.id}", headers=h(cap))
    body = r.json()
    assert body["id"] == part.id
    assert body["can_manage"] is True
    assert body["team"]["id"] == team.id and body["team"]["captain_id"] == cap.id
    assert body["hackathon"]["id"] == hack.id
    assert [x["user"]["id"] for x in body["roster"]] == [cap.id]
    assert body["stages"][0]["title"] == "Регистрация"


async def test_update_team_event_blank_title_422(client, session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    hack = await make_pool_hack(session, stages=STAGES)
    part = await make_participation(session, team, hack, roster=[cap])
    r = await client.get(f"/api/participations/{part.id}", headers=h(cap))
    r = await client.post(
        f"/api/participations/{part.id}/events",
        json={"stage_id": r.json()["stages"][0]["id"], "title": "Своё", "kind": "personal"},
        headers=h(cap),
    )
    assert r.status_code == 200, r.text
    ev = next(e for st in r.json()["stages"] for e in st["events"] if e["title"] == "Своё")
    eid = ev["id"]
    for bad in (None, "", "  "):
        r = await client.patch(f"/api/team-events/{eid}", json={"title": bad}, headers=h(cap))
        assert r.status_code == 422, bad


async def test_showcase_empty_and_forbidden_for_outsider(client, session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    r = await client.get(f"/api/showcase/teams/{team.id}", headers=h(cap))
    assert r.status_code == 200
    assert r.json()["hackathons"] == 0
    assert set(r.json()["medals"]) == {"gold", "silver", "bronze"}
    r = await client.get("/api/showcase/teams", headers=h(cap))
    assert r.status_code == 200 and team.id in [c["team_id"] for c in r.json()]
    r = await client.get(f"/api/showcase/users/{cap.id}", headers=h(cap))
    assert r.status_code == 200


async def test_admin_invite_link_url_format(client, session):
    admin = await make_user(session, tg_id=SUPERADMIN_TG_ID)
    user = await make_user(session)
    r = await client.post("/api/admin/invite-links", headers=h(admin))
    assert r.status_code == 200
    url = r.json()["url"]
    assert url.startswith("https://t.me/hackit_test_bot?start=")
    assert len(url.split("start=")[1]) > 10
    assert (await client.post("/api/admin/invite-links", headers=h(user))).status_code == 403


async def test_admin_cannot_deactivate_self(client, session):
    admin = await make_user(session, tg_id=SUPERADMIN_TG_ID)
    user = await make_user(session)
    r = await client.delete(f"/api/admin/users/{admin.id}", headers=h(admin))
    assert r.status_code == 422 and r.json()["detail"]
    assert (await client.get("/api/me", headers=h(admin))).status_code == 200
    r = await client.delete(f"/api/admin/users/{user.id}", headers=h(admin))
    assert r.status_code == 204


async def test_my_invitations_and_cancel(client, session):
    cap, target = await make_user(session), await make_user(session)
    team = await make_team(session, cap)
    r = await client.post(
        f"/api/teams/{team.id}/invitations", json={"user_id": target.id}, headers=h(cap)
    )
    inv_id = r.json()["id"]
    r = await client.get("/api/me/invitations", headers=h(target))
    assert r.status_code == 200
    [item] = r.json()
    assert item["id"] == inv_id and item["team_name"] == team.name
    assert item["captain"]["id"] == cap.id

    assert (await client.delete(f"/api/invitations/{inv_id}", headers=h(target))).status_code == 403
    assert (await client.delete(f"/api/invitations/{inv_id}", headers=h(cap))).status_code == 204
    assert (await client.get("/api/me/invitations", headers=h(target))).json() == []
    r = await client.post(
        f"/api/teams/{team.id}/invitations", json={"user_id": target.id}, headers=h(cap)
    )
    assert r.status_code == 200


async def test_import_errors_map_to_422_and_502(client, session, monkeypatch):
    from hackit.ai.provider import AIError
    from hackit.importer import extract

    user = await make_user(session)

    async def broken_page(url, llm):
        raise extract.ExtractError("Страница не открылась: 404")

    monkeypatch.setattr(extract, "extract", broken_page)
    r = await client.post("/api/imports", json={"url": "https://x.ru/h"}, headers=h(user))
    assert r.status_code == 422
    assert r.json()["detail"] == "Страница не открылась: 404"

    async def ai_down(url, llm):
        raise AIError("upstream 503")

    monkeypatch.setattr(extract, "extract", ai_down)
    r = await client.post("/api/imports", json={"url": "https://x.ru/h"}, headers=h(user))
    assert r.status_code == 502
    assert "ИИ" in r.json()["detail"]


async def test_list_teams_superadmin_sees_all(client, session):
    a, b = await make_user(session), await make_user(session)
    admin = await make_user(session, tg_id=SUPERADMIN_TG_ID)
    ta = await make_team(session, a)
    tb = await make_team(session, b)
    own = await make_team(session, admin)
    r = await client.get("/api/teams", headers=h(a))
    assert [t["id"] for t in r.json()] == [ta.id]
    r = await client.get("/api/teams", headers=h(admin))
    ids = {t["id"] for t in r.json()}
    assert {ta.id, tb.id, own.id} <= ids


async def test_me_teams_have_counts(client, session):
    me, other = await make_user(session), await make_user(session)
    busy = await make_team(session, me, [other])
    quiet = await make_team(session, other, [me])
    await make_participation(session, busy, await make_pool_hack(session, stages=[]))
    await make_participation(
        session, busy, await make_pool_hack(session, stages=[]), PartStatus.declined
    )

    r = await client.get("/api/me", headers=h(me))
    got = {t["id"]: (t["members_count"], t["active_count"]) for t in r.json()["teams"]}
    assert got == {busy.id: (2, 1), quiet.id: (2, 0)}


async def test_list_teams_have_counts(client, session):
    a, b = await make_user(session), await make_user(session)
    admin = await make_user(session, tg_id=SUPERADMIN_TG_ID)
    ta = await make_team(session, a, [b])
    tb = await make_team(session, b)
    await make_participation(
        session, tb, await make_pool_hack(session, stages=[]), PartStatus.participating
    )

    r = await client.get("/api/teams", headers=h(a))
    assert [(t["id"], t["members_count"], t["active_count"]) for t in r.json()] == [(ta.id, 2, 0)]
    r = await client.get("/api/teams", headers=h(admin))
    got = {t["id"]: (t["members_count"], t["active_count"]) for t in r.json()}
    assert got[ta.id] == (2, 0) and got[tb.id] == (1, 1)
    assert {"name", "captain_id", "has_chat"} <= set(r.json()[0])


async def test_team_event_inputs_validated(client, session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    hack = await make_pool_hack(session, stages=STAGES)
    part = await make_participation(session, team, hack, roster=[cap])
    r = await client.get(f"/api/participations/{part.id}", headers=h(cap))
    stage_id = r.json()["stages"][0]["id"]
    url = f"/api/participations/{part.id}/events"
    base = {"stage_id": stage_id, "kind": "personal"}
    r = await client.post(url, json={**base, "title": "  "}, headers=h(cap))
    assert r.status_code == 422
    r = await client.post(
        url, json={**base, "title": "x", "due_at": "2026-11-10T12:00:00"}, headers=h(cap)
    )
    assert r.status_code == 422  # без часового пояса — неоднозначно
    r = await client.post(
        url,
        json={
            **base,
            "title": "x",
            "opens_at": "2026-11-12T12:00:00+03:00",
            "due_at": "2026-11-10T12:00:00+03:00",
        },
        headers=h(cap),
    )
    assert r.status_code == 422
    r = await client.post(
        url, json={**base, "title": "x", "due_at": "2026-11-10T12:00:00+03:00"}, headers=h(cap)
    )
    assert r.status_code == 200
    r = await client.post(
        "/api/proposals",
        json={"team_event_id": 1, "new_due_at": "2026-11-10T12:00:00"},
        headers=h(cap),
    )
    assert r.status_code == 422


async def test_pool_list_has_registration_deadline(client, session):
    user = await make_user(session)
    by_start = await make_pool_hack(session, stages=[], starts_on=date(2030, 12, 5))
    # своё поле хака в UTC — в API всегда МСК
    by_field = await make_pool_hack(
        session,
        stages=[],
        starts_on=date(2030, 12, 6),
        registration_closes_at=datetime(2030, 11, 20, 15, 0, tzinfo=UTC),
    )
    no_dates = await make_pool_hack(session, stages=[])

    r = await client.get("/api/hackathons", headers=h(user))
    assert r.status_code == 200
    got = {x["id"]: (x["registration_deadline"], x["registration_source"]) for x in r.json()}
    assert got == {
        by_field.id: ("2030-11-20T18:00:00+03:00", "hack"),
        by_start.id: ("2030-12-05T23:59:00+03:00", "start"),
        no_dates.id: (None, None),
    }
    r = await client.get(f"/api/hackathons/{by_start.id}", headers=h(user))
    body = r.json()
    assert (body["registration_deadline"], body["registration_source"]) == (
        "2030-12-05T23:59:00+03:00",
        "start",
    )
    assert body["registration_closes_at"] is None  # собственное поле хака пустое


async def test_list_hackathons_has_my_participations(client, session):
    me, other = await make_user(session), await make_user(session)
    mine = await make_team(session, me)
    joined = await make_team(session, other, [me])
    foreign = await make_team(session, other)
    taken = await make_pool_hack(session, stages=[])
    free = await make_pool_hack(session, stages=[])
    p1 = await make_participation(session, mine, taken)
    p2 = await make_participation(session, joined, taken, status=PartStatus.declined)
    await make_participation(session, foreign, free)

    r = await client.get("/api/hackathons", headers=h(me))
    assert r.status_code == 200
    got = {x["id"]: x["my_participations"] for x in r.json()}
    assert got == {
        taken.id: [
            {"participation_id": p1.id, "team_id": mine.id, "status": "considering"},
            {"participation_id": p2.id, "team_id": joined.id, "status": "declined"},
        ],
        free.id: [],
    }
    r = await client.get("/api/hackathons", headers=h(other))
    got = {x["id"]: [p["team_id"] for p in x["my_participations"]] for x in r.json()}
    assert got == {taken.id: [joined.id], free.id: [foreign.id]}


async def test_hackathon_detail_lists_viewer_team_participations(client, session):
    cap, stranger = await make_user(session), await make_user(session)
    team = await make_team(session, cap)
    hack = await make_pool_hack(session, stages=[])

    r = await client.get(f"/api/hackathons/{hack.id}", headers=h(cap))
    assert r.status_code == 200 and r.json()["my_participations"] == []

    r = await client.post(
        f"/api/teams/{team.id}/participations", json={"hackathon_id": hack.id}, headers=h(cap)
    )
    assert r.status_code == 200
    part_id = r.json()["id"]
    r = await client.get(f"/api/hackathons/{hack.id}", headers=h(cap))
    assert r.json()["my_participations"] == [
        {"participation_id": part_id, "team_id": team.id, "status": "considering"}
    ]
    r = await client.get(f"/api/hackathons/{hack.id}", headers=h(stranger))
    assert r.json()["my_participations"] == []


async def test_submit_returns_registration_deadline(client, session):
    author = await make_user(session)
    r = await client.post(
        "/api/hackathons",
        json={"draft": DRAFT, "source_url": "https://example.com/h/deadline"},
        headers=h(author),
    )
    assert r.status_code == 200
    assert (r.json()["registration_deadline"], r.json()["registration_source"]) == (
        "2030-12-05T23:59:00+03:00",
        "start",
    )


async def test_archived_list_for_regular_user(client, session):
    user = await make_user(session)
    archived = await make_pool_hack(
        session, stages=[], status=HackStatus.archived, starts_on=date(2020, 3, 1)
    )
    await make_pool_hack(session, stages=[], starts_on=date(2030, 3, 1))
    await make_pool_hack(session, stages=[], status=HackStatus.review)

    r = await client.get("/api/hackathons?status=archived", headers=h(user))
    assert r.status_code == 200
    assert [(x["id"], x["status"]) for x in r.json()] == [(archived.id, "archived")]
    assert r.json()[0]["registration_deadline"] == "2020-03-01T23:59:00+03:00"


async def test_me_teams_have_color(client, session):
    me, other = await make_user(session), await make_user(session)
    mine = await make_team(session, me)
    joined = await make_team(session, other, [me])
    mine.color, joined.color = 3, 5
    await session.flush()

    r = await client.get("/api/me", headers=h(me))
    assert r.status_code == 200
    assert {t["id"]: t["color"] for t in r.json()["teams"]} == {mine.id: 3, joined.id: 5}


async def test_calendar_route(client, session):
    me = await make_user(session)
    team = await make_team(session, me)
    team.color = 2
    hack = await make_pool_hack(
        session,
        title="Хак Календарь",
        starts_on=date(2030, 12, 5),
        ends_on=date(2030, 12, 7),
        stages=[{"title": "Отбор", "starts_on": date(2030, 12, 5)}],
    )
    part = await make_participation(session, team, hack, PartStatus.participating)
    (stage,) = await stages_of(session, hack)
    ev = await make_team_event(
        session,
        part,
        stage=stage,
        title="Сдать",
        kind=EventKind.team,
        due_at=msk(2030, 12, 6, 18),
        action_url="https://example.com/send",
    )

    r = await client.get(
        "/api/me/calendar", params={"start": "2030-12-01", "end": "2030-12-31"}, headers=h(me)
    )
    assert r.status_code == 200
    assert r.json() == {
        "teams": [{"id": team.id, "name": team.name, "color": 2}],
        "hacks": [
            {
                "participation_id": part.id,
                "team_id": team.id,
                "hack_id": hack.id,
                "title": "Хак Календарь",
                "status": "participating",
                "starts_on": "2030-12-05",
                "ends_on": "2030-12-07",
                "stages": [{"title": "Отбор", "starts_on": "2030-12-05", "ends_on": None}],
            }
        ],
        "events": [
            {
                "team_event_id": ev.id,
                "participation_id": part.id,
                "team_id": team.id,
                "title": "Сдать",
                "kind": "team",
                "opens_at": None,
                "due_at": "2030-12-06T18:00:00+03:00",
                "action_url": "https://example.com/send",
            }
        ],
    }

    r = await client.get(
        "/api/me/calendar", params={"start": "2030-12-31", "end": "2030-12-01"}, headers=h(me)
    )
    assert r.status_code == 422
    r = await client.get(
        "/api/me/calendar", params={"start": "2030-12-01", "end": "2031-03-01"}, headers=h(me)
    )
    assert r.status_code == 422
    r = await client.get("/api/me/calendar", params={"start": "2030-12-01"}, headers=h(me))
    assert r.status_code == 422


def _fake_extract(
    monkeypatch,
    draft: dict | None = None,
    error: Exception | None = None,
    warnings: list[str] | None = None,
):
    from hackit.domain.types import AIDraft, ImportStep
    from hackit.importer import extract

    async def _checked(url, llm, on_step=None):
        for step in (ImportStep.fetch, ImportStep.ai, ImportStep.check):
            if on_step is not None:
                await on_step(step)
        if error is not None:
            raise error
        data = {"event_type": "hackathon", "team_participation": True, **(draft or DRAFT)}
        return extract.Checked(AIDraft.model_validate(data), list(warnings or []))

    async def _extract(url, llm, on_step=None):
        return (await _checked(url, llm, on_step)).draft

    monkeypatch.setattr(extract, "extract_checked", _checked)
    monkeypatch.setattr(extract, "extract", _extract)


async def test_import_start_then_poll(client, session, monkeypatch):
    user = await make_user(session)
    _fake_extract(monkeypatch, warnings=["Это конференция или митап, а не хакатон"])
    r = await client.post("/api/import-jobs", json={"url": "https://x.ru/h"}, headers=h(user))
    assert r.status_code == 200
    job_id = r.json()["id"]
    # фоновая задача (BackgroundTasks) уже отработала: ASGITransport ждёт её до ответа
    r = await client.get(f"/api/import-jobs/{job_id}", headers=h(user))
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "done" and body["step"] is None
    assert body["steps_done"] == ["fetch", "ai", "check", "dups"]
    assert body["draft"]["title"] == "Хак Тест"
    assert body["duplicates"] == [] and body["registration_closed"] is False
    assert body["warnings"] == ["Это конференция или митап, а не хакатон"]
    assert "event_type" not in body["draft"]
    assert body["error"] == ""


async def test_import_job_failure_reported(client, session, monkeypatch):
    from hackit.importer.extract import ExtractError

    user = await make_user(session)
    _fake_extract(monkeypatch, error=ExtractError("Страница не открылась: 404"))
    r = await client.post("/api/import-jobs", json={"url": "https://x.ru/h"}, headers=h(user))
    body = (await client.get(f"/api/import-jobs/{r.json()['id']}", headers=h(user))).json()
    assert body["status"] == "failed" and body["error"] == "Страница не открылась: 404"
    assert body["draft"] is None and body["duplicates"] == []


async def test_import_start_reuses_running_job(client, session, monkeypatch):
    from hackit.domain import imports
    from hackit.domain.types import Actor

    user = await make_user(session)
    running = await imports.start(session, Actor(user.id, False), "https://x.ru/a")
    _fake_extract(monkeypatch, error=AssertionError("вторая задача не запускается"))
    r = await client.post("/api/import-jobs", json={"url": "https://x.ru/a/"}, headers=h(user))
    assert r.json() == {"id": running.id}
    body = (await client.get(f"/api/import-jobs/{running.id}", headers=h(user))).json()
    assert body["status"] == "running"
    # другая ссылка, пока прошлая разбирается, — 409, а не черновик прошлой ссылки
    r = await client.post("/api/import-jobs", json={"url": "https://x.ru/b"}, headers=h(user))
    assert r.status_code == 409
    assert r.json()["detail"] == "Прошлая ссылка ещё разбирается — подождите минуту"


async def test_import_job_of_other_user_404(client, session, monkeypatch):
    user, other = await make_user(session), await make_user(session)
    _fake_extract(monkeypatch)
    r = await client.post("/api/import-jobs", json={"url": "https://x.ru/h"}, headers=h(user))
    job_id = r.json()["id"]
    assert (await client.get(f"/api/import-jobs/{job_id}", headers=h(other))).status_code == 404
    assert (await client.get(f"/api/import-jobs/{job_id + 999}", headers=h(user))).status_code == (
        404
    )


async def test_legacy_import_endpoint_still_returns_draft(client, session, monkeypatch):
    user = await make_user(session)
    _fake_extract(monkeypatch)
    r = await client.post("/api/imports", json={"url": "https://x.ru/h"}, headers=h(user))
    assert r.status_code == 200
    assert r.json()["draft"]["title"] == "Хак Тест" and r.json()["duplicates"] == []
    spec = json.loads(OPENAPI.read_text())
    assert spec["paths"]["/api/imports"]["post"]["deprecated"] is True


async def test_rename_route(client, session):
    cap, member = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [member])
    other = await make_team(session, cap)
    url = f"/api/teams/{team.id}"
    r = await client.patch(url, json={"name": "  Ночные совы "}, headers=h(cap))
    assert r.status_code == 200
    assert r.json() == {
        "id": team.id,
        "name": "Ночные совы",
        "captain_id": cap.id,
        "has_chat": False,
    }
    r = await client.get(url, headers=h(member))
    assert r.json()["name"] == "Ночные совы"

    r = await client.patch(url, json={"name": "Захват"}, headers=h(member))
    assert r.status_code == 403
    assert r.json()["detail"] == "Переименовать команду может только капитан"
    r = await client.patch(url, json={"name": other.name}, headers=h(cap))
    assert r.status_code == 409
    assert r.json()["detail"] == "Команда с таким названием уже есть"
    r = await client.patch(url, json={"name": "   "}, headers=h(cap))
    assert r.status_code == 422
    assert r.json()["detail"] == "Название команды не может быть пустым"
    r = await client.patch(f"/api/teams/{team.id + 10_000}", json={"name": "X"}, headers=h(cap))
    assert r.status_code == 404


async def test_get_team_route_has_bind_url(client, session):
    cap, member = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [member])
    url = f"/api/teams/{team.id}"
    r = await client.get(url, headers=h(cap))
    assert r.status_code == 200
    assert r.json()["bind_url"] == f"https://t.me/hackit_test_bot?startgroup=bind-{team.id}"
    r = await client.get(url, headers=h(member))
    assert r.json()["bind_url"] is None
