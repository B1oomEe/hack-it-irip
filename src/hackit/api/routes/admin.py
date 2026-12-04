from fastapi import APIRouter, Response

from hackit.api import schemas as sc
from hackit.api.deps import ActorDep, NowDep, SessionDep, SettingsDep
from hackit.api.mappers import user_out
from hackit.domain import people

router = APIRouter(prefix="/admin", tags=["admin"])


@router.post("/users", operation_id="adminAddUser", response_model=sc.UserOut)
async def admin_add_user(body: sc.AddUserIn, s: SessionDep, actor: ActorDep):
    return user_out(await people.add_to_whitelist(s, actor, body.username))


@router.post("/invite-links", operation_id="adminInviteLink", response_model=sc.InviteLinkOut)
async def admin_invite_link(s: SessionDep, actor: ActorDep, now: NowDep, settings: SettingsDep):
    token = await people.create_invite_link(s, actor, now)
    return sc.InviteLinkOut(url=f"https://t.me/{settings.bot_username}?start={token}")


@router.delete("/users/{user_id}", operation_id="adminDeactivate", status_code=204)
async def admin_deactivate(user_id: int, s: SessionDep, actor: ActorDep, settings: SettingsDep):
    await people.deactivate(s, actor, user_id, superadmin_tg_id=settings.superadmin_tg_id)
    return Response(status_code=204)
