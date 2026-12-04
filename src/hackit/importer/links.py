"""«Ссылки только реальные» (§9): адреса, которых нет на странице, отбрасываются."""

from hackit.domain.pool import normalize_url
from hackit.domain.types import HackathonDraft
from hackit.importer.fetch import resolve_redirects  # noqa: F401  (тесты патчат links.resolve_redirects)


async def keep_real_links(draft: HackathonDraft, page_links: set[str]) -> HackathonDraft:
    """В `website`, `registration_url`, `links[].url`, `events[].action_url` остаются
    только адреса из `page_links` (сравнение по `normalize_url`): пустые строки / None /
    удаление элемента `links`. Оставшиеся → `resolve_redirects`. Исходный draft не меняется."""
    allowed = {normalize_url(u) for u in page_links}

    async def keep(url: str | None) -> str | None:
        if not url or normalize_url(url) not in allowed:
            return None
        return await resolve_redirects(url)  # None — адрес не публичный

    out = draft.model_copy(deep=True)
    out.website = await keep(out.website) or ""
    out.registration_url = await keep(out.registration_url) or ""
    kept_links = []
    for link in out.links:
        url = await keep(link.url)
        if url:
            link.url = url
            kept_links.append(link)
    out.links = kept_links
    for stage in out.stages:
        for ev in stage.events:
            ev.action_url = await keep(ev.action_url)
    return out
