import itertools
from datetime import datetime

from sqlalchemy import select

from hackit.clock import MSK
from hackit.db.models import (
    ActionState,
    BaseEvent,
    Case,
    Hackathon,
    Participation,
    RosterEntry,
    Stage,
    Team,
    TeamEvent,
    TeamInvitation,
    TeamMember,
    User,
)
from hackit.domain.types import Actor, EventKind, HackStatus, PartStatus

_seq = itertools.count(1)

# членство из фабрики — задолго до любых дедлайнов тестов (иначе server_default now()
# сделал бы «старичков» поздними новичками, когда настенное время перевалит за дедлайн)
JOINED_AT = datetime(2026, 1, 1, tzinfo=MSK)


async def make_user(s, **kw) -> User:
    n = next(_seq)
    kw.setdefault("display_name", f"User {n}")
    kw.setdefault("tg_id", 1_000_000 + n)
    kw.setdefault("username", f"user{n}")
    u = User(**kw)
    s.add(u)
    await s.flush()
    return u


async def make_team(s, captain, members=()) -> Team:
    n = next(_seq)
    t = Team(name=f"Team {n}", captain_id=captain.id)
    s.add(t)
    await s.flush()
    for u in {captain.id, *(m.id for m in members)}:
        s.add(TeamMember(team_id=t.id, user_id=u, joined_at=JOINED_AT))
    await s.flush()
    return t


async def make_pool_hack(
    s, *, stages: list[dict], status=HackStatus.pool, submitter=None, cases=(), **hack_kw
) -> Hackathon:
    """stages: [{"title": ..., "is_post_results": ..., "events": [{"title": ..., "due_at": ...,
    "opens_at": ..., "kind": ..., "action_url": ...}]}]; этапам sort = индекс, ивентам — индекс
    в этапе. cases: [{"title": ...}]. hack_kw — поля Hackathon (title, ends_on, source_url...)."""
    n = next(_seq)
    if submitter is None:
        submitter = await make_user(s)
    hack_kw.setdefault("source_url", f"https://example.com/hack-{n}")
    # публикация требует настоящей ссылки регистрации (`registration.has_registration`)
    hack_kw.setdefault("registration_url", f"https://example.com/hack-{n}/register")
    hack_kw.setdefault("title", f"Hack {n}")
    h = Hackathon(status=status, submitted_by=submitter.id, **hack_kw)
    s.add(h)
    await s.flush()
    for i, sd in enumerate(stages):
        sd = dict(sd)
        events = sd.pop("events", [])
        st = Stage(hackathon_id=h.id, sort=i, **sd)
        s.add(st)
        await s.flush()
        for j, ev in enumerate(events):
            ev = {"kind": EventKind.team, **ev}
            s.add(BaseEvent(hackathon_id=h.id, stage_id=st.id, sort=j, **ev))
    for k, c in enumerate(cases):
        s.add(Case(hackathon_id=h.id, sort=k, **c))
    await s.flush()
    return h


async def make_participation(
    s, team, hack, status=PartStatus.considering, roster=None, **part_kw
) -> Participation:
    """part_kw — поля Participation (participating_since, outcome_place, outcome_stage_id,
    finished_at)."""
    p = Participation(team_id=team.id, hackathon_id=hack.id, status=status, **part_kw)
    s.add(p)
    await s.flush()
    for u in roster or ():
        s.add(RosterEntry(participation_id=p.id, user_id=u.id))
    await s.flush()
    return p


def actor(user, superadmin: bool = False) -> Actor:
    return Actor(user_id=user.id, is_superadmin=superadmin)


async def stages_of(s, hack) -> list[Stage]:
    return list(
        await s.scalars(select(Stage).where(Stage.hackathon_id == hack.id).order_by(Stage.sort))
    )


async def base_events_of(s, hack) -> list[BaseEvent]:
    """Базовые ивенты хака по (этап.sort, sort)."""
    stmt = (
        select(BaseEvent)
        .join(Stage, Stage.id == BaseEvent.stage_id)
        .where(BaseEvent.hackathon_id == hack.id)
        .order_by(Stage.sort, BaseEvent.sort)
    )
    return list(await s.scalars(stmt))


async def make_team_event(
    s,
    part,
    *,
    base_event=None,
    stage=None,
    stage_id=None,
    title=None,
    kind=None,
    opens_at=None,
    due_at=None,
    action_url=None,
    assignee=None,
    overridden=False,
    cancelled_at=None,
    sort=0,
) -> TeamEvent:
    """Ивент команды. С base_event — копия базового (переданные поля перекрывают копию)."""
    if stage is not None:
        stage_id = stage.id
    if base_event is not None:
        stage_id = stage_id or base_event.stage_id
        title = title or base_event.title
        kind = kind or base_event.kind
        opens_at = opens_at or base_event.opens_at
        due_at = due_at or base_event.due_at
        action_url = action_url or base_event.action_url
        sort = sort or base_event.sort
    te = TeamEvent(
        participation_id=part.id,
        base_event_id=base_event.id if base_event is not None else None,
        stage_id=stage_id,
        title=title or "Ивент",
        kind=kind or EventKind.personal,
        opens_at=opens_at,
        due_at=due_at,
        action_url=action_url,
        assignee_id=assignee.id if assignee is not None else None,
        overridden=overridden,
        cancelled_at=cancelled_at,
        sort=sort,
    )
    s.add(te)
    await s.flush()
    return te


async def copy_base_events(s, part, hack) -> list[TeamEvent]:
    """TeamEvent на каждый базовый ивент хака (как делает participation.take)."""
    return [await make_team_event(s, part, base_event=be) for be in await base_events_of(s, hack)]


async def make_state(s, team_event, user, *, done_at=None, done_by=None) -> ActionState:
    st = ActionState(
        team_event_id=team_event.id,
        user_id=user.id,
        done_at=done_at,
        done_by=(done_by.id if done_by is not None else None),
    )
    s.add(st)
    await s.flush()
    return st


async def join_team(s, captain, team, user, now, *, miniapp_url=None) -> TeamInvitation:
    """Приглашение капитана и принятие его новичком (teams.answer_invitation) в момент now."""
    from hackit.domain import teams

    inv = await teams.invite(s, actor(captain), team.id, user.id)
    await teams.answer_invitation(s, actor(user), inv.id, True, now=now, miniapp_url=miniapp_url)
    return inv


async def make_submission_case(s):
    """Два участника и два выбранных кейса без материалов."""
    from hackit.domain.participation import set_cases

    captain = await make_user(s, display_name="Вера")
    member = await make_user(s, display_name="Максим")
    team = await make_team(s, captain, [member])
    hack = await make_pool_hack(
        s, stages=[{"title": "Финал"}], cases=[{"title": "А"}, {"title": "Б"}]
    )
    part = await make_participation(s, team, hack, PartStatus.participating, [captain, member])
    a, b = await s.scalars(select(Case.id).where(Case.hackathon_id == hack.id).order_by(Case.sort))
    await set_cases(s, actor(captain), part.id, [a, b])
    return captain, member, part, a, b
