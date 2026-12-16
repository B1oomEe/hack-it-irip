from fastapi import APIRouter, BackgroundTasks, Response
from sqlalchemy import select

from hackit.api import schemas as sc
from hackit.api.deps import (
    ActorDep,
    LLMDep,
    NowDep,
    SessionDep,
    SessionMakerDep,
    SettingsDep,
)
from hackit.api.mappers import hack_detail, hack_summary
from hackit.db.models import Hackathon, ImportJob
from hackit.domain import imports, participation, pool, registration
from hackit.domain.types import HackathonDraft, HackStatus, HackSummary
from hackit.importer import dedup, extract, jobs

router = APIRouter(tags=["hackathons"])
catalog = APIRouter()


@catalog.get("/hackathons", operation_id="listHackathons", response_model=list[HackSummary])
async def list_hackathons(s: SessionDep, actor: ActorDep, status: HackStatus = HackStatus.pool):
    pairs = await pool.list_pool(s, actor, status)
    mine = await participation.mine_for_hacks(s, actor, [h.id for h, _ in pairs])
    return [hack_summary(h, dl, mine.get(h.id)) for h, dl in pairs]


@catalog.get(
    "/hackathons/{hack_id}", operation_id="getHackathon", response_model=sc.HackathonDetail
)
async def get_hackathon(hack_id: int, s: SessionDep, actor: ActorDep):
    return await hack_detail(s, actor, await pool.get(s, actor, hack_id))


router.include_router(catalog)


@router.post("/import-jobs", operation_id="startImport", response_model=sc.ImportStartOut)
async def start_import(
    body: sc.ImportIn,
    bg: BackgroundTasks,
    s: SessionDep,
    sm: SessionMakerDep,
    actor: ActorDep,
    llm: LLMDep,
    now: NowDep,
):
    """Разбор ссылки фоном: сразу `{id}`, шаги и итог — `getImport`. Свежая незаконченная
    задача пользователя с той же ссылкой переиспользуется (второй разбор не запускается),
    с другой — 409."""
    running = await imports.active(s, actor)  # и блокировка: параллельный старт ждёт коммита
    job = await imports.start(s, actor, body.url)
    if running is None:
        # BackgroundTasks идут после ответа, а сессия запроса коммитится до него
        bg.add_task(jobs.run_job, sm, job.id, body.url, llm, now)
    return sc.ImportStartOut(id=job.id)


def _job_out(job: ImportJob) -> sc.ImportJobOut:
    result = job.result or {}
    draft = result.get("draft")
    return sc.ImportJobOut(
        status=job.status,
        step=job.step,
        steps_done=job.steps_done,
        draft=HackathonDraft.model_validate(draft) if draft else None,
        duplicates=[sc.DuplicateOut.model_validate(d) for d in result.get("duplicates", [])],
        registration_closed=bool(result.get("registration_closed", False)),
        warnings=[str(w) for w in result.get("warnings", [])],
        error=job.error,
    )


@router.get("/import-jobs/{job_id}", operation_id="getImport", response_model=sc.ImportJobOut)
async def get_import(job_id: int, s: SessionDep, actor: ActorDep):
    return _job_out(await imports.get(s, actor, job_id))


@router.post("/imports", operation_id="importDraft", response_model=sc.ImportOut, deprecated=True)
async def import_draft(body: sc.ImportIn, s: SessionDep, actor: ActorDep, llm: LLMDep):
    """Синхронный разбор (старый JS открытых WebView). Удалить следующим PR — есть
    `startImport`/`getImport`."""
    draft = await extract.extract(body.url, llm)
    ids = await dedup.find_duplicates(s, draft, body.url, llm)
    rows = await s.execute(select(Hackathon.id, Hackathon.title).where(Hackathon.id.in_(ids)))
    return sc.ImportOut(
        draft=draft, duplicates=[sc.DuplicateOut(id=i, title=t) for i, t in rows.all()]
    )


@router.post("/hackathons", operation_id="submitHackathon", response_model=HackSummary)
async def submit_hackathon(
    body: sc.SubmitIn, s: SessionDep, actor: ActorDep, now: NowDep, settings: SettingsDep
):
    h = await pool.submit(
        s, actor, body.draft, body.source_url, now, superadmin_tg_id=settings.superadmin_tg_id
    )
    return hack_summary(h, (await registration.deadlines(s, [h]))[h.id])


@router.put(
    "/hackathons/{hack_id}", operation_id="updateHackathon", response_model=sc.HackathonDetail
)
async def update_hackathon(
    hack_id: int,
    body: sc.UpdateHackathonIn,
    s: SessionDep,
    actor: ActorDep,
    now: NowDep,
    settings: SettingsDep,
):
    h = await pool.update(
        s, actor, hack_id, body.draft, now, superadmin_tg_id=settings.superadmin_tg_id
    )
    return await hack_detail(s, actor, h)


@router.post("/hackathons/{hack_id}/review", operation_id="reviewHackathon", status_code=204)
async def review_hackathon(
    hack_id: int, body: sc.ReviewIn, s: SessionDep, actor: ActorDep, now: NowDep
):
    await pool.review(s, actor, hack_id, body.approve, now)
    return Response(status_code=204)
