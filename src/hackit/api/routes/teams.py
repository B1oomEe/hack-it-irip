from fastapi import APIRouter, Response

from hackit.api import schemas as sc
from hackit.api.deps import ActorDep, NowDep, SessionDep, SettingsDep
from hackit.api.mappers import team_ref
from hackit.domain import participation, teams
from hackit.domain.types import MyInvitation, ParticipationView, TeamDetail, TeamRef

router = APIRouter(tags=["teams"])


@router.get("/teams", operation_id="listTeams", response_model=list[sc.TeamListItem])
async def list_teams(s: SessionDep, actor: ActorDep):
    """Свои команды; суперадмину — все (R41). Со счётчиками участников и активных участий."""
    visible = await teams.visible_teams(s, actor)
    counts = await teams.counts(s, [t.id for t in visible])
    return [
        sc.TeamListItem(
            **team_ref(t).model_dump(),
            members_count=counts[t.id][0],
            active_count=counts[t.id][1],
        )
        for t in visible
    ]


@router.post("/teams", operation_id="createTeam", response_model=TeamRef)
async def create_team(body: sc.CreateTeamIn, s: SessionDep, actor: ActorDep):
    return team_ref(await teams.create_team(s, actor, body.name))


@router.get("/teams/{team_id}", operation_id="getTeam", response_model=TeamDetail)
async def get_team(team_id: int, s: SessionDep, actor: ActorDep, settings: SettingsDep):
    return await teams.get_detail(s, actor, team_id, bot_username=settings.bot_username)


@router.patch("/teams/{team_id}", operation_id="renameTeam", response_model=TeamRef)
async def rename_team(team_id: int, body: sc.RenameTeamIn, s: SessionDep, actor: ActorDep):
    """Капитан или суперадмин; имя занято другой командой → 409."""
    return team_ref(await teams.rename(s, actor, team_id, body.name))


@router.post(
    "/teams/{team_id}/invitations", operation_id="inviteToTeam", response_model=sc.InvitationCreated
)
async def invite_to_team(team_id: int, body: sc.InviteIn, s: SessionDep, actor: ActorDep):
    inv = await teams.invite(s, actor, team_id, body.user_id)
    return sc.InvitationCreated(
        id=inv.id, team_id=inv.team_id, user_id=inv.user_id, status=inv.status
    )


@router.post("/invitations/{invitation_id}", operation_id="answerInvitation", status_code=204)
async def answer_invitation(
    invitation_id: int,
    body: sc.AnswerInvitationIn,
    s: SessionDep,
    actor: ActorDep,
    now: NowDep,
    settings: SettingsDep,
):
    """Принять — вступить в команду: составы её хаков в работе, дела, приветствие в боте."""
    await teams.answer_invitation(
        s,
        actor,
        invitation_id,
        body.accept,
        now=now,
        miniapp_url=teams.deeds_url(settings.public_base_url),
    )
    return Response(status_code=204)


@router.get("/me/invitations", operation_id="listMyInvitations", response_model=list[MyInvitation])
async def list_my_invitations(s: SessionDep, actor: ActorDep):
    """Ждущие ответа приглашения в команды (принять/отклонить — answerInvitation)."""
    return await teams.my_invitations(s, actor)


@router.delete("/invitations/{invitation_id}", operation_id="cancelInvitation", status_code=204)
async def cancel_invitation(invitation_id: int, s: SessionDep, actor: ActorDep):
    """Капитан или суперадмин отзывает ждущее приглашение."""
    await teams.cancel_invitation(s, actor, invitation_id)
    return Response(status_code=204)


@router.delete("/teams/{team_id}/members/{user_id}", operation_id="removeMember", status_code=204)
async def remove_member(team_id: int, user_id: int, s: SessionDep, actor: ActorDep):
    """Убрать участника; `user_id` = себе — выйти из команды."""
    await teams.remove_member(s, actor, team_id, user_id)
    return Response(status_code=204)


@router.post("/teams/{team_id}/captain", operation_id="transferCaptain", status_code=204)
async def transfer_captain(
    team_id: int, body: sc.TransferCaptainIn, s: SessionDep, actor: ActorDep
):
    await teams.transfer_captain(s, actor, team_id, body.user_id)
    return Response(status_code=204)


@router.post(
    "/teams/{team_id}/participations",
    operation_id="takeHackathon",
    response_model=ParticipationView,
    tags=["participations"],
)
async def take_hackathon(
    team_id: int, body: sc.TakeHackathonIn, s: SessionDep, actor: ActorDep, now: NowDep
):
    part = await participation.take(s, actor, team_id, body.hackathon_id, now)
    return await participation.get_view(s, actor, part.id)
