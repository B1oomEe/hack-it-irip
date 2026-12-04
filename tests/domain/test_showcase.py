"""Контракт hackit.domain.showcase (Task 12)."""

from datetime import date

from hackit.domain import showcase
from hackit.domain.types import HistoryItem, PartStatus, Showcase
from tests.factories import make_participation, make_pool_hack, make_team, make_user, stages_of
from tests.helpers import msk

FIN = msk(2026, 11, 25, 12, 0)
STAGES = [
    {"title": "Отбор"},
    {"title": "Финал"},
    {"title": "После итогов", "is_post_results": True},
]


def medals(gold=0, silver=0, bronze=0):
    return {"gold": gold, "silver": silver, "bronze": bronze}


async def _finished(s, team, roster, *, place=None, stage=None, **hack_kw):
    h = await make_pool_hack(s, stages=STAGES, **hack_kw)
    stage_id = None
    if stage is not None:
        stage_id = {st.title: st.id for st in await stages_of(s, h)}[stage]
    return await make_participation(
        s,
        team,
        h,
        PartStatus.finished,
        roster=roster,
        outcome_place=place,
        outcome_stage_id=stage_id,
        finished_at=FIN,
    )


async def test_medals_counted_for_each_roster_member(session):
    cap, m1, m2 = [await make_user(session) for _ in range(3)]
    team = await make_team(session, cap, [m1, m2])
    await _finished(session, team, [cap, m1], place=1)
    await _finished(session, team, [cap], place=3)

    t = await showcase.team_showcase(session, team.id)
    assert isinstance(t, Showcase)
    assert (t.hackathons, t.prizes, t.medals) == (2, 2, medals(gold=1, bronze=1))

    u_cap = await showcase.user_showcase(session, cap.id)
    u_m1 = await showcase.user_showcase(session, m1.id)
    u_m2 = await showcase.user_showcase(session, m2.id)
    assert (u_cap.hackathons, u_cap.medals) == (2, medals(gold=1, bronze=1))
    assert (u_m1.hackathons, u_m1.prizes, u_m1.medals) == (1, 1, medals(gold=1))
    assert (u_m2.hackathons, u_m2.prizes, u_m2.medals, u_m2.history) == (0, 0, medals(), [])

    # человек в двух командах — витрина по всем его командам
    other = await make_team(session, await make_user(session), [m2])
    await _finished(session, other, [m2], place=2)
    u_m2 = await showcase.user_showcase(session, m2.id)
    assert (u_m2.hackathons, u_m2.medals) == (1, medals(silver=1))
    assert u_m2.history[0].team_name == other.name

    cards = {c.team_id: c for c in await showcase.all_teams(session)}
    assert (cards[team.id].name, cards[team.id].hackathons, cards[team.id].prizes) == (
        team.name,
        2,
        2,
    )
    assert cards[team.id].medals == medals(gold=1, bronze=1)
    assert cards[other.id].medals == medals(silver=1)


async def test_final_reached_by_place_or_last_stage(session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    p_fin = await _finished(
        session, team, [cap], stage="Финал", title="Хак Финал", ends_on=date(2026, 11, 20)
    )
    p_sel = await _finished(
        session, team, [cap], stage="Отбор", title="Хак Отбор", ends_on=date(2026, 10, 20)
    )
    p_place = await _finished(
        session, team, [cap], place=5, title="Хак Место", ends_on=date(2026, 9, 20)
    )

    t = await showcase.team_showcase(session, team.id)
    assert (t.hackathons, t.finals, t.prizes, t.medals) == (
        3,
        2,
        0,
        medals(),
    )  # R12: 5 место — не приз
    # история — новые сверху; дата — ends_on хака
    assert t.history == [
        HistoryItem(
            hack_id=p_fin.hackathon_id,
            team_id=team.id,
            participation_id=p_fin.id,
            hack_title="Хак Финал",
            team_name=team.name,
            date=date(2026, 11, 20),
            place=None,
            stage_title="Финал",
            reached_final=True,
        ),
        HistoryItem(
            hack_id=p_sel.hackathon_id,
            team_id=team.id,
            participation_id=p_sel.id,
            hack_title="Хак Отбор",
            team_name=team.name,
            date=date(2026, 10, 20),
            place=None,
            stage_title="Отбор",
            reached_final=False,
        ),
        HistoryItem(
            hack_id=p_place.hackathon_id,
            team_id=team.id,
            participation_id=p_place.id,
            hack_title="Хак Место",
            team_name=team.name,
            date=date(2026, 9, 20),
            place=5,
            stage_title=None,
            reached_final=True,
        ),
    ]
    u = await showcase.user_showcase(session, cap.id)
    assert (u.hackathons, u.finals) == (3, 2)


async def test_only_finished_participations_count(session):
    cap = await make_user(session)
    team = await make_team(session, cap)
    for st in (PartStatus.considering, PartStatus.participating, PartStatus.declined):
        h = await make_pool_hack(session, stages=STAGES)
        await make_participation(session, team, h, st, roster=[cap])
    await _finished(session, team, [cap], place=1)  # ends_on нет → дата по finished_at (МСК)

    t = await showcase.team_showcase(session, team.id)
    assert (t.hackathons, t.finals, t.prizes, t.medals) == (1, 1, 1, medals(gold=1))
    assert [h.date for h in t.history] == [date(2026, 11, 25)]
    assert (await showcase.user_showcase(session, cap.id)).hackathons == 1
    [card] = [c for c in await showcase.all_teams(session) if c.team_id == team.id]
    assert (card.hackathons, card.prizes) == (1, 1)

    empty = await make_team(session, await make_user(session))
    [card] = [c for c in await showcase.all_teams(session) if c.team_id == empty.id]
    assert (card.hackathons, card.prizes, card.medals) == (0, 0, medals())


async def test_showcase_title_team_and_user(session):
    cap = await make_user(session, display_name="Катя Смирнова")
    team = await make_team(session, cap)
    team.name = "Байтовые волки"
    await session.flush()
    await _finished(session, team, [cap], place=2)

    assert (await showcase.team_showcase(session, team.id)).title == "Байтовые волки"
    assert (await showcase.user_showcase(session, cap.id)).title == "Катя Смирнова"
