"""Однократная инициализация учебной команды без Telegram-идентификаторов и чатов."""

from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from hackit import clock
from hackit.db.models import BaseEvent, Case, Hackathon, Stage, TeamMember, User
from hackit.domain import participation, teams
from hackit.domain.types import Actor, EventKind, HackFormat, HackStatus, PartStatus


async def populate(s: AsyncSession, now: datetime) -> tuple[int, int, int, int]:
    vera, maxim = User(display_name="Вера"), User(display_name="Максим")
    s.add_all([vera, maxim])
    await s.flush()
    captain = Actor(user_id=vera.id, is_superadmin=False)
    team = await teams.create_team(s, captain, "Северный ветер")
    s.add(TeamMember(team_id=team.id, user_id=maxim.id, joined_at=now))

    def day(offset: int, hour: int = 18) -> datetime:
        return clock.to_msk(now).replace(hour=hour, minute=0, second=0, microsecond=0) + timedelta(
            days=offset
        )

    hack = Hackathon(
        title="Город в движении",
        organizer="Лаборатория городской среды",
        description="За три дня придумайте, как сделать поездки по городу удобнее. "
        "Покажите прототип и подготовьте короткую защиту.",
        source_url="https://city.example.invalid/",
        status=HackStatus.pool,
        format=HackFormat.online,
        submitted_by=vera.id,
        team_size="2–5",
        starts_on=day(0).date(),
        ends_on=day(3).date(),
        tags=["Транспорт", "Дизайн"],
    )
    upcoming = Hackathon(
        title="Кампус будущего",
        organizer="Студенческая лаборатория",
        description="Соберите сервис поиска свободных аудиторий. "
        "Учебный хакатон без внешней регистрации.",
        source_url="https://campus.example.invalid/",
        status=HackStatus.pool,
        format=HackFormat.online,
        submitted_by=maxim.id,
        starts_on=day(7).date(),
        ends_on=day(9).date(),
        tags=["Образование"],
    )
    s.add_all([hack, upcoming])
    await s.flush()
    route = Case(
        hackathon_id=hack.id,
        title="Маршрут без барьеров",
        track="Навигация",
        description="Постройте путь до метро без лестниц и высоких бордюров.",
    )
    stops = Case(
        hackathon_id=hack.id,
        title="Умная остановка",
        track="Транспорт",
        sort=1,
        description="Подскажите пассажирам время ожидания и загрузку автобуса.",
    )
    develop = Stage(
        hackathon_id=hack.id, title="Разработка", starts_on=day(0).date(), ends_on=day(2).date()
    )
    pitch = Stage(
        hackathon_id=hack.id, title="Защита", sort=1, starts_on=day(3).date(), ends_on=day(3).date()
    )
    campus = Stage(
        hackathon_id=upcoming.id,
        title="Проектирование",
        starts_on=day(7).date(),
        ends_on=day(9).date(),
    )
    s.add_all(
        [
            route,
            stops,
            develop,
            pitch,
            campus,
            Case(hackathon_id=upcoming.id, title="Карта аудиторий"),
        ]
    )
    await s.flush()
    for i, (stage, title, kind, due) in enumerate(
        [
            (develop, "Сверить состав после регистрации", EventKind.personal, day(1, 10)),
            (develop, "Проверить маршрут на телефоне", EventKind.personal, day(1, 12)),
            (develop, "Собрать прототип и слайды", EventKind.team, day(2)),
            (pitch, "Репетиция выступления", EventKind.personal, day(3, 10)),
            (pitch, "Защита перед жюри", EventKind.milestone, day(3, 15)),
            (campus, "Сверить состав после регистрации", EventKind.personal, day(7, 10)),
            (campus, "Подготовить карту", EventKind.team, day(8)),
        ]
    ):
        s.add(
            BaseEvent(
                hackathon_id=stage.hackathon_id,
                stage_id=stage.id,
                title=title,
                kind=kind,
                due_at=due,
                sort=i,
            )
        )
    await s.flush()
    part = await participation.take(s, captain, team.id, hack.id, now)
    await participation.set_cases(s, captain, part.id, [route.id, stops.id])
    await participation.set_status(s, captain, part.id, PartStatus.participating, now)
    return vera.id, maxim.id, part.id, route.id
