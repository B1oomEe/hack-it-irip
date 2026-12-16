from datetime import timedelta
from itertools import combinations

import pytest
from sqlalchemy import select

from hackit import clock
from hackit.db.models import Hackathon, Stage
from hackit.domain import participation, people, pool, teams
from hackit.domain import submissions as sub
from hackit.domain.errors import Conflict, Forbidden, Invalid, NotFound
from hackit.domain.types import HackathonDraft, PartStatus
from tests.factories import (
    actor,
    make_participation,
    make_state,
    make_submission_case,
    make_team,
    make_team_event,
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


A = "https://example.org/Слайды%20А?x=1&x=2#часть"
B = "http://example.org:8080/b"


async def test_only_assignee_can_set_link_and_only_captain_can_confirm(session, case):
    k, u, p, a, _ = case
    args = session, actor(k), p.id, a
    now = clock.now()
    with pytest.raises(Conflict):
        await sub.confirm(*args, revision=0, now=now)
    v = await sub.add_item(*args, title="Демо", assignee_id=u.id, revision=0)
    item = v.items[0].id
    with pytest.raises(Conflict):
        await sub.confirm(*args, revision=1, now=now)
    with pytest.raises(Forbidden):
        await sub.set_link(*args, item, url=A, revision=1)
    await sub.set_link(session, actor(u), p.id, a, item, url=A, revision=1)
    with pytest.raises(Forbidden):
        await sub.confirm(session, actor(u, True), p.id, a, revision=2, now=now)
    confirmed = await sub.confirm(*args, revision=2, now=now)
    assert confirmed.confirmed_by == k.id and confirmed.confirmed_at == now
    assert await sub.confirm(*args, revision=2, now=now + timedelta(hours=1)) == confirmed
    assert await sub.reassign(*args, item, revision=2, assignee_id=u.id) == confirmed
    v = await sub.reassign(*args, item, revision=2, assignee_id=k.id)
    assert v.revision == 3 and v.items[0].url == A and v.confirmed_at is None
    with pytest.raises(Forbidden):
        await sub.set_link(session, actor(u), p.id, a, item, url=B, revision=3)
    await sub.set_link(*args, item, url=B, revision=3)
    await sub.confirm(*args, revision=4, now=now)
    v = await sub.add_item(*args, title="Видео", assignee_id=u.id, revision=4)
    assert v.confirmed_by is None and (v.ready_count, v.total, v.revision) == (1, 2, 5)


async def test_invalid_or_same_url_preserves_confirmation_and_previous_link(session, case):
    k, _, p, a, _ = case
    args = session, actor(k), p.id, a
    v = await sub.add_item(*args, title="Файл", assignee_id=k.id, revision=0)
    item = v.items[0].id
    await sub.set_link(*args, item, url="  " + A + "  ", revision=1)
    confirmed = await sub.confirm(*args, revision=2, now=clock.now())
    assert confirmed.items[0].url == A
    assert await sub.set_link(*args, item, url=A, revision=2) == confirmed
    with pytest.raises(Invalid, match="Добавьте ссылку"):
        await sub.set_link(*args, item, url=" \n ", revision=2)
    for bad in (
        "example.org",
        "//host",
        "https:///path",
        "javascript:alert(1)",
        "ftp://site",
        "https://user@site",
        "http://user:pass@site",
        "https://@site",
        "https://[x",
        "http://foo:99999",
        "https://a b",
        "https://foo\nbar",
        "https://a\\b",
        "http://.",
        "https://a:abc",
        "https://%00",
        "https://ex.org/a\x00b",
    ):
        with pytest.raises(Invalid, match="Укажите полную ссылку"):
            await sub.set_link(*args, item, url=bad, revision=2)
    assert await sub.get_view(*args) == confirmed
    await sub.set_link(*args, item, url=B, revision=2)
    with pytest.raises(Conflict):
        await sub.set_link(*args, item, url=A, revision=2)
    assert (await sub.get_view(*args)).items[0].url == B
    reverted = await sub.set_link(*args, item, url=A, revision=3)
    assert reverted.revision == 4 and reverted.confirmed_at is None


@pytest.mark.parametrize("change", ["case", "roster", "deactivate", "team"])
async def test_invalidating_confirmation_preserves_all_links(session, case, change):
    k, u, p, a, b = case
    args = session, actor(k), p.id, a
    for rev in (0, 2):
        v = await sub.add_item(*args, title=f"Слайды {rev}", assignee_id=u.id, revision=rev)
        await sub.set_link(session, actor(u), p.id, a, v.items[-1].id, url=A, revision=rev + 1)
    confirmed = await sub.confirm(*args, revision=4, now=clock.now())
    await participation.set_cases(session, actor(k), p.id, [a, b])
    assert await sub.get_view(*args) == confirmed
    if change == "case":
        await participation.set_cases(session, actor(k), p.id, [b])
        await participation.set_cases(session, actor(k), p.id, [a])
    elif change == "roster":
        await participation.set_roster(session, actor(k), p.id, [k.id])
    elif change == "deactivate":
        await people.deactivate(session, actor(k, True), u.id)
    else:
        await teams.leave(session, actor(u), p.team_id)
    fresh = await sub.get_view(*args)
    assert fresh.confirmed_at is None and fresh.revision == 5
    assert fresh.ready_count == 2 and [i.url for i in fresh.items] == [A, A]
    with pytest.raises(Conflict):
        await sub.confirm(*args, revision=4, now=clock.now())
    if change != "case":
        assert not fresh.can_confirm and all(i.assignee is None for i in fresh.items)
        with pytest.raises(Conflict):
            await sub.confirm(*args, revision=5, now=clock.now())
    else:
        assert fresh.can_confirm


@pytest.mark.parametrize("missing", list(combinations(range(5), 2)))
async def test_five_closed_tasks_do_not_hide_two_missing_links(session, case, missing):
    k, u, p, a, _ = case
    args = session, actor(k), p.id, a
    stage = await session.scalar(select(Stage).where(Stage.hackathon_id == p.hackathon_id))
    titles = ("Презентация", "Прототип", "Репозиторий", "Видео", "Документация")
    for index, title in enumerate(titles):
        who = (k, u)[index % 2]
        event = await make_team_event(session, p, stage=stage, title=title, assignee=who)
        await make_state(session, event, who, done_at=clock.now(), done_by=who)
        v = await sub.add_item(*args, title=title, assignee_id=who.id, revision=index)
    before = await participation.get_view(session, actor(k), p.id)
    assert len(before.stages[0].events) == 5
    assert all(e.statuses[0].done_at for e in before.stages[0].events)
    for i in [i for i in range(5) if i not in missing] + list(missing):
        v = await sub.set_link(
            session,
            actor((k, u)[i % 2]),
            p.id,
            a,
            v.items[i].id,
            url=f"https://example.org/{i}",
            revision=v.revision,
        )
        if v.revision == 8:
            v = await sub.get_view(*args)
            assert (v.ready_count, v.total, v.can_confirm) == (3, 5, False)
            assert [item.title for item in v.items if not item.url] == [titles[j] for j in missing]
    v = await sub.get_view(*args)
    assert v.ready_count == 5 and v.can_confirm and v.confirmed_at is None
    assert await participation.get_view(session, actor(k), p.id) == before
