"""Контракт hackit.domain.notes (Task 12)."""

import pytest
from sqlalchemy import select

from hackit.db.models import Note
from hackit.domain import notes
from hackit.domain.errors import Forbidden
from hackit.domain.types import NoteKind, PartStatus
from hackit.notify.messages import important_note
from tests.factories import actor, make_participation, make_pool_hack, make_team, make_user
from tests.helpers import msk, outbox_row, outbox_rows, row_msg

NOW = msk(2026, 11, 5, 14, 0)


async def _setup(s, chat_id=-100777):
    cap = await make_user(s, display_name="Рома")
    m1 = await make_user(s, display_name="Дима")
    m2 = await make_user(s, display_name="Вася")
    team = await make_team(s, cap, [m1, m2])
    team.chat_id = chat_id
    h = await make_pool_hack(s, stages=[], title="Цифровой прорыв")
    p = await make_participation(s, team, h, PartStatus.participating, roster=[cap, m1, m2])
    return cap, m1, m2, p


async def test_important_note_goes_to_team_chat(session):
    _, m1, _, p = await _setup(session)
    outsider = await make_user(session)
    with pytest.raises(Forbidden):
        await notes.add(session, actor(outsider), p.id, NoteKind.note, text="x", now=NOW)

    n = await notes.add(
        session, actor(m1), p.id, NoteKind.note, text="Созвон в 19:00", important=True, now=NOW
    )
    assert isinstance(n, Note)
    assert (n.participation_id, n.author_id, n.kind, n.text, n.important) == (
        p.id,
        m1.id,
        NoteKind.note,
        "Созвон в 19:00",
        True,
    )
    row = await outbox_row(session, f"note:{n.id}")
    assert row is not None and row.chat_id == -100777
    assert row_msg(row) == important_note("Дима", "Цифровой прорыв", "note", "Созвон в 19:00", None)

    link = await notes.add(
        session,
        actor(m1),
        p.id,
        NoteKind.link,
        url="https://x.ru/rules",
        title="Регламент",
        important=True,
        now=NOW,
    )
    row = await outbox_row(session, f"note:{link.id}")
    assert row_msg(row) == important_note(
        "Дима", "Цифровой прорыв", "link", "Регламент", "https://x.ru/rules"
    )

    plain = await notes.add(session, actor(m1), p.id, NoteKind.note, text="просто", now=NOW)
    assert await outbox_row(session, f"note:{plain.id}") is None


async def test_important_note_without_chat_not_sent(session):
    _, m1, _, p = await _setup(session, chat_id=None)
    await notes.add(session, actor(m1), p.id, NoteKind.note, text="x", important=True, now=NOW)
    assert await outbox_rows(session, "note:") == []


async def _note(s, p, author, text="заметка"):
    n = Note(participation_id=p.id, author_id=author.id, kind=NoteKind.note, text=text)
    s.add(n)
    await s.flush()
    return n


async def _exists(s, note_id) -> bool:
    return await s.scalar(select(Note.id).where(Note.id == note_id)) is not None


async def test_author_or_captain_can_delete(session):
    cap, m1, m2, p = await _setup(session)
    n1, n2 = await _note(session, p, m1), await _note(session, p, m1)

    with pytest.raises(Forbidden):
        await notes.delete(session, actor(m2), n1.id)
    assert await _exists(session, n1.id)

    await notes.delete(session, actor(cap), n1.id)
    await notes.delete(session, actor(m1), n2.id)
    assert not await _exists(session, n1.id)
    assert not await _exists(session, n2.id)


async def test_author_or_captain_can_update(session):
    cap, m1, m2, p = await _setup(session)
    n = await _note(session, p, m1, "было")
    with pytest.raises(Forbidden):
        await notes.update(session, actor(m2), n.id, text="чужое")
    await notes.update(session, actor(m1), n.id, text="стало")
    await session.refresh(n)
    assert n.text == "стало"
    await notes.update(session, actor(cap), n.id, important=True)
    await session.refresh(n)
    assert (n.text, n.important) == ("стало", True)
