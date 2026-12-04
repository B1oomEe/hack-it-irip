"""Контракт hackit.domain.proposals (Task 12)."""

import pytest

from hackit.db.models import DateProposal
from hackit.domain import proposals
from hackit.domain.errors import Conflict, Forbidden, Invalid
from hackit.domain.types import EventKind, PartStatus, ProposalStatus
from hackit.notify.messages import date_proposal
from tests.factories import (
    actor,
    base_events_of,
    copy_base_events,
    make_participation,
    make_pool_hack,
    make_team,
    make_user,
)
from tests.helpers import msk, outbox_row, row_msg

SA_TG = 42
NOW = msk(2026, 11, 5, 14, 0)
OLD_DUE = msk(2026, 11, 10, 23, 59)
NEW_DUE = msk(2026, 11, 12, 18, 0)
OPENS = msk(2026, 11, 1, 10, 0)


async def _setup(s):
    cap = await make_user(s, display_name="Рома")
    m = await make_user(s, display_name="Дима")
    team = await make_team(s, cap, [m])
    h = await make_pool_hack(
        s,
        title="Цифровой прорыв",
        stages=[
            {
                "title": "Отбор",
                "events": [
                    {
                        "title": "Регистрация",
                        "kind": EventKind.personal,
                        "opens_at": OPENS,
                        "due_at": OLD_DUE,
                    }
                ],
            }
        ],
    )
    [be] = await base_events_of(s, h)
    p = await make_participation(s, team, h, PartStatus.participating, roster=[cap, m])
    [te] = await copy_base_events(s, p, h)
    return cap, m, be, te


async def _propose(s, who, **target):
    return await proposals.propose(
        s,
        actor(who),
        new_opens_at=None,
        new_due_at=NEW_DUE,
        comment="У нас защита позже",
        now=NOW,
        superadmin_tg_id=SA_TG,
        **target,
    )


async def test_team_event_proposal_goes_to_captain(session):
    cap, m, be, te = await _setup(session)
    outsider = await make_user(session)
    with pytest.raises(Forbidden):
        await _propose(session, outsider, team_event_id=te.id)
    with pytest.raises(Invalid):
        await _propose(session, m, team_event_id=te.id, base_event_id=be.id)
    with pytest.raises(Invalid):
        await _propose(session, m)

    pr = await _propose(session, m, team_event_id=te.id)
    assert isinstance(pr, DateProposal)
    assert (pr.team_event_id, pr.base_event_id, pr.proposer_id) == (te.id, None, m.id)
    assert (pr.new_opens_at, pr.new_due_at, pr.status) == (None, NEW_DUE, ProposalStatus.pending)

    row = await outbox_row(session, f"prop:{pr.id}")
    assert row is not None and row.chat_id == cap.tg_id
    msg = row_msg(row)
    assert msg == date_proposal(
        pr.id, "Дима", "Цифровой прорыв", "Регистрация", OLD_DUE, NEW_DUE, "У нас защита позже"
    )
    assert [b.callback_data for b in msg.buttons[0]] == [f"prop:ok:{pr.id}", f"prop:no:{pr.id}"]


async def test_base_event_proposal_goes_to_superadmin(session):
    _, _, be, _ = await _setup(session)
    anyone = await make_user(session, display_name="Петя")  # не в команде — пул видят все
    pr = await _propose(session, anyone, base_event_id=be.id)
    assert (pr.team_event_id, pr.base_event_id) == (None, be.id)
    row = await outbox_row(session, f"prop:{pr.id}")
    assert row is not None and row.chat_id == SA_TG
    assert row_msg(row) == date_proposal(
        pr.id, "Петя", "Цифровой прорыв", "Регистрация", OLD_DUE, NEW_DUE, "У нас защита позже"
    )


async def test_accept_updates_event(session):
    cap, m, _, te = await _setup(session)
    pr = await _propose(session, m, team_event_id=te.id)
    with pytest.raises(Forbidden):
        await proposals.decide(session, actor(m), pr.id, True, NOW)

    await proposals.decide(session, actor(cap), pr.id, True, NOW)

    await session.refresh(pr)
    await session.refresh(te)
    assert (pr.status, pr.decided_by) == (ProposalStatus.accepted, cap.id)
    assert te.due_at == NEW_DUE
    assert te.opens_at == OPENS  # не предлагали — не меняется
    assert te.overridden is True  # унаследованный ивент получил свою дату
    with pytest.raises(Conflict):
        await proposals.decide(session, actor(cap), pr.id, True, NOW)

    pr2 = await proposals.propose(
        session,
        actor(m),
        team_event_id=te.id,
        new_opens_at=None,
        new_due_at=msk(2026, 11, 20),
        comment="",
        now=NOW,
        superadmin_tg_id=SA_TG,
    )
    await proposals.decide(session, actor(cap), pr2.id, False, NOW)
    await session.refresh(pr2)
    await session.refresh(te)
    assert pr2.status == ProposalStatus.rejected
    assert te.due_at == NEW_DUE


async def test_accept_base_proposal_propagates_to_teams(session):
    cap, m, be, te = await _setup(session)
    sa = await make_user(session, tg_id=SA_TG)
    pr = await _propose(session, m, base_event_id=be.id)
    with pytest.raises(Forbidden):  # базовый ивент решает только суперадмин
        await proposals.decide(session, actor(cap), pr.id, True, NOW)

    await proposals.decide(session, actor(sa, True), pr.id, True, NOW)

    await session.refresh(be)
    await session.refresh(te)
    assert (be.opens_at, be.due_at) == (OPENS, NEW_DUE)
    assert (te.due_at, te.overridden) == (NEW_DUE, False)
    key = f"moved:{te.id}:{m.id}:{NEW_DUE.isoformat()}"
    assert await outbox_row(session, key) is not None
