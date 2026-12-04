"""Годен ли разобранный анонс для каталога: событие живое, даты свои, это командный хакатон.

Три проверки (аудит Пула 2026-11-01, правила R1, R3, R5):
- `page_problems` — страница hacklist.ru (сырой HTML): плашка «Этот хакатон уже
  завершился», нет кнопки «Участвовать», в ld+json нет `Event.startDate`. У всех
  прошедших/недатированных анонсов hacklist нет ни кнопки, ни даты; у живых есть обе.
- `ungrounded_dates` — ни `starts_on`, ни `ends_on` черновика (день и месяц) не встречаются
  в очищенном тексте страницы: ИИ взял даты не отсюда (соседние карточки каталога, догадка).
  Блоки соседних карточек из текста вырезает `clean` (`RELATED_HEADINGS`).
- `kind_problems` — тип события (`AIDraft.event_type`) не хакатон/соревнование или в нём
  нельзя участвовать командой.

Ленты (`strict`) такие черновики не подают, ручной импорт показывает предупреждения.
"""

import json
import re
from datetime import date

from hackit.domain.registration import is_aggregator
from hackit.domain.types import AIDraft, EventType

_HACKLIST = re.compile(r"^https?://(www\.)?hacklist\.ru/", re.I)
_FINISHED = re.compile(
    r"(этот|данный)\s+(хакатон|ивент|конкурс|чемпионат|дататон|мероприятие|турнир)\s+уже\s+"
    r"(завершил|прош[её]л)",
    re.I,
)
_TAKE_PART = re.compile(r"<a\b[^>]*\bhref=[^>]*>\s*Участвовать\s*</a>", re.I)
_LD_JSON = re.compile(
    r"""<script[^>]*type=["']application/ld\+json["'][^>]*>([\s\S]*?)</script>""", re.I
)

FINISHED = "Страница сообщает, что событие уже завершилось"
NO_TAKE_PART = "На странице нет кнопки «Участвовать»"
NO_START = "В разметке страницы нет даты начала события"
UNGROUNDED = "Даты события не найдены на странице (взяты с соседних карточек или угаданы)"
NOT_TEAMS = "Командного участия нет"
_TYPE_TEXT = {
    EventType.conference: "Это конференция или митап, а не хакатон",
    EventType.course: "Это курс, школа или программа обучения, а не хакатон",
    EventType.report: "Это исследование или статья, а не событие",
    EventType.other: "Это не хакатон и не соревнование",
}
TEAM_TYPES = (EventType.hackathon, EventType.competition)


def _has_start(node: object) -> bool:
    if isinstance(node, list):
        return any(_has_start(x) for x in node)
    if not isinstance(node, dict):
        return False
    kinds = node.get("@type")
    kinds = kinds if isinstance(kinds, list) else [kinds]
    is_event = any(isinstance(k, str) and k.endswith("Event") for k in kinds)
    if is_event and str(node.get("startDate") or "").strip():
        return True
    return any(_has_start(v) for v in node.values() if isinstance(v, list | dict))


def _ld_start(html: str) -> bool:
    for raw in _LD_JSON.findall(html):
        try:
            data = json.loads(raw)
        except ValueError:
            continue
        if _has_start(data):
            return True
    return False


def page_problems(url: str, html: str) -> list[str]:
    """Признаки неживого анонса на странице hacklist.ru; на других сайтах — пусто."""
    if not _HACKLIST.match(url or ""):
        return []
    problems = []
    if _FINISHED.search(html):
        problems.append(FINISHED)
    if not _TAKE_PART.search(html):
        problems.append(NO_TAKE_PART)
    if not _ld_start(html):
        problems.append(NO_START)
    return problems


# основы месяцев — и полные названия, и сокращения («4 ноя», «4 окт.»)
_RU_MONTHS = (
    "янв",
    "фев",
    "мар",
    "апр",
    "ма[йя]",
    "июн",
    "июл",
    "авг",
    "сен",
    "окт",
    "ноя",
    "дек",
)
_EN_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")


def date_in_text(d: date, text: str) -> bool:
    """День и месяц `d` встречаются в тексте: «4 ноября», «4–22 ноября», «с 4 по 22 ноября»,
    «4 ноя», «4.11», «04.11.2026», «2026-11-04», «November 4», «4 Nov»."""
    day, ru, en = d.day, _RU_MONTHS[d.month - 1], _EN_MONTHS[d.month - 1]
    dd = rf"(?<!\d)0?{day}"
    patterns = (
        rf"{dd}(?:-?(?:го|е|ое))?\s*(?:[-–—]\s*\d{{1,2}}\s*)?{ru}",
        rf"{dd}\s+(?:по|и|до)\s+\d{{1,2}}\s+{ru}",
        rf"{dd}[./]0?{d.month}(?:[./]\d{{2,4}})?(?!\d)",
        rf"{d.year}-{d.month:02d}-{day:02d}",
        rf"\b{en}[a-z]*\.?\s+0?{day}(?!\d)",
        rf"{dd}(?:st|nd|rd|th)?\s+{en}",
    )
    return any(re.search(p, text, re.I) for p in patterns)


def _day(value: str | None) -> date | None:
    try:
        return date.fromisoformat((value or "")[:10])
    except ValueError:
        return None


def ungrounded_dates(draft: AIDraft, text: str) -> list[str]:
    """[UNGROUNDED], если ни начало, ни конец черновика не встречаются в тексте страницы.
    Одна найденная дата — достаточно: конец часто выводится («за 7 дней»)."""
    days = [d for d in (_day(draft.starts_on), _day(draft.ends_on)) if d is not None]
    if days and not any(date_in_text(d, text) for d in days):
        return [UNGROUNDED]
    return []


def kind_problems(draft: AIDraft) -> list[str]:
    """Не хакатон/соревнование или участие только одиночное."""
    if draft.event_type not in TEAM_TYPES:
        return [_TYPE_TEXT.get(draft.event_type, _TYPE_TEXT[EventType.other])]
    if not draft.team_participation:
        return [NOT_TEAMS]
    return []


def registration_problems(draft: AIDraft) -> list[str]:
    """Для ручного импорта: ссылка регистрации пустая или на агрегаторе (каталог такой хак
    не опубликует — см. `registration.has_registration`)."""
    url = (draft.registration_url or "").strip()
    if not url:
        return ["На странице не нашлось ссылки на регистрацию"]
    if is_aggregator(url):
        return ["Ссылка на регистрацию ведёт на агрегатор, а не к организатору"]
    return []
