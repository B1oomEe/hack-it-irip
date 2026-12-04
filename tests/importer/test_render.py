"""Отрисовка Playwright — по одной странице за раз на процесс (общий VPS, 2 vCPU)."""

import asyncio

from hackit.importer import render as render_mod


async def test_render_runs_one_browser_at_a_time(monkeypatch):
    active = peak = 0

    async def fake_render(url: str) -> str:
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.01)
        active -= 1
        return f"<html>{url}</html>"

    async def public(url: str) -> None:
        return None

    monkeypatch.setattr(render_mod, "assert_public_url", public)
    monkeypatch.setattr(render_mod, "_render", fake_render)
    out = await asyncio.gather(*(render_mod.render(f"https://x.ru/{i}") for i in range(3)))
    assert out == [f"<html>https://x.ru/{i}</html>" for i in range(3)]
    assert peak == 1
