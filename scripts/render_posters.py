"""Снимает постеры 3D-объектов Mini App в frontend/public/3d/<kind>.png.

Нужен запущенный dev-сервер фронтенда (`npm run dev` в frontend/):

    uv run python scripts/render_posters.py --url http://localhost:5173 [--only stopwatch]

Для каждого kind открывает poster.html?kind=<kind> в headless Chromium (device_scale_factor=2),
ждёт body[data-ready="1"] и снимает канвас с прозрачным фоном (360×360 CSS px → 720×720 PNG).
"""

import argparse
import asyncio
from pathlib import Path

from playwright.async_api import async_playwright

KINDS = ("stopwatch", "medal-1", "medal-2", "medal-3")
OUT = Path(__file__).resolve().parent.parent / "frontend" / "public" / "3d"

# Headless Chromium без GPU рисует WebGL программно (SwiftShader) — разрешаем это явно.
CHROMIUM_ARGS = ["--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"]


async def render(url: str, kinds: list[str], channel: str | None) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(args=CHROMIUM_ARGS, channel=channel)
        try:
            context = await browser.new_context(
                device_scale_factor=2, viewport={"width": 360, "height": 360}
            )
            page = await context.new_page()
            page.on("console", lambda m: print(f"  [{m.type}] {m.text}"))
            for kind in kinds:
                await page.goto(f"{url.rstrip('/')}/poster.html?kind={kind}")
                await page.wait_for_selector(
                    "body[data-ready='1'], body[data-error]", state="attached", timeout=30_000
                )
                error = await page.evaluate("document.body.dataset.error ?? null")
                if error:
                    raise RuntimeError(f"{kind}: {error}")
                target = OUT / f"{kind}.png"
                await page.locator("#stage").screenshot(path=str(target), omit_background=True)
                print(f"{kind} -> {target}")
        finally:
            await browser.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default="http://localhost:5173", help="адрес dev-сервера")
    parser.add_argument("--only", choices=KINDS, action="append", help="снять только этот kind")
    parser.add_argument(
        "--channel", help="системный браузер вместо скачанного Chromium (например, chrome)"
    )
    args = parser.parse_args()
    asyncio.run(render(args.url, args.only or list(KINDS), args.channel))


if __name__ == "__main__":
    main()
