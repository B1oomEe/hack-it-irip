"""Приёмка scripts.sdo_demo --smoke. Не подменяет сетевые ответы браузера."""

from pathlib import Path

import httpx
from playwright.async_api import async_playwright, expect
from sqlalchemy import func, select
from tests.factories import make_user

from hackit import clock
from hackit.db.models import Outbox, User
from hackit.domain import people, pool

API = "/api/integration/v1/hackathons"


async def snapshot(page, file):
    await page.evaluate("document.fonts.ready")
    assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), file
    await page.screenshot(path=file, full_page=True)


async def student(page, name, control, directory):
    await page.goto("/sdo/")
    link = page.get_by_role("link", name=control.title)
    await expect(link).to_be_visible()
    await snapshot(page, directory / f"{name}-catalog.png")
    await page.get_by_role("searchbox").fill("город")
    await page.get_by_role("searchbox").press("Enter")
    await expect(page.get_by_text("Всего: 1")).to_be_visible()
    await link.focus()
    assert await link.evaluate("el => getComputedStyle(el).outlineStyle !== 'none'")
    await link.press("Enter")
    await expect(page.get_by_role("heading", name=control.title)).to_be_visible()
    await page.reload()
    await expect(page.get_by_text("Сайт хакатона")).to_be_visible()
    await snapshot(page, directory / f"{name}-card.png")
    await page.get_by_text("Кейсы", exact=True).press("Enter")
    await expect(page.get_by_text("Доступная среда")).to_be_visible()
    await page.get_by_text("Участие", exact=True).press("Space")
    await expect(page.get_by_role("link", name="Регистрация у организатора")).to_have_attribute(
        "href", control.registration_url
    )
    await page.get_by_role("link", name="К каталогу").click()
    await expect(page.get_by_role("searchbox")).to_have_value("город")
    await link.click()
    example = page.get_by_role("button", name="Учебный пример")
    await example.press("Enter")
    await page.get_by_text("Сбросить пример").click()
    role = page.get_by_role("combobox", name="Роль", exact=True)
    status = page.get_by_role("status")
    await role.select_option("captain")
    await expect(page.get_by_text("Подтвердить готовность")).to_be_disabled()
    await role.select_option("member")
    await page.get_by_text("Добавить ссылку").press("Enter")
    await role.select_option("captain")
    await page.get_by_text("Подтвердить готовность").click()
    await page.get_by_role("checkbox").check()
    await page.reload()
    await example.click()
    await expect(page.get_by_role("checkbox")).to_be_checked()
    await expect(status).to_contain_text("Капитан подтвердил")
    await snapshot(page, directory / f"{name}-training.png")
    await role.select_option("member")
    await page.get_by_text("Заменить ссылку").click()
    await expect(status).to_contain_text("2/2 · Не подтверждено")
    await page.get_by_text("Сбросить пример").click()
    await expect(status).to_contain_text("1/2")
    await page.goto("/sdo/docs/")
    await page.get_by_text("Получить список").click()
    await expect(page.locator("pre")).to_contain_text(control.title)
    await page.get_by_label("ID хакатона").fill(str(control.id))
    await page.get_by_text("Получить карточку").click()
    await expect(page.locator("pre")).to_contain_text(control.description)
    await snapshot(page, directory / f"{name}-docs.png")
    print(name, "каталог, поиск, Enter, карточка, обновление, пример и GET в справке: OK")


async def verify(sm, origin, control, author, publish, directory: Path, server, task):
    directory.mkdir(exist_ok=True, parents=True)
    detail = f"{API}/{control.id}"
    title = control.title
    async with (
        httpx.AsyncClient(base_url=origin, trust_env=False) as http,
        async_playwright() as pw,
    ):
        for path, file in [
            ("/", "index.html"),
            ("/sdo/", "sdo/index.html"),
            ("/sdo/docs/", "sdo/docs/index.html"),
        ]:
            assert (await http.get(path)).content == Path("frontend/dist", file).read_bytes()
        yaml = await http.get("/sdo/docs/openapi.yaml")
        assert yaml.content == Path("contracts/sdo-openapi.yaml").read_bytes()
        assert (await http.get("/api/me")).status_code == 401
        assert (await http.get(API + "/xxx")).status_code == 422
        assert (await http.get(API)).json()["total"] == 0
        assert (await http.get(detail)).status_code == 404
        print(title, "id", control.id, "review → total=0, HTTP 404")
        browser = await pw.chromium.launch()
        context = await browser.new_context(
            base_url=origin, viewport={"width": 1710, "height": 900}
        )
        context.set_default_timeout(6000)
        requests = []
        errors = []
        context.on("request", lambda r: requests.append((r.method, r.url)))
        context.on("weberror", lambda err: errors.append(str(err.error)))
        page = await context.new_page()
        await page.goto("/sdo/")
        await expect(page.get_by_text("Опубликованных хакатонов пока нет")).to_be_visible()
        await snapshot(page, directory / "empty.png")
        await publish(sm, control, author)
        result = (await http.get(API)).raise_for_status().json()
        assert result["items"][0]["title"] == title
        assert (await http.get(detail)).raise_for_status().json()["title"] == title
        print("pool.publish → total=", result["total"], "HTTP 200")
        await page.reload()
        await page.get_by_role("link", name=title).click()
        await expect(page.get_by_role("heading", name=title)).to_be_visible()
        tab = await context.new_page()
        for name, width, height in [("desktop", 1710, 900), ("mobile", 390, 844)]:
            await tab.set_viewport_size({"width": width, "height": height})
            await student(tab, name, control, directory)
        await tab.goto(f"/sdo/#/{control.id}")
        await expect(tab.get_by_role("heading", name=title)).to_be_visible()
        async with sm.begin() as s:
            assert await s.scalar(select(func.count()).select_from(User)) == 1
            # Отдельный модератор в тестовой БД; публичное чтение никого не создало.
            moderator = await make_user(
                s, tg_id=-1, username=None, display_name="Учебный модератор"
            )
            reviewer = await people.actor_for(s, moderator.tg_id, superadmin_tg_id=-1)
            assert reviewer is not None
            await pool.review(s, reviewer, control.id, False, clock.now())
            assert await s.scalar(select(func.count()).select_from(Outbox)) == 0
        assert (await http.get(detail)).status_code == 404
        assert (await http.get(API, params={"q": title})).json()["total"] == 0
        assert (await http.get(API)).json()["total"] == result["total"] - 1
        for card in (page, tab):
            await card.reload()
            await expect(card.get_by_text("Хакатон недоступен")).to_be_visible()
            await expect(card.get_by_text(title)).to_have_count(0)
        await snapshot(page, directory / "withdrawn.png")
        await page.goto("/sdo/")
        await page.reload()
        await expect(page.locator(".results li")).to_have_count(result["total"] - 1)
        await expect(page.get_by_text(title)).to_have_count(0)
        print("pool.review(False) → HTTP 404, total по названию=0, обе вкладки закрыты для чтения")
        assert not errors, errors
        assert all(m == "GET" and u.startswith(origin + "/") for m, u in requests)
        assert all("/api/" not in u or u.startswith(origin + API) for _, u in requests)
        assert not await page.evaluate("Boolean(window.Telegram)")
        await tab.goto("/")
        await expect(
            tab.get_by_text("Мини-апп работает внутри Telegram", exact=False)
        ).to_be_visible()
        print("Корень: Telegram Mini App; YAML совпал, посторонних запросов из СДО нет")
        server.should_exit = True
        await task
        await page.get_by_text("Обновить").click()
        await expect(page.get_by_role("alert")).to_contain_text("Не удалось загрузить каталог")
        await expect(page.get_by_text("Повторить")).to_be_enabled()
        await snapshot(page, directory / "error.png")
        await browser.close()
        print("Пустой каталог и недоступный сервер различаются. Снимки:", directory)
