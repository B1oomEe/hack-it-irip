from datetime import date

import pytest

from hackit.ai.fake import FakeLLM
from hackit.ai.provider import AIError
from hackit.db.models import ImportJob
from hackit.domain import imports
from hackit.domain.types import Actor, AIDraft, EventType, HackStatus, ImportStatus, ImportStep
from hackit.importer import dedup, extract, jobs
from hackit.importer.dedup import DupVerdict
from tests.factories import make_pool_hack, make_user
from tests.helpers import SessionMakerSpy, msk

NOW = msk(2026, 11, 10, 12)
URL = "https://h.example.org/hack"


def _draft(**kw) -> AIDraft:
    base = dict(
        title="Хак Мечты",
        starts_on="2026-12-05",
        ends_on="2026-12-07",
        event_type=EventType.hackathon,
        team_participation=True,
    )
    return AIDraft(**{**base, **kw})


@pytest.fixture
def sm(session) -> SessionMakerSpy:
    return SessionMakerSpy(session)


@pytest.fixture
def fake_extract(monkeypatch, sm):
    """extract с шагами по факту; черновик или ошибку задаёт тест через `state`."""
    state: dict = {"draft": _draft(), "error": None, "open": [], "warnings": []}

    async def _extract(url, llm, on_step=None):
        for step in (ImportStep.fetch, ImportStep.ai, ImportStep.check):
            await on_step(step)
            state["open"].append(sm.open)
            if state["error"] is not None and step == ImportStep.ai:
                raise state["error"]
        return extract.Checked(state["draft"], state["warnings"])

    monkeypatch.setattr(extract, "extract_checked", _extract)
    return state


async def _job(session, url: str = URL) -> ImportJob:
    u = await make_user(session)
    return await imports.start(session, Actor(u.id, False), url)


async def _run(session, sm, job, llm=None) -> ImportJob:
    await jobs.run_job(sm, job.id, job.url, llm or FakeLLM([]), NOW)
    await session.refresh(job)
    return job


async def test_run_job_done_with_steps_and_result(session, sm, fake_extract):
    job = await _run(session, sm, await _job(session))
    assert job.status == ImportStatus.done
    assert job.steps_done == ["fetch", "ai", "check", "dups"] and job.step is None
    assert job.result["draft"]["title"] == "Хак Мечты"
    assert job.result["duplicates"] == [] and job.result["registration_closed"] is False
    assert job.result["warnings"] == []
    assert "event_type" not in job.result["draft"]  # поля ИИ-схемы в черновик не попадают
    assert sm.open == 0


async def test_run_job_passes_warnings(session, sm, fake_extract):
    fake_extract["warnings"] = ["Это конференция или митап, а не хакатон"]
    job = await _run(session, sm, await _job(session))
    assert job.status == ImportStatus.done
    assert job.result["warnings"] == ["Это конференция или митап, а не хакатон"]


async def test_run_job_network_outside_session(session, sm, fake_extract, monkeypatch):
    # кандидат по датам → ИИ сверяет дубли; и extract, и judge — без открытой сессии
    other = await make_pool_hack(
        session, stages=[], starts_on=date(2026, 12, 6), ends_on=date(2026, 12, 8)
    )
    judged: list[int] = []
    real_judge = dedup.judge_duplicates

    async def spy_judge(draft, source_url, cands, llm):
        judged.append(sm.open)
        return await real_judge(draft, source_url, cands, llm)

    monkeypatch.setattr(dedup, "judge_duplicates", spy_judge)
    job = await _run(session, sm, await _job(session), FakeLLM([DupVerdict(same_ids=[other.id])]))
    assert fake_extract["open"] == [0, 0, 0] and judged == [0]
    assert job.result["duplicates"] == [{"id": other.id, "title": other.title}]


async def test_run_job_dups_ai_error_keeps_draft(session, sm, fake_extract, monkeypatch):
    await make_pool_hack(session, stages=[], starts_on=date(2026, 12, 6), ends_on=date(2026, 12, 8))

    async def broken(*_a, **_kw):
        raise AIError("upstream 503")

    monkeypatch.setattr(dedup, "judge_duplicates", broken)
    job = await _run(session, sm, await _job(session))
    assert job.status == ImportStatus.done
    assert job.result["duplicates"] == [] and job.result["draft"]["title"] == "Хак Мечты"


async def test_run_job_exact_pool_duplicate_without_ai(session, sm, fake_extract):
    pooled = await make_pool_hack(session, stages=[], source_url=URL)
    job = await _run(session, sm, await _job(session, URL + "/?utm_source=tg"))  # FakeLLM пуст
    assert job.result["duplicates"] == [{"id": pooled.id, "title": pooled.title}]


async def test_run_job_archived_url_in_duplicates(session, sm, fake_extract):
    archived = await make_pool_hack(
        session, stages=[], status=HackStatus.archived, source_url=URL, title="Старый хак"
    )
    job = await _run(session, sm, await _job(session, "https://www.h.example.org/hack/"))
    assert job.status == ImportStatus.done
    assert job.result["duplicates"] == [{"id": archived.id, "title": "Старый хак"}]


async def test_run_job_extract_error_fails_with_message(session, sm, fake_extract):
    fake_extract["error"] = extract.ExtractError("Страница не открылась: 404")
    job = await _run(session, sm, await _job(session))
    assert (job.status, job.error) == (ImportStatus.failed, "Страница не открылась: 404")
    assert job.step == ImportStep.ai and job.steps_done == ["fetch"]
    assert job.result is None


async def test_run_job_unexpected_error_fails_generic(session, sm, fake_extract, caplog):
    fake_extract["error"] = RuntimeError("boom")
    job = await _run(session, sm, await _job(session))
    assert (job.status, job.error) == (ImportStatus.failed, "Не удалось разобрать ссылку")
    assert "boom" in caplog.text


async def test_run_job_flags_closed_registration(session, sm, fake_extract):
    fake_extract["draft"] = _draft(registration_closes_at="2026-11-09T18:00")
    job = await _run(session, sm, await _job(session))
    assert job.result["registration_closed"] is True
    assert job.result["draft"]["registration_closes_at"] == "2026-11-09T18:00"

    fake_extract["draft"] = _draft(registration_closes_at="2026-11-11")
    job = await _run(session, sm, await _job(session))
    assert job.result["registration_closed"] is False
