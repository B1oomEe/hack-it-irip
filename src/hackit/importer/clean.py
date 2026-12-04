"""Чистка HTML до текста (порт `htmlToText`/`collectLinks`/`cutBoilerplate`).

- убрать комментарии, script/style/noscript/svg/template/select; блочные теги → переводы строк;
  декодировать сущности; схлопнуть повторяющиеся строки; обрезать до 12 000 знаков;
- в начало — «Заголовок: …» и «Краткое описание: …» из og:title/og:description/meta;
- хвост после анонса режется по первому обороту из BOILERPLATE, стоящему после
  первых 400 знаков;
- блоки соседних карточек каталога («Похожие хакатоны», «Актуальные хакатоны по теме» —
  `RELATED_HEADINGS`) отрезаются вместе со всем, что ниже, ещё в HTML — и из текста, и из
  ссылок: в них чужие даты и страницы, ИИ брал их за даты этого хакатона;
- ссылки: <a href> (абсолютные по `base_url`, без фрагмента, vk.com/away.php → `to`),
  без соцсетей/мессенджеров и самой страницы; чужие домены вперёд; не более 25;
- `has_dates`: в тексте есть хотя бы одна дата (`19 ноября`, `01.11.2026`, `2026-11-01`).
"""

import re
from dataclasses import dataclass, field
from urllib.parse import parse_qs, urldefrag, urljoin, urlsplit, urlunsplit

BOILERPLATE = [
    "хочешь узнавать о новых хакатонах",
    "подписывайся на наши социальные сети",
    "наши партнеры",
    "наши партнёры",
    "услуги экосистемы",
    "подписаться на рассылку",
]
KEEP_AT_LEAST = 400
# Заголовки блоков соседних карточек (hacklist.ru): элемент, чей текст целиком — один из них
RELATED_HEADINGS = [
    "актуальные хакатоны по теме",
    "похожие хакатоны",
    "другие хакатоны",
    "не пропустите следующий хакатон",
]
MAX_TEXT = 12_000
MAX_LINKS = 25


@dataclass(frozen=True)
class Cleaned:
    text: str
    links: list[tuple[str, str]] = field(default_factory=list)  # (url, label)
    og_image: str | None = None
    has_dates: bool = False


_ENTITIES = {
    "nbsp": " ", "amp": "&", "lt": "<", "gt": ">", "quot": '"', "apos": "'", "laquo": "«",
    "raquo": "»", "mdash": "—", "ndash": "–", "hellip": "…", "bull": "•", "middot": "·",
    "times": "×", "deg": "°", "rsquo": "’", "lsquo": "‘", "ldquo": "“", "rdquo": "”",
    "rarr": "→", "euro": "€",
}  # fmt: skip
_ENTITY_RE = re.compile(r"&(#x?[0-9a-f]+|[a-z]+);", re.I)
_SOCIAL = re.compile(
    r"(^|\.)(t\.me|telegram\.me|vk\.com|vkvideo\.ru|dzen\.ru|max\.ru|habr\.com|"
    r"youtube\.com|instagram\.com)$",
    re.I,
)
_HAS_DATE = re.compile(
    r"\d{1,2}\s*(январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр"
    r"|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)"
    r"|\d{1,2}[./]\d{1,2}[./]\d{2,4}|\d{4}-\d{2}-\d{2}",
    re.I,
)
_DROP = re.compile(r"<(script|style|noscript|svg|template|select)\b[\s\S]*?</\1>", re.I)
_BLOCK_END = re.compile(
    r"</(p|div|li|tr|h[1-6]|section|article|header|footer|figure|blockquote)>", re.I
)
_A = re.compile(r"""<a\b[^>]*?href=["']([^"']+)["'][^>]*>([\s\S]*?)</a>""", re.I)


def _decode(text: str) -> str:
    def rep(m: re.Match[str]) -> str:
        body = m.group(1)
        if body[0] == "#":
            try:
                code = int(body[2:], 16) if body[1] in "xX" else int(body[1:])
                return chr(code) if code > 0 else m.group(0)
            except (ValueError, OverflowError):
                return m.group(0)
        return _ENTITIES.get(body.lower(), m.group(0))

    return _ENTITY_RE.sub(rep, text)


def _strip_tags(html: str) -> str:
    return re.sub(r"\s+", " ", _decode(re.sub(r"<[^>]*>", " ", html))).strip()


def _cut_boilerplate(text: str) -> str:
    low = text.lower()
    cut = len(text)
    for marker in BOILERPLATE:
        at = low.find(marker)
        if KEEP_AT_LEAST < at < cut:
            cut = at
    return text[:cut].rstrip()


_RELATED = re.compile(
    r">\s*(?:" + "|".join(re.escape(h) for h in RELATED_HEADINGS) + r")\s*<", re.I
)


def _cut_related(html: str) -> str:
    """HTML до первого заголовка блока соседних карточек (`RELATED_HEADINGS`), перед которым
    уже не меньше `KEEP_AT_LEAST` знаков текста: такой же пункт меню в шапке страницы
    («Другие хакатоны») не отрезает весь анонс."""
    for m in _RELATED.finditer(html):
        head = html[: m.start() + 1]
        if len(_strip_tags(_DROP.sub(" ", head))) >= KEEP_AT_LEAST:
            return head
    return html


def _html_to_text(html: str) -> str:
    body = re.sub(r"<!--[\s\S]*?-->", " ", html)
    body = _DROP.sub(" ", body)
    body = re.sub(r"<br\s*/?>", "\n", body, flags=re.I)
    body = _BLOCK_END.sub("\n", body)
    seen: set[str] = set()
    lines: list[str] = []
    for raw in _decode(re.sub(r"<[^>]*>", " ", body)).split("\n"):
        line = re.sub(r"[ \t ]+", " ", raw).strip()
        if not line or line in seen:
            continue
        seen.add(line)
        lines.append(line)
    return _cut_boilerplate("\n".join(lines))[:MAX_TEXT]


def _meta(html: str, attr: str, value: str) -> str:
    for tag in re.findall(r"<meta\b[^>]*>", html, flags=re.I):
        if re.search(rf"""{attr}=["']{re.escape(value)}["']""", tag, re.I):
            m = re.search(r"""content=["']([^"']*)["']""", tag, re.I)
            if m:
                return _decode(m.group(1)).strip()
    return ""


def _meta_summary(html: str) -> str:
    t = re.search(r"<title[^>]*>([\s\S]*?)</title>", html, re.I)
    title = _meta(html, "property", "og:title") or _strip_tags(t.group(1) if t else "")
    descr = _meta(html, "property", "og:description") or _meta(html, "name", "description")
    return "\n".join(
        x for x in (title and f"Заголовок: {title}", descr and f"Краткое описание: {descr}") if x
    )


def _collect_links(html: str, base: str) -> list[tuple[str, str]]:
    found: dict[str, str] = {}
    base_host = urlsplit(base).hostname
    base_clean = urldefrag(base)[0]
    for m in _A.finditer(html):
        try:
            url = urlsplit(urljoin(base, _decode(m.group(1)).strip()))
            host = url.hostname or ""
        except ValueError:
            continue
        if url.scheme not in ("http", "https") or not host:
            continue
        if host.endswith("vk.com") and url.path == "/away.php":
            to = parse_qs(url.query).get("to", [""])[0]
            try:
                url = urlsplit(to)
                host = url.hostname or ""
            except ValueError:
                continue
            if url.scheme not in ("http", "https") or not host:
                continue
        href = urlunsplit(url._replace(fragment=""))
        if href in (base, base_clean) or _SOCIAL.search(host):
            continue
        label = _strip_tags(m.group(2))[:120]
        kept = found.get(href)
        if kept is None or (not kept and label):
            found[href] = label
    items = list(found.items())
    items.sort(key=lambda kv: urlsplit(kv[0]).hostname == base_host)  # stable: чужие вперёд
    return items[:MAX_LINKS]


def clean(html: str, base_url: str) -> Cleaned:
    html = _cut_related(html)
    body = _html_to_text(html)
    summary = _meta_summary(html)
    text = f"{summary}\n{body}" if summary else body
    og = _meta(html, "property", "og:image") or None
    if og:
        og = urljoin(base_url, og)
    return Cleaned(
        text=text[:MAX_TEXT],
        links=_collect_links(html, base_url),
        og_image=og,
        has_dates=bool(_HAS_DATE.search(text)),
    )
