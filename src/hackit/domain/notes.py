"""Ссылки и заметки участия (§11)."""

from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.db.models import Hackathon, Note, Participation, Team, TeamMember, User
from hackit.domain.errors import Forbidden, Invalid, NotFound
from hackit.domain.types import Actor, NoteKind
from hackit.notify.messages import important_note, msg_to_payload
from hackit.notify.outbox import enqueue

_EDITABLE = {"url", "title", "text", "important"}


async def _is_member(s: AsyncSession, team_id: int, user_id: int) -> bool:
    return (
        await s.scalar(
            select(TeamMember.user_id).where(
                TeamMember.team_id == team_id, TeamMember.user_id == user_id
            )
        )
        is not None
    )


async def _own_note(s: AsyncSession, actor: Actor, note_id: int) -> Note:
    n = await s.get(Note, note_id)
    if n is None:
        raise NotFound("Заметка не найдена")
    if n.author_id != actor.user_id and not actor.is_superadmin:
        part = await s.get(Participation, n.participation_id)
        team = await s.get(Team, part.team_id) if part else None
        if team is None or team.captain_id != actor.user_id:
            raise Forbidden("Только автор или капитан")
    return n


async def add(
    s: AsyncSession,
    actor: Actor,
    part_id: int,
    kind: NoteKind,
    *,
    url: str | None = None,
    title: str | None = None,
    text: str | None = None,
    important: bool = False,
    now: datetime,
) -> Note:
    """Член команды или суперадмин (иначе Forbidden). link требует url, note — text
    (иначе Invalid). important и у команды есть чат → outbox в чат: dedup_key
    `note:{note.id}`, payload = `important_note(author.display_name, hack.title,
    kind, <title or url для link | text для note>, <url для link | None>)`."""
    part = await s.get(Participation, part_id)
    if part is None:
        raise NotFound("Участие не найдено")
    team = await s.get(Team, part.team_id)
    assert team is not None
    if not actor.is_superadmin and not await _is_member(s, team.id, actor.user_id):
        raise Forbidden("Только члены команды")
    if kind == NoteKind.link and not url:
        raise Invalid("Для ссылки нужен url")
    if kind == NoteKind.note and not text:
        raise Invalid("Для заметки нужен текст")
    n = Note(
        participation_id=part_id,
        author_id=actor.user_id,
        kind=kind,
        url=url,
        title=title,
        text=text,
        important=important,
    )
    s.add(n)
    await s.flush()
    if important and team.chat_id is not None:
        author = await s.get(User, actor.user_id)
        hack = await s.get(Hackathon, part.hackathon_id)
        assert author is not None and hack is not None
        body = (title or url or "") if kind == NoteKind.link else (text or "")
        msg = important_note(
            author.display_name,
            hack.title,
            str(kind),
            body,
            url if kind == NoteKind.link else None,
        )
        await enqueue(
            s,
            dedup_key=f"note:{n.id}",
            chat_id=team.chat_id,
            method="message",
            payload=msg_to_payload(msg),
            send_after=now,
        )
    return n


async def update(s: AsyncSession, actor: Actor, note_id: int, **fields: Any) -> Note:
    """Автор или капитан (или суперадмин). Поля: url, title, text, important."""
    n = await _own_note(s, actor, note_id)
    for k, v in fields.items():
        if k not in _EDITABLE:
            raise Invalid(f"Поле {k} нельзя менять")
        setattr(n, k, v)
    await s.flush()
    return n


async def delete(s: AsyncSession, actor: Actor, note_id: int) -> None:
    """Автор или капитан команды (или суперадмин), иначе Forbidden."""
    n = await _own_note(s, actor, note_id)
    await s.delete(n)
    await s.flush()
