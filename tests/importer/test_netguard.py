import httpx
import pytest
import respx

from hackit.ai.fake import FakeLLM
from hackit.domain.types import AIDraft, EventType, HackathonDraft
from hackit.importer import extract as ex
from hackit.importer import netguard, render
from hackit.importer.fetch import ImportFailed, Page, fetch, resolve_redirects
from hackit.importer.netguard import assert_public_url

BAD = [
    "http://127.0.0.1/",
    "http://localhost/",
    "http://localhost./",
    "http://10.0.0.5/x",
    "http://192.168.1.1/",
    "http://172.16.0.1/",
    "http://169.254.169.254/latest/meta-data",
    "http://100.64.0.1/",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://0177.0.0.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[fc00::1]/",
    "http://[fe80::1]/",
    "http://127.0.0.1./",
    "ftp://example.com/",
    "file:///etc/passwd",
]


@pytest.mark.parametrize("url", BAD)
async def test_non_public_refused(url):
    with pytest.raises(ImportFailed):
        await assert_public_url(url)


async def test_public_ok():
    await assert_public_url("https://example.com/x")
    await assert_public_url("http://93.184.216.34/")


async def test_domain_resolving_to_private_refused(monkeypatch):
    async def resolve(host):
        return ["93.184.216.34", "127.0.0.1"]

    monkeypatch.setattr(netguard, "_resolve", resolve)
    with pytest.raises(ImportFailed):
        await assert_public_url("https://evil.example.com/")
    with pytest.raises(ImportFailed):
        await fetch("https://evil.example.com/")


@respx.mock
async def test_redirect_to_private_refused():
    respx.get("https://pub.example.org/a").mock(
        return_value=httpx.Response(302, headers={"location": "http://169.254.169.254/x"})
    )
    internal = respx.get("http://169.254.169.254/x").mock(return_value=httpx.Response(200))
    with pytest.raises(ImportFailed):
        await fetch("https://pub.example.org/a")
    assert not internal.called


@respx.mock
async def test_redirect_loop_limited():
    respx.get("https://pub.example.org/a").mock(
        return_value=httpx.Response(302, headers={"location": "/a"})
    )
    with pytest.raises(ImportFailed):
        await fetch("https://pub.example.org/a")


@respx.mock
async def test_fetch_follows_public_redirect():
    respx.get("https://a.example.org/").mock(
        return_value=httpx.Response(301, headers={"location": "https://b.example.org/p"})
    )
    respx.get("https://b.example.org/p").mock(
        return_value=httpx.Response(200, html="<html>ok</html>")
    )
    page = await fetch("https://a.example.org/")
    assert page.final_url == "https://b.example.org/p" and "ok" in page.html


async def test_fetch_refuses_private_literal():
    with pytest.raises(ImportFailed):
        await fetch("http://127.0.0.1:8080/")


@respx.mock
async def test_resolve_redirects_drops_internal():
    assert await resolve_redirects("http://10.0.0.1/admin") is None
    respx.get("https://short.example.org/1").mock(
        return_value=httpx.Response(302, headers={"location": "http://127.0.0.1/"})
    )
    assert await resolve_redirects("https://short.example.org/1") is None


async def test_keep_real_links_drops_internal_link():
    from hackit.importer.links import keep_real_links

    d = HackathonDraft(
        title="Х", starts_on="2026-11-01", ends_on="2026-11-02", website="http://10.0.0.1/a"
    )
    out = await keep_real_links(d, {"http://10.0.0.1/a"})
    assert out.website == ""


async def test_extract_wraps_fetch_error(monkeypatch):
    async def bad(u):
        raise ImportFailed("нет")

    monkeypatch.setattr(ex, "fetch", bad)
    with pytest.raises(ex.ExtractError):
        await ex.extract("https://x.example.org/", FakeLLM([]))


async def test_extract_wraps_ai_error(monkeypatch):
    async def ok(u):
        return Page(final_url=u, html="<p>1 ноября</p>" + "x" * 10)

    monkeypatch.setattr(ex, "fetch", ok)
    with pytest.raises(ex.ExtractError):
        await ex.extract("https://x.example.org/", FakeLLM([]))  # нет ответа → AIError


async def test_render_failure_falls_back_to_static(monkeypatch):
    async def ok(u):
        return Page(final_url=u, html="<p>Привет</p>")  # дат нет

    async def boom(u):
        raise RuntimeError("chromium")

    async def same(u):
        return u

    from hackit.importer import links

    monkeypatch.setattr(ex, "fetch", ok)
    monkeypatch.setattr(ex, "render", boom)
    monkeypatch.setattr(links, "resolve_redirects", same)
    llm = FakeLLM(
        [
            AIDraft(
                title="Х",
                starts_on="2026-11-01",
                ends_on="2026-11-02",
                event_type=EventType.hackathon,
                team_participation=True,
            )
        ]
    )
    draft = await ex.extract("https://x.example.org/", llm)
    assert draft.title == "Х" and "Привет" in llm.calls[0].user


class _Req:
    def __init__(self, url):
        self.url = url


class _Route:
    def __init__(self):
        self.done = None

    async def continue_(self):
        self.done = "continue"

    async def abort(self):
        self.done = "abort"


async def test_route_handler_blocks_private_and_caches(monkeypatch):
    calls = []
    orig = netguard._resolve

    async def counting(host):
        calls.append(host)
        return await orig(host)

    monkeypatch.setattr(netguard, "_resolve", counting)
    h = render.make_route_handler()
    for url, want in [
        ("https://cdn.example.org/a.js", "continue"),
        ("https://cdn.example.org/b.js", "continue"),
        ("http://169.254.169.254/x", "abort"),
        ("http://localhost:9/x", "abort"),
        ("data:text/plain,hi", "continue"),
    ]:
        r = _Route()
        await h(r, _Req(url))
        assert r.done == want, url
    assert calls == ["cdn.example.org"]


@pytest.mark.parametrize(
    "url", ["http://224.0.0.1/", "http://[64:ff9b::7f00:1]/", "http://[::127.0.0.1]/"]
)
async def test_multicast_nat64_compat_refused(url):
    with pytest.raises(ImportFailed):
        await assert_public_url(url)


async def test_non_public_is_dedicated_class():
    from hackit.importer.errors import NonPublicAddress

    with pytest.raises(NonPublicAddress):
        await assert_public_url("http://127.0.0.1/")


@respx.mock
@pytest.mark.parametrize("loc", ["http://a:x/", "http://[::1/", "http://\x00a/"])
async def test_malformed_location_is_import_failed(loc):
    respx.get("https://pub.example.org/m").mock(
        return_value=httpx.Response(302, headers={"location": loc})
    )
    with pytest.raises(ImportFailed):
        await fetch("https://pub.example.org/m")


async def test_real_resolve_unpacks_getaddrinfo(monkeypatch):
    import asyncio
    import socket

    monkeypatch.undo()  # вернуть настоящий _resolve (conftest его подменяет)

    async def fake_gai(self, host, port, **kw):
        return [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 0)),
            (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("2606:2800::1", 0, 0, 0)),
        ]

    monkeypatch.setattr(asyncio.get_running_loop().__class__, "getaddrinfo", fake_gai)
    assert await netguard._resolve("x.example.org") == ["93.184.216.34", "2606:2800::1"]


class _Ctx:
    def __init__(self):
        self.calls = []

    async def add_init_script(self, script):
        self.calls.append(("init", script))

    async def route(self, pattern, handler):
        self.calls.append(("route", pattern))

    async def route_web_socket(self, pattern, handler):
        self.calls.append(("ws", pattern.pattern, handler))

    def on(self, event, cb):
        self.calls.append(("on", event))
        self.cb = cb


class _WS:
    closed = False

    async def close(self):
        self.closed = True


async def test_install_guards_context_level_and_ws_blocked():
    ctx, main = _Ctx(), object()
    await render.install_guards(ctx, main)
    kinds = [c[0] for c in ctx.calls]
    assert kinds == ["init", "route", "ws", "on"] and ctx.calls[3][1] == "page"
    for name in ("Worker", "SharedWorker", "serviceWorker"):
        assert name in ctx.calls[0][1]
    ws = _WS()
    await ctx.calls[2][2](ws)
    assert ws.closed


async def test_popup_closed_but_main_kept():
    ctx = _Ctx()
    main = type("P", (), {"closed": False})()
    popup_closed = []

    class Popup:
        async def close(self):
            popup_closed.append(1)

    await render.install_guards(ctx, main)
    ctx.cb(Popup())
    import asyncio

    await asyncio.sleep(0)
    assert popup_closed == [1]


@respx.mock
async def test_out_of_range_port_is_import_failed():
    with pytest.raises(ImportFailed):
        await assert_public_url("http://93.184.216.34:99999/")
    respx.get("https://pub.example.org/p").mock(
        return_value=httpx.Response(302, headers={"location": "http://93.184.216.34:99999/"})
    )
    with pytest.raises(ImportFailed):
        await fetch("https://pub.example.org/p")
