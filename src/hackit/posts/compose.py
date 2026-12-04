"""Пост-предложение для чата команды (§8): черновик ИИ, перегенерация, правка."""

from datetime import datetime
from typing import Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.ai.provider import LLM, ImageGen
from hackit.db.models import Case, Hackathon, Participation, PostDraft, Team, TeamMember
from hackit.domain.errors import Conflict, Forbidden, Invalid, NotFound
from hackit.domain.types import Actor, ImageKind

SYSTEM_PROMPT = (
    "Ты пишешь короткий пост для чата команды, 600–900 символов, эмодзи умеренно: "
    "о чём хакатон, даты, кейсы, призовые, ссылка на сайт. Пиши по-русски, без markdown."
)


CAPTION_LIMIT = 1024
MESSAGE_LIMIT = 4096


def _limit(draft: PostDraft, hack: Hackathon) -> int:
    has_image = (draft.image_kind == ImageKind.banner and bool(hack.banner_url)) or (
        draft.image_kind == ImageKind.generated and bool(draft.image_bytes)
    )
    return CAPTION_LIMIT if has_image else MESSAGE_LIMIT


def _clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


async def _load(s: AsyncSession, part_id: int) -> tuple[Participation, Team, Hackathon]:
    part = await s.get(Participation, part_id)
    if part is None:
        raise NotFound("Участие не найдено")
    team = await s.get(Team, part.team_id)
    hack = await s.get(Hackathon, part.hackathon_id)
    assert team is not None and hack is not None
    return part, team, hack


def _need_captain(actor: Actor, team: Team) -> None:
    if team.captain_id != actor.user_id:
        raise Forbidden("Только капитан команды может готовить пост")


async def _cases(s: AsyncSession, hack_id: int) -> list[Case]:
    stmt = select(Case).where(Case.hackathon_id == hack_id).order_by(Case.sort, Case.id)
    return list((await s.scalars(stmt)).all())


async def _gen_text(s: AsyncSession, hack: Hackathon, team: Team, llm: LLM) -> str:
    cases = await _cases(s, hack.id)
    lines = [
        f"Команда: {team.name}",
        f"Хакатон: {hack.title}",
        f"Организатор: {hack.organizer}",
        f"Описание: {hack.description}",
        f"Даты: {hack.starts_on or '—'} — {hack.ends_on or '—'}",
        f"Призовые: {hack.prize or '—'}",
        f"Сайт: {hack.website or '—'}",
        "Кейсы: " + ("; ".join(c.title for c in cases) or "—"),
    ]
    text = (await llm.text(system=SYSTEM_PROMPT, user="\n".join(lines))).strip()
    if not text:
        raise Invalid("ИИ вернул пустой текст")
    return text


async def _gen_image(s: AsyncSession, hack: Hackathon, img: ImageGen) -> bytes:
    cases = await _cases(s, hack.id)
    topics = ", ".join([*hack.tags, *(c.title for c in cases)])
    return await img.image(f"обложка хакатона: {hack.title}, тема: {topics}, без текста")


async def _draft_for_captain(s: AsyncSession, actor: Actor, draft_id: int):
    draft = await s.get(PostDraft, draft_id)
    if draft is None:
        raise NotFound("Черновик не найден")
    part, team, hack = await _load(s, draft.participation_id)
    _need_captain(actor, team)
    return draft, hack, team


async def make_draft(
    s: AsyncSession,
    actor: Actor,
    part_id: int,
    image_kind: ImageKind,
    llm: LLM,
    img: ImageGen,
    now: datetime,
) -> PostDraft:
    """Капитан команды (иначе Forbidden). Текст — `llm.text` по данным участия
    (название, даты, кейсы, призовые, сайт). `banner` без `banner_url` у хака → Invalid.
    `generated` → `img.image(...)`, байты сохраняются в `PostDraft.image_bytes`;
    `banner` → `image_bytes` пуст
    (при публикации фото по `banner_url`)."""
    _, team, hack = await _load(s, part_id)
    _need_captain(actor, team)
    if image_kind == ImageKind.banner and not hack.banner_url:
        raise Invalid("У хакатона нет баннера")
    text = _clip(await _gen_text(s, hack, team, llm), CAPTION_LIMIT)  # с картинкой это подпись
    image = await _gen_image(s, hack, img) if image_kind == ImageKind.generated else None
    draft = PostDraft(participation_id=part_id, text=text, image_kind=image_kind, image_bytes=image)
    s.add(draft)
    await s.flush()
    return draft


async def regenerate(
    s: AsyncSession,
    actor: Actor,
    draft_id: int,
    what: Literal["text", "image"],
    llm: LLM,
    img: ImageGen,
) -> PostDraft:
    """Капитан. Только для `status='draft'` (иначе Conflict). `image` — перегенерирует,
    заново пишет `image_bytes`, только при `image_kind=generated` (иначе Invalid)."""
    draft, hack, team = await _draft_for_captain(s, actor, draft_id)
    if draft.status != "draft":
        raise Conflict("Пост уже опубликован")
    if what == "text":
        draft.text = _clip(await _gen_text(s, hack, team, llm), _limit(draft, hack))
    else:
        if draft.image_kind != ImageKind.generated:
            raise Invalid("Картинку можно перегенерировать только у сгенерированной обложки")
        draft.image_bytes = await _gen_image(s, hack, img)
    await s.flush()
    return draft


async def edit_text(s: AsyncSession, actor: Actor, draft_id: int, text: str) -> PostDraft:
    """Капитан. Ручная правка текста черновика (`draft`), пустой текст → Invalid."""
    draft, hack, _ = await _draft_for_captain(s, actor, draft_id)
    if draft.status != "draft":
        raise Conflict("Пост уже опубликован")
    text = text.strip()
    if not text:
        raise Invalid("Текст не может быть пустым")
    limit = _limit(draft, hack)
    if len(text) > limit:
        raise Invalid(f"Текст длиннее {limit} знаков")
    draft.text = text
    await s.flush()
    return draft


async def get_image(s: AsyncSession, actor: Actor, draft_id: int) -> bytes:
    """PNG сгенерированной картинки черновика. Черновика нет → NotFound; не капитан,
    не член команды и не суперадмин → Forbidden; нет `image_bytes` → NotFound."""
    draft = await s.get(PostDraft, draft_id)
    if draft is None:
        raise NotFound("Черновик не найден")
    _, team, _ = await _load(s, draft.participation_id)
    if not actor.is_superadmin and team.captain_id != actor.user_id:
        member = await s.scalar(
            select(TeamMember.user_id).where(
                TeamMember.team_id == team.id, TeamMember.user_id == actor.user_id
            )
        )
        if member is None:
            raise Forbidden("Нет доступа")
    if not draft.image_bytes:
        raise NotFound("У черновика нет картинки")
    return draft.image_bytes
