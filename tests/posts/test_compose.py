from datetime import date

import pytest
from sqlalchemy import select

from hackit.ai.fake import FakeImageGen, FakeLLM
from hackit.db.models import Case, Poll, PollVote, PostDraft
from hackit.domain.errors import Invalid
from hackit.domain.types import ImageKind, PartStatus
from hackit.posts.compose import make_draft
from hackit.posts.publish import publish, record_vote
from tests.factories import actor, make_participation, make_pool_hack, make_team, make_user
from tests.helpers import msk, outbox_row, outbox_rows

NOW = msk(2026, 11, 1, 12)
BANNER = "https://static.example.org/banner.png"


async def _setup(s, *, chat=-1001, banner=BANNER, cases=()):
    cap = await make_user(s)
    team = await make_team(s, cap)
    team.chat_id = chat
    hack = await make_pool_hack(
        s,
        stages=[],
        banner_url=banner,
        cases=[{"title": t} for t in cases],
        website="https://hack.example.org",
        starts_on=date(2026, 11, 20),
        ends_on=date(2026, 11, 22),
    )
    part = await make_participation(s, team, hack, roster=[cap])
    await s.flush()
    return cap, team, hack, part


async def _draft(s, part, text="Едем на хак!", kind=ImageKind.banner) -> PostDraft:
    d = PostDraft(participation_id=part.id, text=text, image_kind=kind)
    s.add(d)
    await s.flush()
    return d


async def test_banner_requires_banner_url(session):
    cap, _, _, part = await _setup(session, banner="")
    with pytest.raises(Invalid):
        await make_draft(
            session, actor(cap), part.id, ImageKind.banner, FakeLLM(["текст"]), FakeImageGen(), NOW
        )


async def test_publish_requires_chat(session):
    cap, _, _, part = await _setup(session, chat=None)
    d = await _draft(session, part)
    with pytest.raises(Invalid):
        await publish(session, actor(cap), d.id, NOW)
    assert await outbox_rows(session, "post:") == []


async def test_publish_enqueues_post_and_two_polls_non_anonymous(session):
    cap, _, hack, part = await _setup(session, chat=-1007, cases=["Кейс А", "Кейс Б"])
    hack_cases = list(
        await session.scalars(select(Case).where(Case.hackathon_id == hack.id).order_by(Case.sort))
    )
    d = await _draft(session, part, text="Едем!")
    await publish(session, actor(cap), d.id, NOW)

    post = await outbox_row(session, f"post:{d.id}")
    interest = await outbox_row(session, f"poll:i:{d.id}")
    cases = await outbox_row(session, f"poll:c:{d.id}")
    assert post and interest and cases
    assert (post.method, interest.method, cases.method) == ("photo", "poll", "poll")
    assert {r.chat_id for r in (post, interest, cases)} == {-1007}
    assert post.payload["photo_url"] == BANNER and post.payload["caption"] == "Едем!"
    assert interest.payload["options"] == ["Газ 🔥", "Не участвуем"]
    assert cases.payload["options"] == ["Кейс А", "Кейс Б"]
    assert interest.payload["is_anonymous"] is False and cases.payload["is_anonymous"] is False
    assert cases.payload["allows_multiple_answers"] is True
    assert (interest.payload["part_id"], interest.payload["kind"]) == (part.id, "interest")
    assert (cases.payload["part_id"], cases.payload["kind"]) == (part.id, "case")
    assert interest.payload["option_case_ids"] == [None, None]
    assert cases.payload["option_case_ids"] == [c.id for c in hack_cases]
    # R39: опросы ждут поста
    assert interest.payload["after"] == cases.payload["after"] == f"post:{d.id}"


async def test_no_case_poll_without_cases(session):
    cap, _, _, part = await _setup(session)
    d = await _draft(session, part)
    await publish(session, actor(cap), d.id, NOW)
    assert await outbox_row(session, f"poll:i:{d.id}") is not None
    assert await outbox_row(session, f"poll:c:{d.id}") is None


async def test_case_poll_truncates_to_10_options_and_100_chars(session):
    titles = [f"Кейс {i}" for i in range(11)]
    titles[0] = "Д" * 150
    cap, _, _, part = await _setup(session, cases=titles)
    d = await _draft(session, part)
    await publish(session, actor(cap), d.id, NOW)
    opts = (await outbox_row(session, f"poll:c:{d.id}")).payload["options"]
    assert len(opts) == 10
    assert opts[0] == "Д" * 100
    assert all(len(o) <= 100 for o in opts)
    assert opts[1:] == titles[1:10]


async def test_publish_sets_status_proposed(session):
    cap, _, _, part = await _setup(session)
    d = await _draft(session, part)
    await publish(session, actor(cap), d.id, NOW)
    await session.refresh(part)
    await session.refresh(d)
    assert part.status == PartStatus.proposed
    assert d.status == "published"


async def test_record_vote_upserts(session):
    _, _, _, part = await _setup(session)
    voter = await make_user(session)
    poll = Poll(
        participation_id=part.id,
        tg_poll_id="poll-1",
        tg_message_id=77,
        kind="case",
        options=[{"label": "А", "case_id": None}, {"label": "Б", "case_id": None}],
    )
    session.add(poll)
    await session.flush()

    await record_vote(session, "poll-1", voter.tg_id, [0])
    await record_vote(session, "poll-1", voter.tg_id, [0, 1])
    votes = list(await session.scalars(select(PollVote).where(PollVote.poll_id == poll.id)))
    assert len(votes) == 1 and votes[0].user_id == voter.id and votes[0].option_ids == [0, 1]

    await record_vote(session, "poll-1", voter.tg_id, [])  # голос отозван
    assert list(await session.scalars(select(PollVote).where(PollVote.poll_id == poll.id))) == []


async def test_publish_generated_image_uses_post_draft_id(session):
    cap, _, _, part = await _setup(session)
    d = await _draft(session, part, text="Едем!", kind=ImageKind.generated)
    d.image_bytes = b"\x89PNG fake"
    await session.flush()
    await publish(session, actor(cap), d.id, NOW)
    post = await outbox_row(session, f"post:{d.id}")
    assert post.method == "photo"
    assert post.payload["post_draft_id"] == d.id
    assert post.payload["caption"] == "Едем!"
    assert "photo_url" not in post.payload


async def test_publish_without_image_is_message(session):
    cap, _, _, part = await _setup(session, banner="")
    d = await _draft(session, part, text="Едем!", kind=ImageKind.generated)  # байтов нет
    await publish(session, actor(cap), d.id, NOW)
    post = await outbox_row(session, f"post:{d.id}")
    assert post.method == "message"
    assert post.payload["text"] == "Едем!"


async def test_get_image_forbidden_for_outsider(session):
    from hackit.domain.errors import Forbidden
    from hackit.posts.compose import get_image

    cap, team, hack, part = await _setup(session)
    outsider = await make_user(session)
    draft = PostDraft(
        participation_id=part.id, text="t", image_kind=ImageKind.generated, image_bytes=b"png"
    )
    session.add(draft)
    await session.flush()
    with pytest.raises(Forbidden):
        await get_image(session, actor(outsider), draft.id)
    assert await get_image(session, actor(cap), draft.id) == b"png"


# ---- AI path, permissions, Telegram limits ----
from hackit.ai.fake import FakeImageGen as _IG  # noqa: E402
from hackit.ai.fake import FakeLLM as _LLM  # noqa: E402
from hackit.domain.errors import Conflict, Forbidden  # noqa: E402
from hackit.posts.compose import edit_text, regenerate  # noqa: E402


async def test_make_draft_banner_happy_path_and_prompt(session):
    cap, _, _, part = await _setup(session, cases=["Кейс А"])
    llm, img = _LLM(["Привет, команда!"]), _IG()
    d = await make_draft(session, actor(cap), part.id, ImageKind.banner, llm, img, NOW)
    assert d.text == "Привет, команда!" and d.image_bytes is None and d.status == "draft"
    assert img.prompts == []
    user = llm.calls[0].user
    for needle in ("Кейс А", "https://hack.example.org", "2026-11-20"):
        assert needle in user
    assert "600" in llm.calls[0].system


async def test_make_draft_generated_saves_bytes(session):
    cap, _, hack, part = await _setup(session)
    img = _IG(b"PNGDATA")
    d = await make_draft(session, actor(cap), part.id, ImageKind.generated, _LLM(["т"]), img, NOW)
    assert d.image_bytes == b"PNGDATA"
    assert hack.title in img.prompts[0] and "без текста" in img.prompts[0]


async def test_make_draft_non_captain_forbidden(session):
    _, _, _, part = await _setup(session)
    other = await make_user(session)
    with pytest.raises(Forbidden):
        await make_draft(session, actor(other), part.id, ImageKind.banner, _LLM(["т"]), _IG(), NOW)


async def test_make_draft_truncates_to_caption_limit(session):
    cap, _, _, part = await _setup(session)
    d = await make_draft(
        session, actor(cap), part.id, ImageKind.banner, _LLM(["я" * 2000]), _IG(), NOW
    )
    assert len(d.text) == 1024 and d.text.endswith("…")


async def test_regenerate_text_and_image(session):
    cap, _, _, part = await _setup(session)
    d = await _draft(session, part, kind=ImageKind.generated)
    d.image_bytes = b"old"
    await session.flush()
    d = await regenerate(session, actor(cap), d.id, "text", _LLM(["новый"]), _IG())
    assert d.text == "новый"
    d = await regenerate(session, actor(cap), d.id, "image", _LLM([]), _IG(b"new"))
    assert d.image_bytes == b"new"


async def test_regenerate_truncates_text(session):
    cap, _, _, part = await _setup(session)
    d = await _draft(session, part)
    d = await regenerate(session, actor(cap), d.id, "text", _LLM(["я" * 3000]), _IG())
    assert len(d.text) == 1024 and d.text.endswith("…")


async def test_regenerate_conflict_and_invalid(session):
    cap, _, _, part = await _setup(session)
    banner = await _draft(session, part)
    with pytest.raises(Invalid):
        await regenerate(session, actor(cap), banner.id, "image", _LLM([]), _IG())
    banner.status = "published"
    await session.flush()
    with pytest.raises(Conflict):
        await regenerate(session, actor(cap), banner.id, "text", _LLM(["x"]), _IG())


async def test_edit_text_success_empty_published_non_captain(session):
    cap, _, _, part = await _setup(session)
    d = await _draft(session, part)
    assert (await edit_text(session, actor(cap), d.id, " Новый ")).text == "Новый"
    with pytest.raises(Invalid):
        await edit_text(session, actor(cap), d.id, "   ")
    other = await make_user(session)
    with pytest.raises(Forbidden):
        await edit_text(session, actor(other), d.id, "x")
    d.status = "published"
    await session.flush()
    with pytest.raises(Conflict):
        await edit_text(session, actor(cap), d.id, "x")


async def test_edit_text_limits_by_image_kind(session):
    cap, _, _, part = await _setup(session)
    d = await _draft(session, part)  # баннер есть → подпись ≤ 1024
    with pytest.raises(Invalid):
        await edit_text(session, actor(cap), d.id, "а" * 1025)
    await edit_text(session, actor(cap), d.id, "а" * 1024)
    plain = await _draft(session, part, kind=ImageKind.generated)  # без байтов → сообщение
    await edit_text(session, actor(cap), plain.id, "а" * 4096)
    with pytest.raises(Invalid):
        await edit_text(session, actor(cap), plain.id, "а" * 4097)


async def test_publish_non_captain_and_repeat(session):
    cap, _, _, part = await _setup(session)
    d = await _draft(session, part)
    other = await make_user(session)
    with pytest.raises(Forbidden):
        await publish(session, actor(other), d.id, NOW)
    await publish(session, actor(cap), d.id, NOW)
    with pytest.raises(Conflict):
        await publish(session, actor(cap), d.id, NOW)


async def test_interest_question_within_300(session):
    cap, _, hack, part = await _setup(session)
    hack.title = "Ж" * 500
    d = await _draft(session, part)
    await publish(session, actor(cap), d.id, NOW)
    q = (await outbox_row(session, f"poll:i:{d.id}")).payload["question"]
    assert len(q) <= 300
