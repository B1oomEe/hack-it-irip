"""Приёмка на локальных Caddy + API. Никаких route/моков, TMA или заранее заданных cookie."""

import argparse
import re
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import Page, expect, sync_playwright

CAPTAIN = "Капитан"
MEMBER = "Участник"
TEAM = "Северный ветер"
HACK = "Город в движении"
CASE = "Маршрут без барьеров"
EMPTY = "Пока нет материалов"
READY = "Готово к сдаче"
PROTO = "Ссылка на прототип"
SLIDES = "Презентация"
BAD = re.compile("Нет доступа|Откройте из Telegram|Вас нет в списке участников|Сессия устарела")


def button(page, name):
    return page.get_by_role("button", name=name, exact=True)


def link(page, name):
    return page.get_by_role("link", name=re.compile(name)).first


def show(page, text):
    expect(page.get_by_text(text, exact=True).first).to_be_visible(timeout=12000)


def ready(page, n):
    show(page, f"Готово {n} из 2")


def choose(page, role):
    page.get_by_role("button", name=re.compile(role)).click()
    expect(page.get_by_role("navigation", name="Разделы")).to_be_visible(timeout=20000)
    expect(link(page, "Админка")).to_have_count(0)


def enter_case(page, captain=False):
    link(page, "Команды").click()
    link(page, TEAM).click()
    expect(link(page, "Управление командой")).to_have_count(int(captain))
    link(page, HACK).click()
    show(page, CASE)
    expect(link(page, "Управление участием")).to_have_count(int(captain))
    page.get_by_role("button", name=re.compile(CASE)).click()
    show(page, EMPTY)
    expect(button(page, "Добавить материал")).to_have_count(int(captain))


def add(page, title, who):
    button(page, "Добавить материал").click()
    editor = page.get_by_role("dialog", name="Материал", exact=True)
    editor.get_by_role("textbox").fill(title)
    editor.get_by_role("button", name=re.compile("Ответственный")).click()
    page.get_by_role("radio", name=who).click()
    button(editor, "Сохранить").click()
    expect(editor).to_have_count(0)


def save(page, title, sample, slug, *, replace=False, blank=False):
    verb = "Заменить" if replace else "Добавить"
    button(page, f"{verb} ссылку: {title}").click()
    editor = page.get_by_role("dialog", name="Ссылка", exact=True)
    field = editor.get_by_role("textbox")
    if blank:
        field.fill("   ")
        button(editor, "Сохранить").click()
        show(editor, "Добавьте ссылку")
    button(editor, sample).click()
    expect(field).to_have_value(re.compile(f"/demo/examples/{slug}$"))
    button(editor, "Сохранить").click()
    expect(editor).to_have_count(0)
    expect(link(page, f"Открыть: {title}")).to_have_attribute("href", re.compile(f"/{slug}$"))


def open_sample(page, title, heading):
    with page.expect_popup() as popup:
        link(page, f"Открыть: {title}").click()
    show(popup.value, heading)
    if heading == "Слайды Б":
        link(popup.value, "Вернуться в демо").click()
        show(popup.value, "Выберите профиль")
    popup.value.close()


def check_pages(page, home, captain):
    page.goto(home)
    link(page, HACK).click()
    expect(link(page, "В работе у «Северный ветер»")).to_be_visible()
    expect(link(page, "Открыть участие")).to_have_count(int(captain))
    button(page.get_by_role("dialog"), "Назад").click()
    expect(page.get_by_role("dialog")).to_have_count(0)
    with page.expect_response(re.compile("/me/actions")) as actions:
        link(page, "Дела").click()
    assert actions.value.status == 200
    action = "Проверить маршрут на телефоне"
    show(page, action)
    check = page.get_by_label(f"Отметить: {action}")
    with page.expect_response(re.compile(r"/actions/\d+/done$"), timeout=30000) as response:
        if page.evaluate("navigator.maxTouchPoints > 0"):
            check.tap(timeout=25000)
        else:
            check.click(timeout=25000)
    assert response.value.ok
    with page.expect_response(re.compile("/me/calendar")):
        page.get_by_text("Календарь", exact=True).click()
    expect(page.get_by_role("region").get_by_role("link", name=re.compile(HACK))).to_be_visible()
    link(page, "Витрина").click()
    link(page, TEAM).click()
    show(page, "История")
    page.go_back()
    page.get_by_text("Люди", exact=True).click()
    link(page, "Максим").click()
    show(page, "История")
    if captain:
        link(page, "Команды").click()
        link(page, TEAM).click()
        link(page, "Управление командой").click()
        expect(button(page, "Действия: Максим")).to_be_visible()
        page.go_back()
        link(page, HACK).click()
        link(page, "Управление участием").click()
        page.get_by_role("button", name=re.compile("Состав на хак")).click()
        show(page.get_by_role("dialog"), "Максим")
        page.keyboard.press("Escape")
    page.wait_for_load_state("networkidle")


def direct(page: Page, method: str, path: str, status: int, body=None):
    # Проверки отказов отдельно от трафика UI: используются настоящие cookie и ключ
    # текущей вкладки, полученные при ручном выборе, а не тестовая авторизация.
    origin = page.evaluate("location.origin")
    key = page.evaluate("sessionStorage.getItem('demo:profile')")
    r = page.context.request.fetch(
        origin + path, method=method, data=body, headers={"X-Demo-Profile": key, "Origin": origin}
    )
    assert r.status == status and "application/json" in r.headers["content-type"], (path, r.status)
    return r.json()


def switch_with_pending_note(page):
    # Удаление с «Вернуть» обычно ждёт 5 с. При смене профиля оно должно уйти
    # через keepalive от капитана: участник удалить чужую заметку не может.
    button(page, "Назад").click()
    # С прямой ссылки «К кейсу» остаёмся на участии, а не уходим к предыдущему сайту.
    expect(page).to_have_url(re.compile(r"/demo/p/\d+$"))
    button(page, "Добавить заметку").click()
    part = page.url
    text = "Проверить маршрут до субботы"
    page.get_by_role("textbox").fill(text)
    button(page, "Сохранить").click()
    show(page, text)
    button(page, f"Ещё: {text}").click()
    page.get_by_text("Удалить", exact=True).last.click()
    show(page, "Заметка удалена")
    page.get_by_role("button", name=re.compile("Сменить профиль")).click()
    choose(page, MEMBER)
    page.goto(part)
    expect(button(page, "Добавить заметку")).to_be_visible()
    expect(page.get_by_text(text, exact=True)).to_have_count(0)


def run(browser, url, directory, mobile):
    home = url + "/demo/"
    problems = []
    seen = []
    options = dict(
        viewport=dict(width=390, height=844) if mobile else dict(width=1366, height=960),
        has_touch=mobile,
        is_mobile=mobile,
        locale="ru-RU",
    )

    def monitor(response):
        path = urlsplit(response.url).path
        if path.startswith("/demo/api/"):
            if response.status != 204 and "application/json" not in response.headers.get(
                "content-type", ""
            ):
                problems.append(("не JSON", path))
            if response.status >= 400 and not (response.status == 422 and path.endswith("/link")):
                problems.append((response.status, path))
            if "authorization" in response.request.headers:
                problems.append(("Telegram", path))
            seen.append(path)
        elif (
            path.startswith("/api")
            or not response.url.startswith(url + "/")
            or response.status >= 400
        ):
            problems.append((response.status, path))

    def context():
        c = browser.new_context(**options)
        assert not c.cookies()
        c.set_default_timeout(12000)
        c.on("response", monitor)
        c.on("page", lambda p: p.on("pageerror", lambda e: problems.append(str(e))))
        c.on(
            "console",
            lambda msg: problems.append("мигание гейта") if msg.text == "unexpected-gate" else None,
        )
        # Только наблюдение за кратковременным появлением рабочего гейта, включая F5.
        c.add_init_script("""new MutationObserver(records => {
          for (const r of records) for (const n of r.addedNodes) {
            if (n.nodeName === 'SCRIPT' || n.nodeName === 'STYLE') continue
            const denied = /Откройте из Telegram|Вас нет в списке участников|Нет доступа/
            if (denied.test(n.textContent) || /Сессия устарела/.test(n.textContent)) {
              console.warn('unexpected-gate')
            }
          }
        }).observe(document, {subtree:true, childList:true})""")
        return c

    def snap(page, name):
        page.wait_for_load_state("networkidle")
        page.wait_for_timeout(450)  # шторка и шрифты
        assert not BAD.search(page.locator("body").inner_text())
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert not problems, problems
        page.screenshot(path=directory / f"{name}.png")
        print(name, flush=True)

    first = context()
    k = first.new_page()
    k.goto(home.rstrip("/"), wait_until="networkidle")
    show(k, "Выберите профиль")
    assert not seen and k.evaluate("typeof window.Telegram") == "undefined"
    snap(k, "01-profiles")
    choose(k, CAPTAIN)
    show(k, HACK)
    snap(k, "02-pool")
    enter_case(k, True)
    snap(k, "03-empty")
    u = first.new_page()
    u.goto(home)
    choose(u, MEMBER)
    enter_case(u)
    add(k, PROTO, "Вера")
    add(k, SLIDES, "Максим")
    case_url = k.url
    for p in k, u:
        p.reload()
        ready(p, 0)
    assert k.url == case_url
    snap(k, "04-zero")
    expect(u.get_by_role("button", name=re.compile("ответственного"))).to_have_count(0)
    expect(button(u, READY)).to_have_count(0)
    expect(button(u, f"Добавить ссылку: {PROTO}")).to_have_count(0)
    info = direct(k, "GET", "/demo/api/session", 200)
    root = f"/demo/api/participations/{info['part_id']}/cases/{info['case_id']}/submission"
    view = direct(k, "GET", root, 200)
    assert view["total"] == 2
    item = view["items"][0]
    uid = item["assignee"]["id"]
    direct(k, "POST", root + "/items", 409, dict(title=PROTO, assignee_id=uid, revision=2))
    direct(k, "POST", root + "/confirm", 409, dict(revision=2))
    direct(u, "POST", root + "/confirm", 403, dict(revision=2))
    direct(u, "PUT", f"{root}/items/{item['id']}/assignee", 403, dict(assignee_id=uid, revision=2))
    direct(u, "PUT", f"{root}/items/{item['id']}/link", 403, dict(url=home, revision=2))
    direct(k, "GET", "/api/me", 401)
    direct(k, "GET", "/demo/api/admin/users", 404)
    direct(k, "POST", "/api/admin/invite-links", 401, {})
    save(u, SLIDES, "Слайды А", "slides-a", blank=True)
    open_sample(u, SLIDES, "Слайды А")
    save(u, SLIDES, "Слайды Б", "slides-b", replace=True)
    button(k, "Обновить").click()
    ready(k, 1)
    expect(button(k, READY)).to_be_disabled()
    expect(link(k, f"Открыть: {SLIDES}")).to_have_attribute("href", re.compile("/slides-b$"))
    snap(k, "05-one")
    save(k, PROTO, "Прототип", "prototype")
    ready(k, 2)
    if button(k, "Проверить заново").count():
        button(k, "Проверить заново").click()
    open_sample(k, PROTO, "Прототип")
    open_sample(k, SLIDES, "Слайды Б")
    expect(button(k, READY)).to_be_enabled()
    snap(k, "06-two")
    button(k, READY).click()
    expect(button(k, READY)).to_have_count(0)
    for p in k, u:
        p.reload()
        show(p, READY)
    snap(k, "07-confirmed")
    save(u, SLIDES, "Слайды А", "slides-a", replace=True)
    direct(k, "POST", root + "/confirm", 409, dict(revision=5))
    button(k, "Обновить").click()
    show(k, "Проверить заново")
    ready(k, 2)
    expect(button(k, READY)).to_be_disabled()
    snap(k, "08-invalidated")
    button(k, "Проверить заново").click()
    open_sample(k, SLIDES, "Слайды А")
    button(k, READY).click()
    expect(button(k, READY)).to_have_count(0)
    assert direct(u, "GET", root, 200)["confirmed_at"]
    snap(k, "09-reconfirmed")
    button(k, "Назад").click()
    k.get_by_role("button", name=re.compile("Умная остановка")).click()
    show(k, EMPTY)
    button(k, "Назад").click()
    expect(k).to_have_url(re.compile(r"/demo/p/\d+$"))
    # Закрытие обоих кейсов, включая первый после F5, не дублирует участие в истории.
    k.go_back()
    expect(k).to_have_url(re.compile(r"/demo/teams/\d+$"))
    print("Проверка вкладок капитана", flush=True)
    check_pages(k, home, True)
    print("Проверка вкладок участника", flush=True)
    check_pages(u, home, False)
    print("Вкладки проверены", flush=True)
    second = context()
    other = second.new_page()
    other.goto(home)
    choose(other, CAPTAIN)
    link(other, "К кейсу").click()
    show(other, EMPTY)
    direct(other, "GET", root, 404)
    direct(other, "POST", root + "/items", 404, dict(title="Чужой", assignee_id=uid, revision=0))
    add(other, "Другая среда", "Вера")
    k.goto(home)
    link(k, "К кейсу").click()
    show(k, READY)
    button(k, "Назад").click()
    button(k, "Начать заново").click()
    button(k, "Сбросить демо").click()
    show(k, "Выберите профиль")
    show(u, "Выбрать профиль")
    choose(k, CAPTAIN)
    link(k, "К кейсу").click()
    show(k, EMPTY)
    snap(k, "10-reset")
    switch_with_pending_note(k)
    other.reload()
    show(other, "Другая среда")
    button(other, "Назад").click()
    other.get_by_role("button", name=re.compile("Сменить профиль")).click()
    choose(other, MEMBER)
    link(other, "К кейсу").click()
    show(other, "Другая среда")
    expect(button(other, "Добавить материал")).to_have_count(0)
    other.wait_for_timeout(2200)
    assert not problems, problems
    print(f"OK: {len(seen)} запросов UI. Изоляция, запреты и сброс проверены.", flush=True)
    second.close()
    first.close()


def recovery(browser, origin):
    # Потеря связи и cookie в самостоятельном контексте — ожидаемые ошибки отдельно
    # от мониторинга штатного прогона. Серверные ответы и заголовки не подменяем.
    c = browser.new_context()
    page = c.new_page()
    page.set_default_timeout(12000)
    calls = []
    page.on("request", lambda r: calls.append(urlsplit(r.url).path))
    page.goto(origin + "/demo/my", wait_until="networkidle")
    c.set_offline(True)
    page.get_by_role("button", name=re.compile(MEMBER)).click()
    expect(page.get_by_role("alert")).to_contain_text("недоступно")
    c.set_offline(False)
    choose(page, MEMBER)
    show(page, "Проверить маршрут на телефоне")
    c.clear_cookies()
    page.reload()
    show(page, "Выбрать профиль")
    assert not BAD.search(page.locator("body").inner_text())
    button(page, "Выбрать профиль").click()
    choose(page, CAPTAIN)
    show(page, HACK)
    # Здесь сессия пропадает уже после монтирования защищённых экранов, без F5.
    c.clear_cookies()
    link(page, "Команды").click()
    show(page, "Выбрать профиль")
    assert not BAD.search(page.locator("body").inner_text())
    assert not any(path.startswith("/api") for path in calls)
    c.close()
    print("OK: глубокая ссылка, потеря сети и сессии, вход заново", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:14173")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--browser", choices=["chromium", "webkit"], default="chromium")
    parser.add_argument("--mobile", action="store_true")
    args = parser.parse_args()
    if urlsplit(args.url).hostname not in {"localhost", "127.0.0.1"}:
        parser.error("Нужен локальный сервер")
    with sync_playwright() as pw:
        browser = getattr(pw, args.browser).launch()
        try:
            run(browser, args.url.rstrip("/"), args.output, args.mobile)
            recovery(browser, args.url.rstrip("/"))
        finally:
            browser.close()


if __name__ == "__main__":
    main()
