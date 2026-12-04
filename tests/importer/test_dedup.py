from datetime import date

from hackit.ai.fake import FakeLLM
from hackit.domain.types import HackathonDraft, HackStatus
from hackit.importer.dedup import DupVerdict, find_duplicates
from tests.factories import make_pool_hack


def _draft() -> HackathonDraft:
    return HackathonDraft(title="Хакатон Кубок", starts_on="2026-11-20", ends_on="2026-11-22")


async def test_exact_url_duplicate(session):
    h = await make_pool_hack(
        session,
        stages=[],
        source_url="https://hack.example.org/cup",
        starts_on=date(2027, 5, 1),
        ends_on=date(2027, 5, 2),
    )
    llm = FakeLLM([])
    ids = await find_duplicates(
        session, _draft(), "https://www.Hack.example.org/cup/?utm_source=tg", llm
    )
    assert ids == [h.id]
    assert llm.calls == []


async def test_llm_dedup_called_only_with_date_overlap_candidates(session):
    near = await make_pool_hack(
        session,
        stages=[],
        title="Кубок хакатон осень",
        starts_on=date(2026, 12, 3),
        ends_on=date(2026, 12, 4),  # 11 дней после конца: в окне ±14
    )
    far = await make_pool_hack(
        session,
        stages=[],
        title="Далёкий хакатон весна",
        starts_on=date(2027, 4, 1),
        ends_on=date(2027, 4, 2),
    )
    rejected = await make_pool_hack(
        session,
        stages=[],
        title="Отклонённый рядом",
        status=HackStatus.rejected,
        starts_on=date(2026, 11, 21),
        ends_on=date(2026, 11, 22),
    )
    llm = FakeLLM([DupVerdict(same_ids=[near.id])])

    ids = await find_duplicates(session, _draft(), "https://new.example.org/cup", llm)

    assert ids == [near.id]
    assert len(llm.calls) == 1 and llm.calls[0].schema is DupVerdict
    prompt = llm.calls[0].user
    assert near.title in prompt
    assert far.title not in prompt and rejected.title not in prompt

    # без кандидатов по датам модель не зовут
    llm2 = FakeLLM([])
    assert (
        await find_duplicates(
            session,
            HackathonDraft(title="Другой", starts_on="2028-01-10", ends_on="2028-01-11"),
            "https://new.example.org/other",
            llm2,
        )
        == []
    )
    assert llm2.calls == []
