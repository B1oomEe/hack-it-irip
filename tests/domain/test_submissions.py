import pytest
from sqlalchemy import select

from hackit import clock
from hackit.db.models import Hackathon
from hackit.domain import participation, people, pool, teams
from hackit.domain import submissions as sub
from hackit.domain.errors import Conflict, Forbidden, Invalid, NotFound
from hackit.domain.types import HackathonDraft, PartStatus
from tests.factories import (
    actor,
    make_participation,
    make_submission_case,
    make_team,
    make_user,
)


@pytest.fixture
async def case(session):
    return await make_submission_case(session)


async def test_empty_read_does_not_create_list(session, case):
    from hackit.db.models import Submission

    k, u, p, a, _ = case
    view = await sub.get_view(session, actor(k), p.id, a)
    assert (view.total, view.ready_count, view.revision) == (0, 0, 0)
    assert not view.can_confirm and view.confirmed_at is None
    assert [x.id for x in view.assignees] == [k.id, u.id]
    assert (
        await session.scalar(select(Submission.id).where(Submission.participation_id == p.id))
        is None
    )


async def test_assign_in_order_unique_titles_and_replay(session, case):
    k, u, p, a, _ = case
    args = session, actor(k), p.id, a
    for bad in ("  ", "x" * 121, "a\0b"):
        with pytest.raises(Invalid):
            await sub.add_item(*args, title=bad, assignee_id=k.id, revision=0)
    first = await sub.add_item(*args, title="  Ссылка на прототип ", assignee_id=k.id, revision=0)
    assert first.revision == 1
    for rev in (0, 1):
        with pytest.raises(Conflict):
            await sub.add_item(*args, title="ССЫЛКА  на\tпрототип", assignee_id=u.id, revision=rev)
    await sub.add_item(*args, title="Презентация", assignee_id=u.id, revision=1)
    view = await sub.get_view(session, actor(u), p.id, a)
    assert (view.total, view.ready_count, view.revision) == (2, 0, 2)
    assert [(i.title, i.assignee.display_name, i.can_edit_link) for i in view.items] == [
        ("Ссылка на прототип", "Вера", False),
        ("Презентация", "Максим", True),
    ]
    assert not view.can_manage and not view.assignees


async def test_team_case_and_item_boundaries(session, case):
    k, u, p, a, b = case
    other = await make_user(session)
    team = await make_team(session, other)
    hack = await session.get(Hackathon, p.hackathon_id)
    p2 = await make_participation(session, team, hack, PartStatus.participating, [other])
    await participation.set_cases(session, actor(other), p2.id, [a])
    args = session, actor(k), p.id, a
    with pytest.raises(Invalid):
        await sub.add_item(*args, title="Тест", assignee_id=other.id, revision=0)
    v = await sub.add_item(*args, title="Тест", assignee_id=u.id, revision=0)
    assert not (await sub.get_view(session, actor(other), p2.id, a)).items
    assert not (await sub.get_view(session, actor(k), p.id, b)).items
    with pytest.raises(NotFound):
        await sub.get_view(session, actor(other), p2.id, b)
    with pytest.raises(NotFound):
        await sub.reassign(session, actor(k), p.id, b, v.items[0].id, assignee_id=k.id, revision=0)
    for admin in (False, True):
        with pytest.raises(Forbidden):
            await sub.get_view(session, actor(other, admin), p.id, a)
        with pytest.raises(Forbidden):
            await sub.add_item(
                session, actor(u, admin), p.id, a, title="Б", assignee_id=u.id, revision=1
            )
        with pytest.raises(Forbidden):
            await sub.reassign(
                session, actor(u, admin), p.id, a, v.items[0].id, assignee_id=k.id, revision=1
            )


async def test_choice_preserves_items_but_removal_hides_and_invalidates(session, case):
    k, u, p, a, b = case
    args = session, actor(k), p.id
    view = await sub.add_item(*args, a, title="Видео", assignee_id=u.id, revision=0)
    await participation.set_cases(*args, [b, a])
    assert await sub.get_view(*args, a) == view
    await participation.set_cases(*args, [b])
    with pytest.raises(NotFound):
        await sub.get_view(*args, a)
    draft = HackathonDraft(title="Финал", starts_on="2026-01-02", ends_on="2026-01-05")
    with pytest.raises(Conflict, match="материал"):
        await pool.update(session, actor(k, True), p.hackathon_id, draft, clock.now())
    await participation.set_cases(*args, [a])
    restored = await sub.get_view(*args, a)
    assert restored.items == view.items and restored.revision == 2


@pytest.mark.parametrize("loss", ["roster", "leave", "remove", "deactivate"])
async def test_loss_requires_explicit_reassignment(session, case, loss):
    k, u, p, a, _ = case
    args = session, actor(k), p.id, a
    v = await sub.add_item(*args, title="Видео", assignee_id=u.id, revision=0)
    if loss == "roster":
        await participation.set_roster(session, actor(k), p.id, [k.id])
        assert not (await sub.get_view(session, actor(u), p.id, a)).items[0].can_edit_link
    else:
        if loss == "leave":
            await teams.leave(session, actor(u), p.team_id)
        elif loss == "remove":
            await teams.remove_member(session, actor(k), p.team_id, u.id)
        else:
            await people.deactivate(session, actor(k, True), u.id)
        with pytest.raises(Forbidden):
            await sub.get_view(session, actor(u), p.id, a)
    view = await sub.get_view(*args)
    assert view.revision == 2 and view.items[0].assignee is None
    with pytest.raises(Invalid):
        await sub.reassign(*args, v.items[0].id, assignee_id=u.id, revision=2)
    if loss == "roster":
        await participation.set_roster(session, actor(k), p.id, [k.id, u.id])
    elif loss == "deactivate":
        await people.add_to_whitelist(session, actor(k, True), u.username)
    assert (await sub.get_view(*args)).items[0].assignee is None
    new = await sub.reassign(*args, v.items[0].id, assignee_id=k.id, revision=2)
    assert new.items[0].can_edit_link and new.revision == 3
    assert await sub.reassign(*args, v.items[0].id, assignee_id=k.id, revision=3) == new


async def test_current_captain_even_outside_roster_and_read_only_status(session, case):
    k, u, p, a, _ = case
    await participation.set_roster(session, actor(k), p.id, [k.id])
    await teams.transfer_captain(session, actor(k), p.team_id, u.id)
    with pytest.raises(Forbidden):
        await sub.add_item(session, actor(k), p.id, a, title="А", assignee_id=k.id, revision=0)
    args = session, actor(u), p.id
    v = await sub.add_item(*args, a, title="А", assignee_id=k.id, revision=0)
    assert [x.id for x in v.assignees] == [k.id]
    await participation.set_status(*args, PartStatus.declined, clock.now())
    view = await sub.get_view(*args, a)
    assert not view.can_manage and not view.can_confirm and not view.assignees
    assert not (await sub.get_view(session, actor(k), p.id, a)).items[0].can_edit_link
    with pytest.raises(Conflict):
        await sub.add_item(*args, a, title="Б", assignee_id=k.id, revision=1)
