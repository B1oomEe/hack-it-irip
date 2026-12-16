"""Обязательные материалы выбранного кейса. Блокировка команды общая с составом и ролями."""

from collections.abc import Collection
from dataclasses import dataclass
from datetime import datetime
from urllib.parse import urlsplit

from pydantic import AnyHttpUrl
from sqlalchemy import Select, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from hackit.db.models import (
    Case,
    Participation,
    ParticipationCase,
    RosterEntry,
    Submission,
    SubmissionItem,
    Team,
    TeamMember,
    User,
)
from hackit.domain.errors import Conflict, Forbidden, Invalid, NotFound
from hackit.domain.types import (
    Actor,
    PartStatus,
    SubmissionItemView,
    SubmissionPerson,
    SubmissionView,
)


async def _invalidate(s: AsyncSession, *conditions) -> None:
    await s.execute(
        update(Submission)
        .where(*conditions)
        .values(revision=Submission.revision + 1, confirmed_at=None, confirmed_by=None)
    )


async def deselect(s: AsyncSession, part_id: int, removed: set[int]) -> None:
    await _invalidate(s, Submission.participation_id == part_id, Submission.case_id.in_(removed))


async def release_assignees(
    s: AsyncSession, part_ids: Collection[int] | Select, user_ids: Collection[int]
) -> None:
    """После исключения даже повторное вступление не возвращает права на пункт."""
    affected = set(
        await s.scalars(
            update(SubmissionItem)
            .where(
                SubmissionItem.submission_id.in_(
                    select(Submission.id).where(Submission.participation_id.in_(part_ids))
                ),
                SubmissionItem.assignee_id.in_(user_ids),
            )
            .values(assignee_id=None)
            .returning(SubmissionItem.submission_id)
        )
    )
    if affected:
        await _invalidate(s, Submission.id.in_(affected))


async def protect_cases(s: AsyncSession, removed: set[int]) -> None:
    if not removed:
        return
    # Не дать первой записи комплекта вклиниться между проверкой и удалением.
    await s.execute(select(Case.id).where(Case.id.in_(removed)).order_by(Case.id).with_for_update())
    if await s.scalar(select(Submission.id).where(Submission.case_id.in_(removed)).limit(1)):
        raise Conflict("Нельзя удалить кейс: команда уже добавила материалы к сдаче")


@dataclass
class _Context:
    user_id: int
    captain: bool
    participating: bool
    roster: dict[int, SubmissionPerson]
    submission: Submission | None
    items: list[SubmissionItem]

    def item(self, item_id: int) -> SubmissionItem:
        for item in self.items:
            if item.id == item_id:
                return item
        raise NotFound("Материал не найден")

    def check_assignee(self, user_id: int) -> None:
        if user_id not in self.roster:
            raise Invalid("Выберите действующего участника из состава команды")

    def check_revision(self, revision: int) -> None:
        if revision != (self.submission.revision if self.submission else 0):
            raise Conflict("Комплект изменился. Проверьте ссылки ещё раз")

    def changed(self) -> None:
        self.submission.revision += 1
        self.submission.confirmed_at = self.submission.confirmed_by = None

    def view(self) -> SubmissionView:
        submission = self.submission
        manage = self.captain and self.participating
        items = [
            SubmissionItemView(
                id=i.id,
                title=i.title,
                assignee=self.roster.get(i.assignee_id),
                url=i.url,
                can_edit_link=self.participating
                and i.assignee_id == self.user_id
                and self.user_id in self.roster,
            )
            for i in self.items
        ]
        ready = sum(i.url is not None for i in items)
        complete = bool(items) and ready == len(items) and all(i.assignee for i in items)
        reason = None
        if not self.participating:
            reason = "Правки доступны только в статусе «Участвуем»"
        elif not self.captain and self.user_id not in self.roster:
            reason = "Вы не в составе на этот хакатон. Материалы доступны для чтения"
        return SubmissionView(
            revision=submission.revision if submission else 0,
            items=items,
            total=len(items),
            ready_count=ready,
            confirmed_at=submission.confirmed_at if complete else None,
            confirmed_by=submission.confirmed_by if complete else None,
            can_manage=manage,
            can_confirm=manage and complete,
            assignees=list(self.roster.values()) if manage else [],
            read_only_reason=reason,
        )


async def _load(
    s: AsyncSession,
    actor: Actor,
    part_id: int,
    case_id: int,
    *,
    write: bool = False,
    captain: bool = False,
) -> _Context:
    # Строка команды есть и до первого пункта. После ожидания читаем актуальные
    # права, статус и выбор отдельными запросами; не доверяем identity map сессии.
    team = await s.scalar(
        select(Team)
        .join(Participation)
        .where(Participation.id == part_id)
        .with_for_update(of=Team, read=not write, key_share=write)
        .execution_options(populate_existing=True)
    )
    if team is None:
        raise NotFound("Участие не найдено")
    members = await s.execute(
        select(User.id, User.display_name, RosterEntry.user_id)
        .join(TeamMember, TeamMember.user_id == User.id)
        .outerjoin(
            RosterEntry,
            (RosterEntry.user_id == User.id) & (RosterEntry.participation_id == part_id),
        )
        .where(TeamMember.team_id == team.id, User.is_active.is_(True))
        .order_by(User.display_name, User.id)
        .with_for_update(read=True, of=User)
    )
    active = {uid: (name, roster_id is not None) for uid, name, roster_id in members}
    is_captain = team.captain_id == actor.user_id
    if actor.user_id not in active or (captain and not is_captain):
        raise Forbidden("Нет прав на материалы команды")
    status = await s.scalar(
        select(Participation.status)
        .join(ParticipationCase, ParticipationCase.participation_id == Participation.id)
        .join(Case, Case.id == ParticipationCase.case_id)
        .where(
            Participation.id == part_id,
            Case.id == case_id,
            Case.hackathon_id == Participation.hackathon_id,
        )
        .with_for_update(read=True, key_share=True, of=Case)
    )
    if status is None:
        raise NotFound("Кейс не выбран")
    if write and status != PartStatus.participating:
        raise Conflict("Правки доступны только в статусе «Участвуем»")
    submission = await s.scalar(
        select(Submission)
        .where(Submission.participation_id == part_id, Submission.case_id == case_id)
        .execution_options(populate_existing=True)
    )
    items = []
    if submission:
        items = list(
            await s.scalars(
                select(SubmissionItem)
                .where(SubmissionItem.submission_id == submission.id)
                .order_by(SubmissionItem.id)
                .execution_options(populate_existing=True)
            )
        )
    roster = {
        uid: SubmissionPerson(id=uid, display_name=name)
        for uid, (name, selected) in active.items()
        if selected
    }
    return _Context(
        actor.user_id, is_captain, status == PartStatus.participating, roster, submission, items
    )


async def get_view(s: AsyncSession, actor: Actor, part_id: int, case_id: int) -> SubmissionView:
    return (await _load(s, actor, part_id, case_id)).view()


async def add_item(
    s: AsyncSession,
    actor: Actor,
    part_id: int,
    case_id: int,
    *,
    title: str,
    assignee_id: int,
    revision: int,
) -> SubmissionView:
    ctx = await _load(s, actor, part_id, case_id, write=True, captain=True)
    ctx.check_revision(revision)
    ctx.check_assignee(assignee_id)
    title = title.strip()
    if not 1 <= len(title) <= 120 or "\0" in title:
        raise Invalid("Введите название от 1 до 120 символов")
    key = " ".join(title.casefold().split())
    if any(i.title_key == key for i in ctx.items):
        raise Conflict("Материал с таким названием уже есть")
    if ctx.submission is None:
        ctx.submission = Submission(participation_id=part_id, case_id=case_id)
        s.add(ctx.submission)
        await s.flush()
    item = SubmissionItem(
        submission_id=ctx.submission.id, title=title, title_key=key, assignee_id=assignee_id
    )
    s.add(item)
    ctx.items.append(item)
    ctx.changed()
    await s.flush()
    return ctx.view()


async def reassign(
    s: AsyncSession,
    actor: Actor,
    part_id: int,
    case_id: int,
    item_id: int,
    *,
    assignee_id: int,
    revision: int,
) -> SubmissionView:
    ctx = await _load(s, actor, part_id, case_id, write=True, captain=True)
    item = ctx.item(item_id)
    ctx.check_revision(revision)
    ctx.check_assignee(assignee_id)
    if item.assignee_id != assignee_id:
        item.assignee_id = assignee_id
        ctx.changed()
        await s.flush()
    return ctx.view()


def _link(value: str) -> str:
    url = value.strip()
    if not url:
        raise Invalid("Добавьте ссылку")
    # Проверяем исходную строку: парсеры могут сами отбросить табуляцию,
    # исправить отсутствующий хост или добавить «/». Сохраняем без пересборки.
    try:
        parsed = urlsplit(url)
        if (
            not parsed.hostname
            or not parsed.hostname.strip(".")
            or parsed.username is not None
            or "\\" in url
            or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in url)
        ):
            raise ValueError
        AnyHttpUrl(url)
    except ValueError:
        raise Invalid("Укажите полную ссылку, начиная с https:// или http://") from None
    return url


async def set_link(
    s: AsyncSession,
    actor: Actor,
    part_id: int,
    case_id: int,
    item_id: int,
    *,
    url: str,
    revision: int,
) -> SubmissionView:
    ctx = await _load(s, actor, part_id, case_id, write=True)
    item = ctx.item(item_id)
    if item.assignee_id != actor.user_id or actor.user_id not in ctx.roster:
        raise Forbidden("Изменить ссылку может только назначенный ответственный")
    ctx.check_revision(revision)
    url = _link(url)
    if item.url != url:
        item.url = url
        ctx.changed()
        await s.flush()
    return ctx.view()


async def confirm(
    s: AsyncSession, actor: Actor, part_id: int, case_id: int, *, revision: int, now: datetime
) -> SubmissionView:
    ctx = await _load(s, actor, part_id, case_id, write=True, captain=True)
    ctx.check_revision(revision)
    if not ctx.view().can_confirm:
        raise Conflict("Сначала назначьте ответственных и добавьте все ссылки")
    if ctx.submission.confirmed_at is None:
        ctx.submission.confirmed_at = now
        ctx.submission.confirmed_by = actor.user_id
        await s.flush()
    return ctx.view()
