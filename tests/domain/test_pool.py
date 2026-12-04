"""Контракт hackit.domain.pool (Task 10)."""

from datetime import date, timedelta

import pytest
from sqlalchemy import select

from hackit.db.models import (
    ActionState,
    BaseEvent,
    Case,
    FeedItem,
    HackLink,
    ReviewBrief,
    Stage,
    TeamEvent,
)
from hackit.domain import pool
from hackit.domain.errors import Conflict, Forbidden, Invalid
from hackit.domain.types import (
    BriefAI,
    BriefStatus,
    CaseDraft,
    EventDraft,
    EventKind,
    HackathonDraft,
    HackStatus,
    LinkDraft,
    PartStatus,
    StageDraft,
)
from hackit.notify import outbox
from hackit.notify.messages import (
    Button,
    deadline_moved,
    hack_announce,
    override_question,
    review_result,
)
from tests.factories import (
    actor,
    base_events_of,
    copy_base_events,
    make_participation,
    make_pool_hack,
    make_team,
    make_user,
    stages_of,
)
from tests.helpers import msk, outbox_row, outbox_rows, row_msg

SA_TG = 42
NOW = msk(2026, 11, 3, 12, 0)
OLD_DUE = msk(2026, 11, 10, 23, 59)
NEW_DUE = msk(2026, 11, 12, 23, 59)
NEW_DUE_ISO = "2026-11-12T23:59:00+03:00"


async def _sa(s):
    u = await make_user(s, tg_id=SA_TG, display_name="Рома")
    return actor(u, True)


def test_normalize_url():
    assert (
        pool.normalize_url("https://www.Hacks-AI.ru/events/1/?utm_source=tg#reg")
        == "https://hacks-ai.ru/events/1"
    )
    assert pool.normalize_url("https://x.ru/a/?id=5&utm_medium=x") == "https://x.ru/a?id=5"
    assert pool.normalize_url("https://x.ru/") == "https://x.ru"


def _submit_draft() -> HackathonDraft:
    return HackathonDraft(
        title="Цифровой прорыв",
        organizer="АНО",
        starts_on="2026-11-01",
        ends_on="2026-11-20",
        links=[LinkDraft(label="Регламент", url="https://x.ru/rules")],
        cases=[CaseDraft(title="Кейс РЖД", track="Транспорт")],
        stages=[
            StageDraft(
                title="Отбор",
                starts_on="2026-11-01",
                ends_on="2026-11-10",
                events=[
                    EventDraft(
                        title="Регистрация",
                        kind=EventKind.personal,
                        due_at="2026-11-05",
                        action_url="https://x.ru/reg",
                    ),
                    EventDraft(
                        title="Защита",
                        kind=EventKind.milestone,
                        opens_at="2026-11-09T15:00",
                        due_at="2026-11-09T15:00",
                    ),
                ],
            ),
            StageDraft(
                title="После итогов",
                is_post_results=True,
                events=[EventDraft(title="Скачать сертификат", kind=EventKind.personal)],
            ),
        ],
    )


async def test_submit_goes_to_review_with_pending_brief(session):
    author = await make_user(session, display_name="Дима")
    h = await pool.submit(
        session,
        actor(author),
        _submit_draft(),
        "https://www.Hacks-AI.ru/events/1/?utm_source=tg#reg",
        NOW,
        superadmin_tg_id=SA_TG,
    )
    assert h.status == HackStatus.review
    assert h.source_url == "https://hacks-ai.ru/events/1"
    assert h.submitted_by == author.id
    assert (h.title, h.organizer) == ("Цифровой прорыв", "АНО")
    assert (h.starts_on, h.ends_on) == (date(2026, 11, 1), date(2026, 11, 20))

    stages = await stages_of(session, h)
    assert [(st.title, st.is_post_results) for st in stages] == [
        ("Отбор", False),
        ("После итогов", True),
    ]
    assert stages[0].sort < stages[1].sort
    assert (stages[0].starts_on, stages[0].ends_on) == (date(2026, 11, 1), date(2026, 11, 10))
    evs = await base_events_of(session, h)
    assert [(e.title, e.kind, e.opens_at, e.due_at) for e in evs] == [
        ("Регистрация", EventKind.personal, None, msk(2026, 11, 5, 23, 59)),
        ("Защита", EventKind.milestone, msk(2026, 11, 9, 15, 0), msk(2026, 11, 9, 15, 0)),
        ("Скачать сертификат", EventKind.personal, None, None),
    ]
    assert evs[0].action_url == "https://x.ru/reg"
    cases = list(await session.scalars(select(Case).where(Case.hackathon_id == h.id)))
    assert [(c.title, c.track) for c in cases] == [("Кейс РЖД", "Транспорт")]
    links = list(await session.scalars(select(HackLink).where(HackLink.hackathon_id == h.id)))
    assert [(x.label, x.url) for x in links] == [("Регламент", "https://x.ru/rules")]

    # публикует и рассылает генератор досье (tests/domain/test_briefs.py), не submit
    brief = await session.get(ReviewBrief, h.id)
    assert (brief.status, brief.attempts, brief.notified_at, brief.error) == (
        BriefStatus.pending,
        0,
        None,
        "",
    )
    assert brief.created_at == NOW
    assert await outbox_rows(session, "hack:") == []


async def test_submit_duplicate_url_conflict(session):
    author = await make_user(session)
    await make_pool_hack(session, stages=[], source_url="https://hacks-ai.ru/events/1")
    await make_pool_hack(
        session, stages=[], status=HackStatus.review, source_url="https://hacks-ai.ru/events/2"
    )
    for url in ("https://WWW.hacks-ai.ru/events/1/?utm_medium=x", "https://hacks-ai.ru/events/2#t"):
        with pytest.raises(Conflict):
            await pool.submit(
                session, actor(author), _submit_draft(), url, NOW, superadmin_tg_id=SA_TG
            )
    assert await outbox_rows(session, "hack:") == []


async def test_only_superadmin_reviews(session):
    sa = await _sa(session)
    author = await make_user(session)
    other = await make_user(session)
    h = await make_pool_hack(
        session, stages=[], status=HackStatus.review, submitter=author, title="Хак А"
    )
    h2 = await make_pool_hack(
        session, stages=[], status=HackStatus.review, submitter=author, title="Хак Б"
    )

    with pytest.raises(Forbidden):
        await pool.review(session, actor(other), h.id, True, NOW)
    with pytest.raises(Forbidden):
        await pool.review(session, actor(author), h.id, True, NOW)

    await pool.review(session, sa, h.id, True, NOW)
    await pool.review(session, sa, h2.id, False, NOW)
    await session.refresh(h)
    await session.refresh(h2)
    assert (h.status, h.reviewed_by) == (HackStatus.pool, sa.user_id)
    assert (h2.status, h2.reviewed_by) == (HackStatus.rejected, sa.user_id)

    # одобрение публикует: автору рассылка, а не «одобрено»
    assert await outbox_row(session, f"review-result:{h.id}") is None
    assert await outbox_row(session, f"hack:{h.id}:{author.id}") is not None
    no = await outbox_row(session, f"review-result:{h2.id}")
    assert no.chat_id == author.tg_id and row_msg(no) == review_result("Хак Б", False)


async def test_publish_announces_to_every_active_user_with_tg(session):
    author = await make_user(session, display_name="Дима")
    solo = await make_user(session)
    solo_team = await make_team(session, solo)  # команда из одного человека
    cap = await make_user(session)
    member = await make_user(session)
    await make_team(session, cap, [member])
    loner = await make_user(session)
    await make_user(session, is_active=False)
    await make_user(session, tg_id=None)
    h = await make_pool_hack(
        session, stages=[], status=HackStatus.review, submitter=author, title="Хак"
    )

    assert await pool.publish(session, h.id, NOW) is True

    await session.refresh(h)
    assert h.status == HackStatus.pool
    rows = {r.chat_id: r for r in await outbox_rows(session, f"hack:{h.id}:")}
    assert set(rows) == {u.tg_id for u in (author, solo, cap, member, loner)}
    assert rows[solo.tg_id].dedup_key == f"hack:{h.id}:{solo.id}"
    assert row_msg(rows[solo.tg_id]) == hack_announce(
        h.id,
        "Хак",
        "Дима",
        source_url=h.source_url,
        captain_teams=[(solo_team.id, solo_team.name)],
        has_team=True,
    )
    assert row_msg(rows[member.tg_id]).buttons is None
    expected = hack_announce(h.id, "Хак", "Дима", source_url=h.source_url)
    assert row_msg(rows[loner.tg_id]) == expected


async def test_publish_superadmin_copy_has_unpublish_button(session):
    sa_user = await make_user(session, tg_id=SA_TG)
    h = await make_pool_hack(session, stages=[], status=HackStatus.review)
    await pool.publish(session, h.id, NOW, superadmin_tg_id=SA_TG)
    sa_row = await outbox_row(session, f"hack:{h.id}:{sa_user.id}")
    unpublish = Button("🚫 Снять с каталога", callback_data=f"rev:no:{h.id}")
    assert row_msg(sa_row).buttons == [[unpublish]]
    author_row = await outbox_row(session, f"hack:{h.id}:{h.submitted_by}")
    assert row_msg(author_row).buttons is None


async def test_publish_feed_hack_has_no_submitter_name(session):
    author = await make_user(session, display_name="Рома")
    h = await make_pool_hack(
        session, stages=[], status=HackStatus.review, submitter=author, title="Хак"
    )
    session.add(FeedItem(source="hacklist", url="https://feed/1", title="Хак", hackathon_id=h.id))
    await session.flush()
    await pool.publish(session, h.id, NOW)
    (row,) = await outbox_rows(session, f"hack:{h.id}:")
    assert row_msg(row).text.startswith("🆕 Новый хакатон «Хак»")
    assert "Рома" not in row_msg(row).text


async def test_publish_twice_is_noop(session):
    h = await make_pool_hack(session, stages=[], status=HackStatus.review)
    assert await pool.publish(session, h.id, NOW) is True
    before = len(await outbox_rows(session, "hack:"))
    assert await pool.publish(session, h.id, NOW) is False
    assert len(await outbox_rows(session, "hack:")) == before


async def test_publish_ignores_rejected(session):
    h = await make_pool_hack(session, stages=[], status=HackStatus.rejected)
    assert await pool.publish(session, h.id, NOW) is False
    assert await outbox_rows(session, "hack:") == []


async def test_republished_after_reject_announced_again(session):
    # публикация → хак снова в review (как resubmit) → снова publish
    h = await make_pool_hack(session, stages=[], status=HackStatus.review)
    await pool.publish(session, h.id, NOW)
    h.status = HackStatus.review
    await session.flush()
    await pool.publish(session, h.id, NOW + timedelta(days=1))
    # получатель один — автор; второй ключ с меткой времени
    assert len(await outbox_rows(session, f"hack:{h.id}:")) == 2


async def test_unpublish_hack_without_parts(session):
    sa = await _sa(session)
    author = await make_user(session)
    h = await make_pool_hack(session, stages=[], submitter=author, title="Хак")  # pool
    with pytest.raises(Conflict, match="уже рассмотрен"):
        await pool.review(session, sa, h.id, True, NOW)
    await pool.review(session, sa, h.id, False, NOW)
    await session.refresh(h)
    assert h.status == HackStatus.rejected
    no = await outbox_row(session, f"review-result:{h.id}")
    assert no.chat_id == author.tg_id and row_msg(no) == review_result("Хак", False)


async def test_unpublish_hack_with_parts_conflict(session):
    sa = await _sa(session)
    cap = await make_user(session)
    h = await make_pool_hack(session, stages=[])
    await make_participation(session, await make_team(session, cap), h)
    with pytest.raises(Conflict, match="Команды уже взяли"):
        await pool.review(session, sa, h.id, False, NOW)


async def test_review_list_hidden_from_regular_user(session):
    sa = await _sa(session)
    author, other = await make_user(session), await make_user(session)
    in_pool = await make_pool_hack(session, stages=[])
    in_review = await make_pool_hack(session, stages=[], status=HackStatus.review, submitter=author)
    rejected = await make_pool_hack(session, stages=[], status=HackStatus.rejected)

    ids = [h.id for h, _ in await pool.list_pool(session, actor(other))]
    assert in_pool.id in ids and in_review.id not in ids and rejected.id not in ids
    for st in (HackStatus.review, HackStatus.rejected):
        with pytest.raises(Forbidden):
            await pool.list_pool(session, actor(other), st)

    review_ids = [h.id for h, _ in await pool.list_pool(session, sa, HackStatus.review)]
    rejected_ids = [h.id for h, _ in await pool.list_pool(session, sa, HackStatus.rejected)]
    assert in_review.id in review_ids and rejected.id in rejected_ids

    assert (await pool.get(session, actor(other), in_pool.id)).id == in_pool.id
    with pytest.raises(Forbidden):
        await pool.get(session, actor(other), in_review.id)
    assert (await pool.get(session, actor(author), in_review.id)).id == in_review.id


# --- правка пула и распространение дат ---


async def _hack_with_registration(s):
    h = await make_pool_hack(
        s,
        title="Цифровой прорыв",
        stages=[
            {
                "title": "Отбор",
                "events": [{"title": "Регистрация", "kind": EventKind.personal, "due_at": OLD_DUE}],
            }
        ],
    )
    [st] = await stages_of(s, h)
    [be] = await base_events_of(s, h)
    return h, st, be


def _draft(st: Stage, be: BaseEvent, due: str, extra_events=()) -> HackathonDraft:
    return HackathonDraft(
        title="Цифровой прорыв",
        starts_on="2026-11-01",
        ends_on="2026-11-20",
        stages=[
            StageDraft(
                id=st.id,
                title="Отбор",
                events=[
                    EventDraft(id=be.id, title="Регистрация", kind=EventKind.personal, due_at=due),
                    *extra_events,
                ],
            )
        ],
    )


async def test_update_requires_superadmin(session):
    h, st, be = await _hack_with_registration(session)
    u = await make_user(session)
    with pytest.raises(Forbidden):
        await pool.update(session, actor(u), h.id, _draft(st, be, "2026-11-12"), NOW)
    with pytest.raises(Forbidden):
        await pool.update_event_dates(session, actor(u), be.id, None, NEW_DUE, NOW)


async def test_update_propagates_to_non_overridden_and_notifies_roster(session):
    sa = await _sa(session)
    h, st, be = await _hack_with_registration(session)

    cap_a, m_a = await make_user(session), await make_user(session)
    no_bot = await make_user(session, tg_id=None)  # не нажал /start
    team_a = await make_team(session, cap_a, [m_a, no_bot])
    p_a = await make_participation(
        session, team_a, h, PartStatus.participating, roster=[cap_a, m_a, no_bot]
    )
    [te_a] = await copy_base_events(session, p_a, h)

    cap_b = await make_user(session)
    p_b = await make_participation(
        session, await make_team(session, cap_b), h, PartStatus.considering, roster=[cap_b]
    )
    [te_b] = await copy_base_events(session, p_b, h)

    cap_c = await make_user(session)
    p_c = await make_participation(
        session, await make_team(session, cap_c), h, PartStatus.participating, roster=[cap_c]
    )
    [te_c] = await copy_base_events(session, p_c, h)
    te_c.cancelled_at = msk(2026, 11, 2)
    await session.flush()

    await pool.update(session, sa, h.id, _draft(st, be, "2026-11-12"), NOW)

    for x in (be, te_a, te_b, te_c):
        await session.refresh(x)
    assert be.due_at == NEW_DUE
    assert te_a.due_at == NEW_DUE and te_a.overridden is False
    assert te_b.due_at == NEW_DUE  # рассматриваем — дата меняется молча
    assert te_c.due_at == OLD_DUE  # отменённый не трогаем

    rows = await outbox_rows(session, "moved:")
    assert sorted(r.dedup_key for r in rows) == sorted(
        f"moved:{te_a.id}:{u.id}:{NEW_DUE_ISO}" for u in (cap_a, m_a)
    )
    assert {r.chat_id for r in rows} == {cap_a.tg_id, m_a.tg_id}
    expected = deadline_moved(team_a.name, "Цифровой прорыв", "Регистрация", OLD_DUE, NEW_DUE)
    assert all(row_msg(r) == expected for r in rows)
    assert await outbox_rows(session, "ovr:") == []


async def test_update_asks_captain_when_overridden(session):
    sa = await _sa(session)
    h, st, be = await _hack_with_registration(session)
    cap, m = await make_user(session), await make_user(session)
    team = await make_team(session, cap, [m])
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap, m])
    [te] = await copy_base_events(session, p, h)
    own_due = msk(2026, 11, 15, 18, 0)
    te.due_at, te.overridden = own_due, True
    await session.flush()

    await pool.update(session, sa, h.id, _draft(st, be, "2026-11-12"), NOW)

    await session.refresh(te)
    assert te.due_at == own_due and te.overridden is True
    assert await outbox_rows(session, f"moved:{te.id}:") == []
    row = await outbox_row(session, f"ovr:{te.id}:{NEW_DUE_ISO}")
    assert row is not None and row.chat_id == cap.tg_id
    msg = row_msg(row)
    assert msg == override_question(te.id, "Цифровой прорыв", "Регистрация", own_due, NEW_DUE)
    assert [b.callback_data for b in msg.buttons[0]] == [f"ovr:keep:{te.id}", f"ovr:take:{te.id}"]


async def test_update_event_dates_propagates_like_update(session):
    sa = await _sa(session)
    h, _, be = await _hack_with_registration(session)
    cap = await make_user(session)
    team = await make_team(session, cap)
    p = await make_participation(session, team, h, PartStatus.participating, roster=[cap])
    [te] = await copy_base_events(session, p, h)
    opens = msk(2026, 11, 4, 10, 0)

    await pool.update_event_dates(session, sa, be.id, opens, NEW_DUE, NOW)

    await session.refresh(be)
    await session.refresh(te)
    assert (be.opens_at, be.due_at) == (opens, NEW_DUE)
    assert (te.opens_at, te.due_at) == (opens, NEW_DUE)
    assert await outbox_row(session, f"moved:{te.id}:{cap.id}:{NEW_DUE_ISO}") is not None


async def test_new_base_event_copied_to_participations(session):
    sa = await _sa(session)
    h, st, be = await _hack_with_registration(session)
    cap_a, m_a = await make_user(session), await make_user(session)
    p_a = await make_participation(
        session,
        await make_team(session, cap_a, [m_a]),
        h,
        PartStatus.participating,
        roster=[cap_a, m_a],
    )
    await copy_base_events(session, p_a, h)
    cap_b = await make_user(session)
    p_b = await make_participation(
        session, await make_team(session, cap_b), h, PartStatus.considering, roster=[cap_b]
    )
    await copy_base_events(session, p_b, h)

    new_ev = EventDraft(title="Загрузить решение", kind=EventKind.personal, due_at="2026-11-18")
    await pool.update(session, sa, h.id, _draft(st, be, "2026-11-10", [new_ev]), NOW)

    new_be = await session.scalar(
        select(BaseEvent).where(
            BaseEvent.hackathon_id == h.id, BaseEvent.title == "Загрузить решение"
        )
    )
    assert new_be is not None and new_be.stage_id == st.id
    assert new_be.due_at == msk(2026, 11, 18, 23, 59)

    for p in (p_a, p_b):
        te = await session.scalar(
            select(TeamEvent).where(
                TeamEvent.participation_id == p.id, TeamEvent.base_event_id == new_be.id
            )
        )
        assert te is not None
        assert (te.title, te.kind, te.stage_id) == ("Загрузить решение", EventKind.personal, st.id)
        assert te.due_at == msk(2026, 11, 18, 23, 59) and te.overridden is False
        states = set(
            await session.scalars(
                select(ActionState.user_id).where(ActionState.team_event_id == te.id)
            )
        )
        # галочки — только у участвующих
        assert states == ({cap_a.id, m_a.id} if p is p_a else set())
    created = set(
        await session.scalars(
            select(ActionState.created_at)
            .join(TeamEvent, TeamEvent.id == ActionState.team_event_id)
            .where(TeamEvent.base_event_id == new_be.id)
        )
    )
    assert created == {NOW}  # время доменного вызова, не часы БД

    # дата старого ивента не менялась — сообщений о сдвиге нет
    assert await outbox_rows(session, "moved:") == []


async def test_resubmit_rejected_url_returns_to_review(session):
    sa = await _sa(session)
    first = await make_user(session)
    second = await make_user(session, display_name="Катя")
    h = await pool.submit(
        session, actor(first), _submit_draft(), "https://x.ru/h/1", NOW, superadmin_tg_id=SA_TG
    )
    await pool.review(session, sa, h.id, False, NOW)

    draft = _submit_draft()
    draft.title = "Новое название"
    again = await pool.submit(
        session, actor(second), draft, "https://www.x.ru/h/1/", NOW, superadmin_tg_id=SA_TG
    )
    assert again.id == h.id
    assert (again.status, again.submitted_by, again.title) == (
        HackStatus.review,
        second.id,
        "Новое название",
    )
    assert len(await base_events_of(session, again)) == 3  # дети перезаписаны, не задвоены
    assert len(await stages_of(session, again)) == 2
    # досье сброшено под новую подачу; публикует и рассылает генератор досье
    brief = await session.get(ReviewBrief, h.id, populate_existing=True)
    assert (brief.status, brief.attempts, brief.notified_at) == (BriefStatus.pending, 0, None)
    assert await outbox_rows(session, f"hack:{h.id}:") == []


async def test_update_removes_events_keeps_overridden_as_team_own(session):
    sa = await _sa(session)
    h = await make_pool_hack(
        session,
        stages=[
            {
                "title": "А",
                "events": [{"title": "e1", "kind": EventKind.personal, "due_at": OLD_DUE}],
            },
            {"title": "Б", "events": [{"title": "e2", "kind": EventKind.personal}]},
        ],
    )
    st_a, st_b = await stages_of(session, h)
    e1, e2 = await base_events_of(session, h)
    cap = await make_user(session)
    p = await make_participation(
        session, await make_team(session, cap), h, PartStatus.participating, roster=[cap]
    )
    te1, te2 = await copy_base_events(session, p, h)
    te2.overridden = True
    await session.flush()

    draft = HackathonDraft(
        title="x",
        starts_on="2026-11-01",
        ends_on="2026-11-20",
        stages=[StageDraft(id=st_a.id, title="А")],  # этап Б и оба ивента удалены
    )
    await pool.update(session, sa, h.id, draft, NOW)

    assert await session.get(TeamEvent, te1.id) is None  # не переопределён — удалён
    await session.refresh(te2)
    assert te2.base_event_id is None and te2.stage_id == st_a.id  # остался своим
    assert (
        await session.get(BaseEvent, e1.id) is None and await session.get(BaseEvent, e2.id) is None
    )


def _plain_hack(stages):
    return HackathonDraft(title="x", starts_on="2026-11-01", ends_on="2026-11-20", stages=stages)


async def test_update_moves_event_out_of_deleted_stage(session):
    sa = await _sa(session)
    h = await make_pool_hack(
        session,
        stages=[
            {"title": "А", "events": []},
            {
                "title": "Б",
                "events": [{"title": "e", "kind": EventKind.personal, "due_at": OLD_DUE}],
            },
        ],
    )
    st_a, st_b = await stages_of(session, h)
    [be] = await base_events_of(session, h)
    cap = await make_user(session)
    p = await make_participation(
        session, await make_team(session, cap), h, PartStatus.participating, roster=[cap]
    )
    [te] = await copy_base_events(session, p, h)

    draft = _plain_hack(
        [
            StageDraft(
                id=st_a.id,
                title="А",
                events=[
                    EventDraft(id=be.id, title="e2", kind=EventKind.personal, due_at="2026-11-10")
                ],
            )
        ]
    )  # этап Б удалён, ивент переехал в А
    await pool.update(session, sa, h.id, draft, NOW)

    await session.refresh(be)
    await session.refresh(te)
    assert (be.stage_id, be.title) == (st_a.id, "e2")
    assert (te.base_event_id, te.stage_id, te.title) == (be.id, st_a.id, "e2")
    assert await session.get(Stage, st_b.id) is None


async def test_update_removing_all_stages_keeps_one_main_stage(session):
    sa = await _sa(session)
    h = await make_pool_hack(
        session, stages=[{"title": "А", "events": [{"title": "e", "kind": EventKind.personal}]}]
    )
    cap = await make_user(session)
    p = await make_participation(
        session, await make_team(session, cap), h, PartStatus.participating, roster=[cap]
    )
    [te] = await copy_base_events(session, p, h)
    te.overridden = True
    await session.flush()
    te_id = te.id

    await pool.update(session, sa, h.id, _plain_hack([]), NOW)

    # I5c: без этапов хак получает «Основной этап» — свои ивенты команд переезжают туда
    [main] = await stages_of(session, h)
    assert main.title == "Основной этап" and main.is_post_results is False
    assert await base_events_of(session, h) == []
    main_id = main.id
    session.expire_all()
    te = await session.get(TeamEvent, te_id)
    assert te is not None and te.stage_id == main_id and te.base_event_id is None


async def test_submit_concurrent_duplicate_maps_integrity_error_to_conflict(session):
    author = await make_user(session)
    await make_pool_hack(session, stages=[], source_url="https://x.ru/race")
    # искусственно «не видим» существующий хак: подменяем поиск, чтобы сработал UNIQUE
    real = session.scalar

    calls = {"n": 0}

    async def blind(stmt, *a, **kw):
        calls["n"] += 1
        return None if calls["n"] == 1 else await real(stmt, *a, **kw)

    session.scalar = blind
    try:
        with pytest.raises(Conflict):
            await pool.submit(
                session,
                actor(author),
                _submit_draft(),
                "https://x.ru/race",
                NOW,
                superadmin_tg_id=SA_TG,
            )
    finally:
        session.scalar = real
    assert await pool.list_pool(session, actor(author))  # сессия жива


# --- I5c: черновик без этапов ---


async def test_submit_without_stages_creates_main_stage(session):
    author = await make_user(session)
    h = await pool.submit(
        session,
        actor(author),
        _plain_hack([]),
        "https://x.ru/no-stages",
        NOW,
        superadmin_tg_id=SA_TG,
    )
    [st] = await stages_of(session, h)
    assert (st.title, st.is_post_results, st.sort) == ("Основной этап", False, 0)


# --- дедлайн регистрации хака (поле черновика) ---


async def test_submit_stores_registration_closes_at(session):
    u = await make_user(session)
    d = HackathonDraft(
        title="Х", starts_on="2026-12-05", ends_on="2026-12-06", registration_closes_at="2026-12-01"
    )
    h = await pool.submit(
        session, actor(u), d, "https://e.org/r", msk(2026, 11, 1), superadmin_tg_id=SA_TG
    )
    assert h.registration_closes_at == msk(2026, 12, 1, 23, 59)


async def test_update_keeps_registration_closes_at_when_draft_has_it(session):
    sa = await _sa(session)
    h = await make_pool_hack(session, stages=[{"title": "А", "events": []}])
    [st] = await stages_of(session, h)
    draft = HackathonDraft(
        title="x",
        starts_on="2026-12-05",
        ends_on="2026-12-06",
        registration_closes_at="2026-12-01T18:00",
        stages=[StageDraft(id=st.id, title=st.title)],
    )
    await pool.update(session, sa, h.id, draft, NOW)
    await session.refresh(h)
    assert h.registration_closes_at == msk(2026, 12, 1, 18, 0)

    await pool.update(session, sa, h.id, draft, NOW)  # повторная правка не сбрасывает поле
    await session.refresh(h)
    assert h.registration_closes_at == msk(2026, 12, 1, 18, 0)

    cleared = draft.model_copy(update={"registration_closes_at": None})
    await pool.update(session, sa, h.id, cleared, NOW)
    await session.refresh(h)
    assert h.registration_closes_at is None


def test_draft_garbage_registration_date_nulled():
    d = HackathonDraft(
        title="Х", starts_on="", ends_on="", registration_closes_at="до конца месяца"
    )
    assert d.registration_closes_at is None


def test_draft_registration_date_canonicalized():
    d = HackathonDraft(
        title="Х", starts_on="", ends_on="", registration_closes_at="2026‑12‑01 18:00"
    )
    assert d.registration_closes_at == "2026-12-01T18:00"


# --- I9 + I5d: новые/изменённые базовые ивенты доходят до всех участий ---


async def test_new_post_results_event_reaches_finished_team(session):
    sa = await _sa(session)
    h = await make_pool_hack(
        session,
        stages=[
            {"title": "Отбор", "events": [{"title": "Заявка", "kind": EventKind.personal}]},
            {"title": "После итогов", "is_post_results": True, "events": []},
        ],
    )
    st_main, st_post = await stages_of(session, h)
    [be] = await base_events_of(session, h)
    cap, m = await make_user(session), await make_user(session)
    p = await make_participation(
        session, await make_team(session, cap, [m]), h, PartStatus.finished, roster=[cap, m]
    )
    await copy_base_events(session, p, h)
    draft = HackathonDraft(
        title="x",
        starts_on="2026-11-01",
        ends_on="2026-11-20",
        stages=[
            StageDraft(
                id=st_main.id,
                title="Отбор",
                events=[EventDraft(id=be.id, title="Заявка", kind=EventKind.personal)],
            ),
            StageDraft(
                id=st_post.id,
                title="После итогов",
                is_post_results=True,
                events=[
                    EventDraft(title="Скачать сертификат", kind=EventKind.personal),
                    EventDraft(title="Отчёт организатору", kind=EventKind.team),
                ],
            ),
        ],
    )
    await pool.update(session, sa, h.id, draft, NOW)

    rows = (
        await session.execute(
            select(TeamEvent.title, ActionState.user_id)
            .join(ActionState, ActionState.team_event_id == TeamEvent.id)
            .where(TeamEvent.participation_id == p.id)
        )
    ).all()
    assert set(rows) == {
        ("Скачать сертификат", cap.id),
        ("Скачать сертификат", m.id),
        ("Отчёт организатору", cap.id),  # R38: командное — капитану
    }


async def test_kind_change_propagates_to_non_overridden_and_resyncs(session):
    sa = await _sa(session)
    h, st, be = await _hack_with_registration(session)
    cap, m = await make_user(session), await make_user(session)
    p = await make_participation(
        session, await make_team(session, cap, [m]), h, PartStatus.participating, roster=[cap, m]
    )
    [te] = await copy_base_events(session, p, h)
    cap2 = await make_user(session)
    p2 = await make_participation(
        session, await make_team(session, cap2), h, PartStatus.participating, roster=[cap2]
    )
    [te2] = await copy_base_events(session, p2, h)
    te2.overridden = True
    await session.flush()
    for part in (p, p2):
        from hackit.domain import participation

        await participation.sync_states(session, part, NOW)

    draft = _draft(st, be, "2026-11-10")
    draft.stages[0].events[0].kind = EventKind.team
    await pool.update(session, sa, h.id, draft, NOW)

    await session.refresh(te)
    await session.refresh(te2)
    assert te.kind == EventKind.team and te.assignee_id == cap.id
    states = set(
        await session.scalars(select(ActionState.user_id).where(ActionState.team_event_id == te.id))
    )
    assert states == {cap.id}  # личные галочки сняты, у ответственного — одна
    assert te2.kind == EventKind.personal  # переопределённый ивент команды не трогаем


async def test_draft_event_opens_after_due_invalid(session):
    from hackit.domain.errors import Invalid

    author = await make_user(session)
    draft = _plain_hack(
        [
            StageDraft(
                title="Отбор",
                events=[
                    EventDraft(
                        title="Заявка",
                        kind=EventKind.personal,
                        opens_at="2026-11-12T10:00",
                        due_at="2026-11-11",
                    )
                ],
            )
        ]
    )
    with pytest.raises(Invalid):
        await pool.submit(
            session, actor(author), draft, "https://x.ru/bad-window", NOW, superadmin_tg_id=SA_TG
        )


# --- архив: прошедшая регистрация ---


async def _closed_review_hack(s, **kw):
    """Хак на ревью с прошедшим (к NOW) собственным дедлайном и строкой досье."""
    kw.setdefault("registration_closes_at", msk(2026, 11, 1, 10))
    h = await make_pool_hack(s, stages=[{"title": "Э"}], status=HackStatus.review, **kw)
    await pool.reset_brief(s, h.id, NOW)
    return h


def _future_draft(
    st: Stage, reg: str = "2026-12-01", url: str = "https://hack.example.org/register"
) -> HackathonDraft:
    return HackathonDraft(
        title="Хак",
        starts_on="",
        ends_on="",
        registration_closes_at=reg,
        registration_url=url,
        stages=[StageDraft(id=st.id, title="Э")],
    )


async def test_archive_expired_moves_only_closed(session):
    old = await make_pool_hack(
        session, registration_closes_at=msk(2026, 11, 1, 10), stages=[{"title": "Э"}]
    )
    fresh = await make_pool_hack(
        session, registration_closes_at=msk(2026, 11, 9), stages=[{"title": "Э"}]
    )
    assert await pool.archive_expired(session, msk(2026, 11, 2)) == 1
    assert (old.status, fresh.status) == (HackStatus.archived, HackStatus.pool)
    assert await pool.archive_expired(session, msk(2026, 11, 2)) == 0
    assert await outbox_rows(session) == []


async def test_archive_day_deadline_boundary(session):
    h = await make_pool_hack(session, starts_on=date(2026, 11, 5), stages=[{"title": "Э"}])
    assert await pool.archive_expired(session, msk(2026, 11, 5, 23, 58)) == 0
    assert h.status == HackStatus.pool
    assert await pool.archive_expired(session, msk(2026, 11, 6, 0, 1)) == 1
    assert h.status == HackStatus.archived


async def test_archive_skips_hack_without_deadline(session):
    h = await make_pool_hack(session, stages=[{"title": "Э", "events": [{"title": "Регистрация"}]}])
    assert await pool.archive_expired(session, msk(2030, 1, 1)) == 0
    assert h.status == HackStatus.pool


async def test_archive_uses_registration_event(session):
    h = await make_pool_hack(
        session,
        starts_on=date(2026, 12, 1),
        stages=[{"title": "Э", "events": [{"title": "Регистрация", "due_at": OLD_DUE}]}],
    )
    assert await pool.archive_expired(session, OLD_DUE - timedelta(minutes=1)) == 0
    assert await pool.archive_expired(session, OLD_DUE + timedelta(minutes=1)) == 1
    assert h.status == HackStatus.archived


async def test_archive_keeps_participations(session):
    cap = await make_user(session)
    h = await make_pool_hack(
        session,
        stages=[{"title": "Э", "events": [{"title": "Регистрация", "due_at": OLD_DUE}]}],
    )
    part = await make_participation(session, await make_team(session, cap), h)
    tes = await copy_base_events(session, part, h)
    assert await pool.archive_expired(session, OLD_DUE + timedelta(days=1)) == 1
    assert h.status == HackStatus.archived
    left = list(
        await session.scalars(select(TeamEvent).where(TeamEvent.participation_id == part.id))
    )
    assert [te.id for te in left] == [te.id for te in tes]
    assert left[0].base_event_id is not None and left[0].cancelled_at is None


async def test_archive_skips_hack_rejected_in_same_session(session):
    sa = await _sa(session)
    h = await make_pool_hack(
        session, registration_closes_at=msk(2026, 11, 1), stages=[{"title": "Э"}]
    )
    await pool.review(session, sa, h.id, False, NOW)
    assert await pool.archive_expired(session, NOW) == 0
    await session.refresh(h)
    assert h.status == HackStatus.rejected


async def test_publish_closed_hack_goes_to_archive_without_announce(session):
    await make_user(session)  # получатель анонса, если бы он ушёл
    h = await _closed_review_hack(session)
    assert await pool.publish(session, h.id, NOW, superadmin_tg_id=SA_TG) is False
    assert h.status == HackStatus.archived
    assert await outbox_rows(session) == []


async def test_publish_open_hack_still_announced(session):
    h = await _closed_review_hack(session, registration_closes_at=msk(2026, 11, 20))
    assert await pool.publish(session, h.id, NOW) is True
    assert h.status == HackStatus.pool
    assert await outbox_rows(session, f"hack:{h.id}:") != []


async def test_update_future_deadline_unarchives_and_announces_once(session):
    sa = await _sa(session)
    reader = await make_user(session)
    h = await _closed_review_hack(session)
    await pool.publish(session, h.id, NOW)
    assert h.status == HackStatus.archived
    [st] = await stages_of(session, h)

    await pool.update(session, sa, h.id, _future_draft(st), NOW, superadmin_tg_id=SA_TG)
    assert h.status == HackStatus.pool
    rows = {r.chat_id: r for r in await outbox_rows(session, f"hack:{h.id}:")}
    assert set(rows) >= {reader.tg_id, SA_TG}
    unpublish = Button("🚫 Снять с каталога", callback_data=f"rev:no:{h.id}")
    assert row_msg(rows[SA_TG]).buttons == [[unpublish]]
    brief = await session.get(ReviewBrief, h.id)
    assert brief.notified_at == NOW

    before = len(rows)
    await pool.update(session, sa, h.id, _future_draft(st, "2026-12-02"), NOW)
    assert len(await outbox_rows(session, f"hack:{h.id}:")) == before


async def test_update_keeps_archive_without_real_registration(session):
    """Будущий дедлайн, но ссылка — нераскрытый редирект агрегатора: из архива не выходит."""
    sa = await _sa(session)
    await make_user(session)
    h = await _closed_review_hack(session)
    await pool.publish(session, h.id, NOW)
    [st] = await stages_of(session, h)
    await pool.update(session, sa, h.id, _future_draft(st, url="https://hackrus.ru/1"), NOW)
    assert h.status == HackStatus.archived
    assert await outbox_rows(session, "hack:") == []


async def test_update_keeps_archive_if_deadline_still_past(session):
    sa = await _sa(session)
    h = await _closed_review_hack(session)
    await pool.publish(session, h.id, NOW)
    [st] = await stages_of(session, h)
    await pool.update(session, sa, h.id, _future_draft(st, "2026-11-02"), NOW)
    assert h.status == HackStatus.archived
    assert await outbox_rows(session, "hack:") == []


async def test_update_unarchive_quiet_if_already_announced(session):
    sa = await _sa(session)
    h = await _closed_review_hack(session, registration_closes_at=msk(2026, 11, 10))
    assert await pool.publish(session, h.id, NOW) is True
    later = msk(2026, 11, 11)
    assert await pool.archive_expired(session, later) == 1
    before = len(await outbox_rows(session, f"hack:{h.id}:"))
    [st] = await stages_of(session, h)
    await pool.update(session, sa, h.id, _future_draft(st), later)
    assert h.status == HackStatus.pool
    assert len(await outbox_rows(session, f"hack:{h.id}:")) == before


async def test_update_unarchive_announces_if_announce_was_skipped(session):
    """Анонс ждал конца тихих часов, хак ушёл в архив — staleness погасил анонс (`skipped`):
    его никто не получил, и при возврате из архива анонс уходит заново."""
    sa = await _sa(session)
    h = await _closed_review_hack(session, registration_closes_at=msk(2026, 11, 10))
    assert await pool.publish(session, h.id, NOW) is True
    old = await outbox_rows(session, f"hack:{h.id}:")
    for row in old:
        await outbox.mark_skipped(session, row.id, "hack_gone")
    later = msk(2026, 11, 11)
    assert await pool.archive_expired(session, later) == 1
    [st] = await stages_of(session, h)
    await pool.update(session, sa, h.id, _future_draft(st), later)
    assert h.status == HackStatus.pool
    assert len(await outbox_rows(session, f"hack:{h.id}:")) > len(old)


async def test_update_unarchive_quiet_for_legacy_pool_hack_without_brief(session):
    sa = await _sa(session)
    h = await make_pool_hack(session, stages=[{"title": "Э"}], status=HackStatus.archived)
    await outbox.enqueue(
        session,
        dedup_key=f"hack:{h.id}:777",
        chat_id=777,
        method="message",
        payload={"text": "старый анонс"},
        send_after=NOW,
    )
    [st] = await stages_of(session, h)
    await pool.update(session, sa, h.id, _future_draft(st), NOW)
    assert h.status == HackStatus.pool
    assert [r.dedup_key for r in await outbox_rows(session, "hack:")] == [f"hack:{h.id}:777"]
    assert await session.get(ReviewBrief, h.id) is None


async def test_update_unarchive_quiet_after_manual_approve(session):
    sa = await _sa(session)
    h = await _closed_review_hack(session, registration_closes_at=msk(2026, 11, 10))
    await pool.review(session, sa, h.id, True, NOW)  # ручное одобрение: notified_at не ставит
    assert h.status == HackStatus.pool
    assert (await session.get(ReviewBrief, h.id)).notified_at is None
    later = msk(2026, 11, 11)
    assert await pool.archive_expired(session, later) == 1
    before = len(await outbox_rows(session, f"hack:{h.id}:"))
    [st] = await stages_of(session, h)
    await pool.update(session, sa, h.id, _future_draft(st), later)
    assert h.status == HackStatus.pool
    assert len(await outbox_rows(session, f"hack:{h.id}:")) == before


async def test_update_unarchive_announce_has_brief(session):
    sa = await _sa(session)
    h = await _closed_review_hack(session, title="Хак с досье")
    b = await session.get(ReviewBrief, h.id)
    b.status = BriefStatus.ready
    b.data = BriefAI(
        summary="Сводка досье.", audience="Всем", verdict="take", verdict_reason="Наш стек"
    ).model_dump(mode="json")
    # явная метка (не now() транзакции): смена статуса в publish не должна её сдвинуть
    built = msk(2026, 10, 1)
    h.updated_at = b.source_updated_at = built
    await session.flush()
    assert await pool.publish(session, h.id, NOW) is False  # как генератор досье
    assert (h.status, h.updated_at) == (HackStatus.archived, built)
    assert await outbox_rows(session, "hack:") == []

    [st] = await stages_of(session, h)
    await pool.update(session, sa, h.id, _future_draft(st), NOW, superadmin_tg_id=SA_TG)
    (row,) = await outbox_rows(session, f"hack:{h.id}:{sa.user_id}")
    text = row_msg(row).text
    assert "Сводка досье." in text and "Брать" in text
    # факты досье — после правки: регистрация открыта до нового дедлайна, не «закрыта»
    assert "⏳ Регистрация до 1 дек" in text
    assert "закрыта" not in text


async def test_update_unarchive_after_manual_approve_of_closed_hack_has_brief(session):
    sa = await _sa(session)
    h = await _closed_review_hack(session, title="Хак с досье")
    b = await session.get(ReviewBrief, h.id)
    b.status = BriefStatus.ready
    b.data = BriefAI(
        summary="Сводка досье.", audience="Всем", verdict="take", verdict_reason="Наш стек"
    ).model_dump(mode="json")
    built = msk(2026, 10, 1)
    h.updated_at = b.source_updated_at = built
    await session.flush()
    await pool.review(session, sa, h.id, True, NOW)  # суперадмин одобрил, регистрация закрыта
    assert (h.status, h.updated_at) == (HackStatus.archived, built)
    assert await outbox_rows(session, "hack:") == []

    [st] = await stages_of(session, h)
    await pool.update(session, sa, h.id, _future_draft(st), NOW, superadmin_tg_id=SA_TG)
    (row,) = await outbox_rows(session, f"hack:{h.id}:{sa.user_id}")
    assert "Сводка досье." in row_msg(row).text


async def test_unpublish_archived_hack(session):
    sa = await _sa(session)
    author = await make_user(session)
    h = await make_pool_hack(
        session, stages=[], status=HackStatus.archived, submitter=author, title="Хак"
    )
    with pytest.raises(Conflict, match="уже рассмотрен"):
        await pool.review(session, sa, h.id, True, NOW)
    await pool.review(session, sa, h.id, False, NOW)
    assert h.status == HackStatus.rejected
    no = await outbox_row(session, f"review-result:{h.id}")
    assert no.chat_id == author.tg_id and row_msg(no) == review_result("Хак", False)


async def test_unpublish_archived_taken_hack_conflict(session):
    sa = await _sa(session)
    cap = await make_user(session)
    h = await make_pool_hack(session, stages=[], status=HackStatus.archived)
    await make_participation(session, await make_team(session, cap), h)
    with pytest.raises(Conflict, match="Команды уже взяли"):
        await pool.review(session, sa, h.id, False, NOW)
    assert h.status == HackStatus.archived


async def test_resubmit_archived_url_conflict(session):
    author, cap = await make_user(session), await make_user(session)
    h = await make_pool_hack(
        session,
        status=HackStatus.archived,
        source_url="https://x.ru/arch",
        stages=[{"title": "Э", "events": [{"title": "Регистрация", "due_at": OLD_DUE}]}],
    )
    part = await make_participation(session, await make_team(session, cap), h)
    tes = await copy_base_events(session, part, h)
    with pytest.raises(Conflict, match="^Этот хакатон уже есть в архиве") as e:
        await pool.submit(
            session,
            actor(author),
            _submit_draft(),
            "https://www.x.ru/arch/",
            NOW,
            superadmin_tg_id=SA_TG,
        )
    assert f"/hackathons/{h.id}" in str(e.value)
    assert h.status == HackStatus.archived
    assert [st.title for st in await stages_of(session, h)] == ["Э"]
    left = list(
        await session.scalars(select(TeamEvent).where(TeamEvent.participation_id == part.id))
    )
    assert [te.id for te in left] == [te.id for te in tes]


async def test_archived_hack_visible_to_everyone(session):
    other = await make_user(session)
    h = await make_pool_hack(session, stages=[], status=HackStatus.archived)
    assert (await pool.get(session, actor(other), h.id)).id == h.id


async def test_list_pool_sorted_by_deadline(session):
    def mk(**kw):
        return make_pool_hack(session, stages=[], **kw)

    late = await mk(registration_closes_at=msk(2026, 11, 20))
    soon = await mk(registration_closes_at=msk(2026, 11, 10))
    tie_late = await mk(registration_closes_at=msk(2026, 11, 15), starts_on=date(2026, 12, 3))
    tie_early = await mk(registration_closes_at=msk(2026, 11, 15), starts_on=date(2026, 12, 2))
    by_start = await mk(starts_on=date(2026, 12, 1))
    no_dates = await mk()
    await mk(status=HackStatus.archived, registration_closes_at=msk(2026, 11, 1))

    pairs = await pool.list_pool(session, actor(await make_user(session)))
    assert [h.id for h, _ in pairs] == [
        x.id for x in (soon, tie_early, tie_late, late, by_start, no_dates)
    ]
    dl = {h.id: d for h, d in pairs}
    assert (dl[soon.id].at, dl[soon.id].source) == (msk(2026, 11, 10), "hack")
    assert (dl[by_start.id].at, dl[by_start.id].source) == (msk(2026, 12, 1, 23, 59), "start")
    assert dl[no_dates.id] is None


async def test_list_archived_open_to_everyone(session):
    older = await make_pool_hack(
        session, stages=[], status=HackStatus.archived, registration_closes_at=msk(2026, 11, 1)
    )
    newer = await make_pool_hack(
        session, stages=[], status=HackStatus.archived, registration_closes_at=msk(2026, 11, 5)
    )
    await make_pool_hack(session, stages=[], registration_closes_at=msk(2026, 11, 9))
    pairs = await pool.list_pool(session, actor(await make_user(session)), HackStatus.archived)
    assert [h.id for h, _ in pairs] == [newer.id, older.id]


async def test_list_archived_limited(session):
    author = await make_user(session)
    hacks = [
        await make_pool_hack(
            session,
            stages=[],
            submitter=author,
            status=HackStatus.archived,
            registration_closes_at=msk(2026, 1, 1) + timedelta(hours=i),
        )
        for i in range(pool.ARCHIVE_LIST_LIMIT + 1)
    ]
    pairs = await pool.list_pool(session, actor(author), HackStatus.archived)
    assert len(pairs) == pool.ARCHIVE_LIST_LIMIT == 100
    assert [h.id for h, _ in pairs] == [h.id for h in reversed(hacks[1:])]


async def test_registration_event_gets_registration_url(session):
    """Событие «регистрац…» без своей ссылки получает `registration_url` хака."""
    u = await make_user(session)
    d = HackathonDraft(
        title="Х",
        starts_on="2026-12-05",
        ends_on="2026-12-06",
        registration_url="https://r.org",
        stages=[
            StageDraft(
                title="Отбор",
                events=[
                    EventDraft(title="Регистрация команды", kind=EventKind.team),
                    EventDraft(
                        title="Регистрация участника",
                        kind=EventKind.personal,
                        action_url="https://r.org/own",
                    ),
                    EventDraft(title="Финал", kind=EventKind.milestone),
                ],
            )
        ],
    )
    h = await pool.submit(
        session, actor(u), d, "https://e.org/reg-url", NOW, superadmin_tg_id=SA_TG
    )
    urls = {e.title: e.action_url for e in await base_events_of(session, h)}
    assert urls == {
        "Регистрация команды": "https://r.org",
        "Регистрация участника": "https://r.org/own",
        "Финал": None,
    }


async def test_registration_event_without_registration_url_stays_empty(session):
    u = await make_user(session)
    d = HackathonDraft(
        title="Х",
        starts_on="2026-12-05",
        ends_on="2026-12-06",
        stages=[
            StageDraft(title="Отбор", events=[EventDraft(title="Регистрация", kind=EventKind.team)])
        ],
    )
    h = await pool.submit(session, actor(u), d, "https://e.org/no-reg", NOW, superadmin_tg_id=SA_TG)
    [ev] = await base_events_of(session, h)
    assert ev.action_url is None


# --- регистрация обязательна для каталога; ручной архив и правка регистрации ---


@pytest.mark.parametrize("url", ["", "https://hackrus.ru/137401", "https://t.me/hackathons"])
async def test_publish_without_real_registration_stays_in_review(session, url):
    await make_user(session)  # получатель анонса, если бы он ушёл
    h = await make_pool_hack(session, stages=[], status=HackStatus.review, registration_url=url)
    assert await pool.publish(session, h.id, NOW, superadmin_tg_id=SA_TG) is False
    assert h.status == HackStatus.review
    assert await outbox_rows(session) == []


async def test_publish_closed_without_registration_still_archived(session):
    h = await _closed_review_hack(session, registration_url="https://hackrus.ru/1")
    assert await pool.publish(session, h.id, NOW) is False
    assert h.status == HackStatus.archived


async def test_approve_without_real_registration_conflicts(session):
    sa = await _sa(session)
    h = await make_pool_hack(
        session, stages=[], status=HackStatus.review, registration_url="https://clck.ru/3WPjPu"
    )
    with pytest.raises(Conflict, match="ссылки на регистрацию"):
        await pool.review(session, sa, h.id, True, NOW)
    assert h.status == HackStatus.review and h.reviewed_by is None
    assert await outbox_rows(session) == []
    await pool.review(session, sa, h.id, False, NOW)  # отклонить — можно
    assert h.status == HackStatus.rejected


async def test_archive_by_superadmin(session):
    sa = await _sa(session)
    team = await make_team(session, await make_user(session))
    h = await make_pool_hack(session, stages=[{"title": "Э"}])
    part = await make_participation(session, team, h, status=PartStatus.participating)
    review = await make_pool_hack(session, stages=[], status=HackStatus.review)
    rejected = await make_pool_hack(session, stages=[], status=HackStatus.rejected)
    with pytest.raises(Forbidden):
        await pool.archive(session, actor(await make_user(session)), h.id)
    assert await pool.archive(session, sa, h.id) is True
    assert await pool.archive(session, sa, review.id) is True
    assert await pool.archive(session, sa, h.id) is False  # уже в архиве
    assert await pool.archive(session, sa, rejected.id) is False
    assert (h.status, review.status, rejected.status) == (
        HackStatus.archived,
        HackStatus.archived,
        HackStatus.rejected,
    )
    await session.refresh(part)
    assert part.status == PartStatus.participating  # участие команды остаётся
    assert await outbox_rows(session) == []


async def test_correct_registration_updates_fields_and_registration_buttons(session):
    sa = await _sa(session)
    old = "https://hackrus.ru/137401"
    h = await make_pool_hack(
        session,
        registration_url=old,
        starts_on=date(2026, 11, 1),
        stages=[
            {
                "title": "Отбор",
                "events": [
                    {"title": "Регистрация", "action_url": old},
                    {"title": "Регистрация в ЛК", "action_url": "https://t.me/x"},
                    {"title": "Загрузить решение", "action_url": "https://hackrus.ru/9"},
                    {"title": "Регистрация участников", "action_url": "https://ok.example.org/"},
                ],
            }
        ],
    )
    team = await make_team(session, await make_user(session))
    part = await make_participation(session, team, h)
    tes = await copy_base_events(session, part, h)
    tes[0].overridden = True  # своя ссылка команды — не трогаем
    await session.flush()
    new = "https://challenge.mgimo.ai/"
    await pool.correct_registration(
        session,
        sa,
        h.id,
        NOW,
        registration_url=new,
        registration_closes_at="2026-11-22",
        starts_on="2026-11-04",
        ends_on="2026-11-22",
    )
    assert (h.registration_url, h.starts_on, h.ends_on) == (
        new,
        date(2026, 11, 4),
        date(2026, 11, 22),
    )
    assert h.registration_closes_at == msk(2026, 11, 22, 23, 59)
    urls = [e.action_url for e in await base_events_of(session, h)]
    assert urls == [new, new, "https://hackrus.ru/9", "https://ok.example.org/"]
    for te in tes:
        await session.refresh(te)
    assert [te.action_url for te in tes] == [
        old,
        new,
        "https://hackrus.ru/9",
        "https://ok.example.org/",
    ]
    assert h.status == HackStatus.pool


async def test_correct_registration_rejects_aggregator_and_bad_dates(session):
    sa = await _sa(session)
    h = await make_pool_hack(session, stages=[])
    kw = dict(registration_closes_at=None, starts_on="2026-11-04", ends_on="2026-11-22")
    with pytest.raises(Invalid, match="ссылки на регистрацию"):
        await pool.correct_registration(
            session, sa, h.id, NOW, registration_url="https://hackrus.ru/1", **kw
        )
    with pytest.raises(Invalid, match="раньше начала"):
        await pool.correct_registration(
            session,
            sa,
            h.id,
            NOW,
            registration_url="https://ok.example.org/",
            registration_closes_at=None,
            starts_on="2026-11-22",
            ends_on="2026-11-04",
        )


async def test_correct_registration_returns_archived_hack_quietly(session):
    """MGIMO: ушёл в архив по дате агрегатора (4 ноя), у организатора — 22 ноя."""
    sa = await _sa(session)
    h = await _closed_review_hack(session, registration_url="https://hackrus.ru/137401")
    await pool.publish(session, h.id, NOW)
    assert h.status == HackStatus.archived
    await outbox.enqueue(  # анонс уже уходил
        session, dedup_key=f"hack:{h.id}:1", chat_id=1, method="message", payload={}, send_after=NOW
    )
    await pool.correct_registration(
        session,
        sa,
        h.id,
        NOW,
        registration_url="https://challenge.mgimo.ai/",
        registration_closes_at="2026-11-22",
        starts_on="2026-11-04",
        ends_on="2026-11-22",
    )
    assert h.status == HackStatus.pool
    assert len(await outbox_rows(session, "hack:")) == 1  # без повторного анонса
