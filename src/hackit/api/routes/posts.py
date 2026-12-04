from fastapi import APIRouter, Response

from hackit.api import schemas as sc
from hackit.api.deps import ActorDep, ImageGenDep, LLMDep, NowDep, SessionDep
from hackit.api.mappers import post_draft_out
from hackit.posts import compose, publish

router = APIRouter(tags=["posts"])


@router.post(
    "/participations/{part_id}/post-draft",
    operation_id="makePostDraft",
    response_model=sc.PostDraftOut,
)
async def make_post_draft(
    part_id: int,
    body: sc.MakePostDraftIn,
    s: SessionDep,
    actor: ActorDep,
    llm: LLMDep,
    img: ImageGenDep,
    now: NowDep,
):
    d = await compose.make_draft(s, actor, part_id, body.image_kind, llm, img, now)
    return post_draft_out(d)


@router.post(
    "/post-drafts/{draft_id}/regenerate",
    operation_id="regeneratePost",
    response_model=sc.PostDraftOut,
)
async def regenerate_post(
    draft_id: int,
    body: sc.RegeneratePostIn,
    s: SessionDep,
    actor: ActorDep,
    llm: LLMDep,
    img: ImageGenDep,
):
    return post_draft_out(await compose.regenerate(s, actor, draft_id, body.what, llm, img))


@router.patch("/post-drafts/{draft_id}", operation_id="editPost", response_model=sc.PostDraftOut)
async def edit_post(draft_id: int, body: sc.EditPostIn, s: SessionDep, actor: ActorDep):
    return post_draft_out(await compose.edit_text(s, actor, draft_id, body.text))


@router.post("/post-drafts/{draft_id}/publish", operation_id="publishPost", status_code=204)
async def publish_post(draft_id: int, s: SessionDep, actor: ActorDep, now: NowDep):
    await publish.publish(s, actor, draft_id, now)
    return Response(status_code=204)


@router.get(
    "/post-drafts/{draft_id}/image",
    operation_id="getPostImage",
    response_class=Response,
    responses={200: {"content": {"image/png": {"schema": {"type": "string", "format": "binary"}}}}},
)
async def get_post_image(draft_id: int, s: SessionDep, actor: ActorDep):
    """PNG сгенерированной картинки; видно составу команды и суперадмину."""
    png = await compose.get_image(s, actor, draft_id)
    return Response(content=png, media_type="image/png")
