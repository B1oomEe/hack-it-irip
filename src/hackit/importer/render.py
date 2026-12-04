"""Отрисовка страницы скриптом (Playwright, headless Chromium) — когда в статике нет дат.

Защита (что именно закрыто): маршрутизация запросов на уровне контекста (покрывает и
всплывающие окна) отсекает не публичные адреса; service workers запрещены; в кадрах страницы
подменён WebSocket (route_web_socket — JS-прослойка, только для кадров); init-скрипт делает
недоступными Worker, SharedWorker и navigator.serviceWorker, чтобы обойти прослойку из
воркера нельзя было; лишние страницы (попапы) закрываются. Прочие каналы (например,
WebRTC) не закрыты. Надёжная альтернатива — охраняемый egress-прокси
(`--proxy-server`); не сделано.
Остаточный риск (принят для функции только из
вайтлиста): окно DNS-rebinding между проверкой и соединением Chromium; расхождение
IDNA2003/2008 при резолве имён — оба требуют подконтрольного атакующему DNS.
"""

import asyncio
import logging
import re
from urllib.parse import urlsplit

from hackit.importer.errors import ImportFailed
from hackit.importer.netguard import assert_public_url

log = logging.getLogger(__name__)


def make_route_handler():
    """Обработчик `page.route`: запросы на не публичные адреса обрываются.
    Вердикт кэшируется по хосту в пределах одного вызова."""
    verdicts: dict[str, bool] = {}

    async def handler(route, request) -> None:
        url = request.url
        scheme = urlsplit(url).scheme
        if scheme in ("data", "blob", "about"):
            await route.continue_()
            return
        host = urlsplit(url).netloc
        ok = verdicts.get(host)
        if ok is None:
            try:
                await assert_public_url(url)
                ok = True
            except ImportFailed:
                ok = False
            verdicts[host] = ok
        if ok:
            await route.continue_()
        else:
            await route.abort()

    return handler


_GUARD_JS = """
(() => {
  const deny = (name) => () => { throw new DOMException(name + ' is disabled', 'SecurityError'); };
  for (const name of ['Worker', 'SharedWorker']) {
    try {
      Object.defineProperty(globalThis, name, {
        value: deny(name), configurable: false, writable: false });
    } catch (e) { globalThis[name] = deny(name); }
  }
  try {
    Object.defineProperty(Navigator.prototype, 'serviceWorker', {
      get: deny('serviceWorker'), configurable: false });
  } catch (e) {}
})();
"""

_tasks: set[asyncio.Task] = set()

# Не больше одного Chromium на процесс: импорт по ссылке (web) и ленты (worker) делят
# общий VPS с другими сервисами; лишние вызовы ждут своей очереди.
_RENDER_LOCK = asyncio.Semaphore(1)


def _close_later(p) -> None:
    async def run() -> None:
        try:
            await p.close()
        except Exception:
            log.debug("popup close failed", exc_info=True)

    t = asyncio.ensure_future(run())
    _tasks.add(t)
    t.add_done_callback(_tasks.discard)


async def _block_ws(ws) -> None:
    await ws.close()


async def install_guards(ctx, main_page=None) -> None:
    """Контекст: все запросы через проверку, WebSocket закрыты, лишние страницы закрываются."""
    await ctx.add_init_script(_GUARD_JS)
    await ctx.route("**/*", make_route_handler())
    await ctx.route_web_socket(re.compile(".*"), _block_ws)

    def on_page(p) -> None:
        if p is not main_page:
            _close_later(p)

    ctx.on("page", on_page)


async def render(url: str) -> str:
    """HTML после отрисовки (ожидание networkidle, таймаут 30 с). Одновременно в процессе —
    только одна отрисовка (`_RENDER_LOCK`)."""
    await assert_public_url(url)
    async with _RENDER_LOCK:
        return await _render(url)


async def _render(url: str) -> str:
    from playwright.async_api import async_playwright

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        try:
            ctx = await browser.new_context(service_workers="block")
            page = await ctx.new_page()
            await install_guards(ctx, page)
            await page.goto(url, wait_until="networkidle", timeout=30_000)
            return await page.content()
        finally:
            await browser.close()
