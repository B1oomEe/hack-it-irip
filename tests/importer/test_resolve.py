"""Раскрытие ссылок: конечный адрес даже при не-2xx, повтор при сетевой ошибке, прокси для
хостов, до которых с сервера нет соединения (прод 2026-11-01: hackrus.ru — таймаут TCP)."""

from contextlib import asynccontextmanager

import httpx
import pytest

from hackit.importer import fetch as fm


class FakeClient:
    """Отвечает по карте url → Response | исключение; запоминает запросы."""

    def __init__(self, routes: dict):
        self.routes = routes
        self.calls: list[str] = []

    async def get(self, url: str) -> httpx.Response:
        self.calls.append(url)
        r = self.routes.get(url)
        if r is None:
            raise AssertionError(f"неожиданный запрос {url}")
        if isinstance(r, list):
            r = r.pop(0)
        if isinstance(r, Exception):
            raise r
        status, location = r
        headers = {"location": location} if location else {}
        return httpx.Response(status, headers=headers, request=httpx.Request("GET", url))


@pytest.fixture
def clients(monkeypatch):
    state: dict = {"direct": FakeClient({}), "proxy": None}

    @asynccontextmanager
    async def fake_clients(timeout):
        yield state["direct"], state["proxy"]

    monkeypatch.setattr(fm, "_clients", fake_clients)
    monkeypatch.setattr(fm, "RETRY_PAUSE", 0)
    monkeypatch.setattr(fm, "_direct_down", {})
    return state


HR = "https://hackrus.ru/137401"
ORG = "https://hackathon.uriit.ru/2026/"


async def test_final_url_returned_even_for_non_2xx(clients):
    """hackathon.uriit.ru отвечает роботам 447 — ссылка всё равно его, а не агрегатора."""
    clients["direct"] = FakeClient({HR: (301, ORG), ORG: (447, None)})
    assert await fm.resolve_redirects(HR) == ORG


async def test_network_error_retried(clients):
    clients["direct"] = FakeClient(
        {HR: [httpx.ReadTimeout("медленно"), (301, ORG)], ORG: (200, None)}
    )
    assert await fm.resolve_redirects(HR) == ORG
    assert clients["direct"].calls == [HR, HR, ORG]


async def test_unresolvable_returns_input_and_warns(clients, caplog):
    boom = httpx.ConnectTimeout("")
    clients["direct"] = FakeClient({HR: [boom, boom]})
    assert await fm.resolve_redirects(HR) == HR
    assert "не раскрылась" in caplog.text


async def test_connect_failure_goes_through_proxy_and_is_remembered(clients):
    """Как на проде: до hackrus.ru нет TCP, через xray — 301 на сайт организатора."""
    mgimo = "https://challenge.mgimo.ai/?utm_source=hackathonsrus"
    clients["direct"] = FakeClient({HR: httpx.ConnectTimeout(""), mgimo: (200, None)})
    clients["proxy"] = FakeClient({HR: (301, mgimo)})
    assert await fm.resolve_redirects(HR) == mgimo
    assert clients["direct"].calls == [HR, mgimo]  # организатор — снова напрямую
    assert clients["proxy"].calls == [HR]
    # следующий раз хост без прямого соединения — сразу через прокси
    clients["direct"].calls.clear()
    assert await fm.resolve_redirects(HR) == mgimo
    assert clients["direct"].calls == [mgimo]
    assert clients["proxy"].calls == [HR, HR]


async def test_page_fetch_falls_back_to_proxy(clients):
    page = "https://hackrus.ru/page"
    clients["direct"] = FakeClient({page: httpx.ConnectError("нет маршрута")})

    class Proxy(FakeClient):
        async def get(self, url):
            self.calls.append(url)
            return httpx.Response(
                200,
                headers={"content-type": "text/html"},
                text="<p>1 ноября</p>",
                request=httpx.Request("GET", url),
            )

    clients["proxy"] = Proxy({})
    p = await fm.fetch(page)
    assert p.final_url == page and "1 ноября" in p.html


def test_configure_proxy():
    try:
        fm.configure_proxy("  socks5://xray:1080 ")
        assert fm._proxy == "socks5://xray:1080"
        fm.configure_proxy("")
        assert fm._proxy is None
    finally:
        fm.configure_proxy(None)


async def test_real_clients_built_with_proxy():
    """`_clients` с прокси собирает второй клиент (socksio установлен)."""
    try:
        fm.configure_proxy("socks5://127.0.0.1:1")
        async with fm._clients(1.0) as (c, pc):
            assert isinstance(c, httpx.AsyncClient) and isinstance(pc, httpx.AsyncClient)
        fm.configure_proxy(None)
        async with fm._clients(1.0) as (c, pc):
            assert pc is None
    finally:
        fm.configure_proxy(None)
