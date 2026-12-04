"""Публикация поста и опросов в чат команды; учёт опросов и голосов.

`publish` ставит в outbox (в `dedup_key` — id черновика):
- `post:{draft_id}`:
  - баннер (`image_kind=banner`, есть `banner_url`) — `photo`,
    `{"photo_url": banner_url, "caption": text}`;
  - сгенерированная картинка (`image_kind=generated`, `image_bytes` заданы) — `photo`,
    `{"post_draft_id": draft_id, "caption": text}` (байты лежат в `PostDraft.image_bytes`,
    отправитель читает их оттуда; `photo_url` нет);
  - картинки нет — `message`, `{"text": text}`;
- `poll:i:{draft_id}` — опрос интереса: варианты «Газ 🔥», «Не участвуем»;
- `poll:c:{draft_id}` — только если у хака есть кейсы: ≤10 вариантов, названия
  обрезаны до 100 знаков, `allows_multiple_answers=True`.
Payload опроса (обязательный состав):
`{"question": str, "options": [label, ...], "option_case_ids": [case_id | None, ...]
(той же длины, что options; у опроса интереса все None), "is_anonymous": False,
"allows_multiple_answers": bool, "part_id": int, "kind": "interest" | "case",
"after": "post:{draft_id}"}` — R39: отправитель не шлёт опрос раньше поста, а если пост
не отправился навсегда — пропускает опрос (`post_failed` пишет капитану).
Отправитель собирает `[{"label", "case_id"}]` из `options` + `option_case_ids` и
передаёт в `record_poll`. chat_id = `Team.chat_id`; send_after = now. Статус участия →
`proposed`, статус черновика → `published`.
"""

from datetime import datetime

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.db.models import (
    Case,
    Hackathon,
    Participation,
    Poll,
    PollVote,
    PostDraft,
    Team,
    User,
)
from hackit.domain.errors import Conflict, Forbidden, Invalid, NotFound
from hackit.domain.types import Actor, ImageKind, PartStatus, PollKind
from hackit.notify import messages
from hackit.notify.messages import msg_to_payload
from hackit.notify.outbox import enqueue


async def publish(s: AsyncSession, actor: Actor, draft_id: int, now: datetime) -> None:
    """Капитан (иначе Forbidden). У команды нет `chat_id` → Invalid. Уже опубликован → Conflict."""
    draft = await s.get(PostDraft, draft_id)
    if draft is None:
        raise NotFound("Черновик не найден")
    part = await s.get(Participation, draft.participation_id)
    assert part is not None
    team = await s.get(Team, part.team_id)
    hack = await s.get(Hackathon, part.hackathon_id)
    assert team is not None and hack is not None
    if team.captain_id != actor.user_id:
        raise Forbidden("Только капитан команды может опубликовать пост")
    if draft.status != "draft":
        raise Conflict("Пост уже опубликован")
    if team.chat_id is None:
        raise Invalid("Бот не подключён к чату команды")
    chat_id = team.chat_id

    if draft.image_kind == ImageKind.banner and hack.banner_url:
        method = "photo"
        payload: dict = {"photo_url": hack.banner_url, "caption": draft.text}
    elif draft.image_kind == ImageKind.generated and draft.image_bytes:
        method = "photo"
        payload = {"post_draft_id": draft.id, "caption": draft.text}
    else:
        method = "message"
        payload = {"text": draft.text}
    await enqueue(
        s,
        dedup_key=f"post:{draft.id}",
        chat_id=chat_id,
        method=method,
        payload=payload,
        send_after=now,
    )

    interest = ["Газ 🔥", "Не участвуем"]
    await enqueue(
        s,
        dedup_key=f"poll:i:{draft.id}",
        chat_id=chat_id,
        method="poll",
        payload={
            "question": f"Участвуем в «{hack.title[:200]}»?",
            "options": interest,
            "option_case_ids": [None] * len(interest),
            "is_anonymous": False,
            "allows_multiple_answers": False,
            "part_id": part.id,
            "kind": "interest",
            "after": f"post:{draft.id}",
        },
        send_after=now,
    )
    cases = list(
        (
            await s.scalars(
                select(Case).where(Case.hackathon_id == hack.id).order_by(Case.sort, Case.id)
            )
        ).all()
    )[:10]
    if cases:
        await enqueue(
            s,
            dedup_key=f"poll:c:{draft.id}",
            chat_id=chat_id,
            method="poll",
            payload={
                "question": "Какие кейсы интересны?",
                "options": [c.title[:100] for c in cases],
                "option_case_ids": [c.id for c in cases],
                "is_anonymous": False,
                "allows_multiple_answers": True,
                "part_id": part.id,
                "kind": "case",
                "after": f"post:{draft.id}",
            },
            send_after=now,
        )
    if part.status in (PartStatus.considering, PartStatus.declined):
        part.status = PartStatus.proposed
    draft.status = "published"
    await s.flush()


async def post_failed(s: AsyncSession, draft_id: int, reason: str, now: datetime) -> None:
    """R39: пост `post:{draft_id}` не отправился навсегда — капитану в личку
    `post_failed(...)`, dedup_key `postfail:{draft_id}`. Нет черновика/капитана без tg_id —
    молча ничего."""
    draft = await s.get(PostDraft, draft_id)
    if draft is None:
        return
    part = await s.get(Participation, draft.participation_id)
    team = await s.get(Team, part.team_id) if part is not None else None
    hack = await s.get(Hackathon, part.hackathon_id) if part is not None else None
    captain = await s.get(User, team.captain_id) if team is not None else None
    if captain is None or captain.tg_id is None or hack is None:
        return
    await enqueue(
        s,
        dedup_key=f"postfail:{draft_id}",
        chat_id=captain.tg_id,
        method="message",
        payload=msg_to_payload(messages.post_failed(team.name, hack.title, reason)),
        send_after=now,
    )


async def record_poll(
    s: AsyncSession,
    tg_poll_id: str,
    tg_message_id: int,
    part_id: int,
    kind: PollKind,
    options: list[dict],
) -> None:
    """Сохраняет `Poll` (отправитель, Task 14, зовёт после отправки). `options` —
    `[{"label": str, "case_id": int | None}]` — отправитель строит из `options` и
    `option_case_ids` payload'а опроса; `part_id`/`kind` тоже берёт из payload.
    Повтор по `tg_poll_id` — без дубля."""
    stmt = (
        insert(Poll)
        .values(
            participation_id=part_id,
            tg_poll_id=tg_poll_id,
            tg_message_id=tg_message_id,
            kind=str(kind),
            options=options,
        )
        .on_conflict_do_nothing(index_elements=[Poll.tg_poll_id])
    )
    await s.execute(stmt)


async def record_vote(
    s: AsyncSession, tg_poll_id: str, tg_user_id: int, option_ids: list[int]
) -> None:
    """Ответ в опросе (poll_answer): upsert `PollVote(poll_id, user_id)` — повторный голос
    заменяет `option_ids`; пустой список (голос отозван) → запись удаляется.
    Неизвестный опрос или пользователь с таким `tg_id` → молча ничего."""
    poll_id = await s.scalar(select(Poll.id).where(Poll.tg_poll_id == tg_poll_id))
    user_id = await s.scalar(select(User.id).where(User.tg_id == tg_user_id))
    if poll_id is None or user_id is None:
        return
    if not option_ids:
        await s.execute(
            delete(PollVote).where(PollVote.poll_id == poll_id, PollVote.user_id == user_id)
        )
        return
    stmt = insert(PollVote).values(poll_id=poll_id, user_id=user_id, option_ids=option_ids)
    stmt = stmt.on_conflict_do_update(
        index_elements=[PollVote.poll_id, PollVote.user_id],
        set_={"option_ids": stmt.excluded.option_ids},
    )
    await s.execute(stmt)
