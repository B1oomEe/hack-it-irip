import asyncio
import base64
import json
import os
import traceback
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from gigachat.exceptions import RateLimitError
from pydantic import BaseModel, ValidationError

from hackit.ai.factory import make_image, make_llm
from hackit.ai.gigachat import GigaChatImage, GigaChatLLM
from hackit.ai.provider import AIError
from hackit.ai.proxyapi import ProxyApiClaude
from hackit.config import Settings
from hackit.domain.types import AIDraft, BriefAI, HackathonDraft

_REQ = dict(
    bot_token="t",
    webhook_secret="w",
    public_base_url="http://x",
    database_url="d",
    superadmin_tg_id=1,
    bot_username="b",
)


class Out(BaseModel):
    title: str


def _s(**kw) -> Settings:
    return Settings(_env_file=None, **_REQ, **kw)


def _giga_resp(content: str):
    return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))])


def test_factory_selects_provider():
    assert isinstance(make_llm(_s(ai_provider="gigachat")), GigaChatLLM)
    p = make_llm(_s(ai_provider="proxyapi", proxyapi_key="k"))
    assert isinstance(p, ProxyApiClaude)
    assert isinstance(make_image(_s(ai_provider="proxyapi")), GigaChatImage)


async def test_gigachat_structured_retries_once_on_bad_json():
    client = MagicMock()
    client.achat = AsyncMock(side_effect=[_giga_resp("не json"), _giga_resp('{"title": "ok"}')])
    llm = GigaChatLLM(_s(), client=client)
    assert await llm.structured(system="s", user="u", schema=Out) == Out(title="ok")
    assert client.achat.await_count == 2


async def test_gigachat_structured_fails_after_retry():
    client = MagicMock()
    client.achat = AsyncMock(return_value=_giga_resp("bad"))
    with pytest.raises(AIError):
        await GigaChatLLM(_s(), client=client).structured(system="s", user="u", schema=Out)
    assert client.achat.await_count == 2


async def test_gigachat_image_downloads_file():
    client = MagicMock()
    client.achat = AsyncMock(return_value=_giga_resp('Вот: <img src="abc-123" fuse="true"/>'))
    client.aget_image = AsyncMock(return_value=SimpleNamespace(content=base64.b64encode(b"PNG")))
    assert await GigaChatImage(_s(), client=client).image("кот") == b"PNG"
    client.aget_image.assert_awaited_once_with("abc-123")


async def test_gigachat_image_without_img_raises():
    client = MagicMock()
    client.achat = AsyncMock(return_value=_giga_resp("не могу"))
    with pytest.raises(AIError):
        await GigaChatImage(_s(), client=client).image("кот")


async def test_proxyapi_refusal_raises():
    client = MagicMock()
    client.messages.parse = AsyncMock(return_value=SimpleNamespace(stop_reason="refusal"))
    with pytest.raises(AIError):
        await ProxyApiClaude(_s(), client=client).structured(system="s", user="u", schema=Out)


async def test_proxyapi_structured_returns_parsed_output():
    client = MagicMock()
    client.messages.parse = AsyncMock(
        return_value=SimpleNamespace(stop_reason="end_turn", parsed_output=Out(title="x"))
    )
    r = await ProxyApiClaude(_s(), client=client).structured(system="s", user="u", schema=Out)
    assert r == Out(title="x")
    kw = client.messages.parse.await_args.kwargs
    assert kw["model"] == "claude-haiku-5-5"
    assert kw["output_config"] == {"effort": "low"}
    assert kw["output_format"] is Out


async def test_proxyapi_text_and_sdk_error():
    client = MagicMock()
    client.messages.create = AsyncMock(
        return_value=SimpleNamespace(
            stop_reason="end_turn", content=[SimpleNamespace(type="text", text="привет")]
        )
    )
    p = ProxyApiClaude(_s(), client=client)
    assert await p.text(system="s", user="u") == "привет"
    client.messages.create = AsyncMock(side_effect=RuntimeError("boom"))
    with pytest.raises(AIError):
        await p.text(system="s", user="u")


@pytest.mark.skipif(not os.getenv("GIGACHAT_CREDENTIALS"), reason="нет ключей GigaChat")
async def test_live_extract_smoke():
    llm = make_llm(
        Settings(
            _env_file=None,
            **_REQ,
            gigachat_credentials=os.environ["GIGACHAT_CREDENTIALS"],
        )
    )
    r = await llm.structured(system="Извлеки название.", user="Хакатон «Весна»", schema=Out)
    assert r.title


_ANNOUNCEMENT = {
    "title": "Хакатон",
    "starts_on": "2026-12-20",
    "ends_on": "2026-12-21",
    "event_type": "hackathon",
    "team_participation": True,
}


@pytest.mark.parametrize("team_size", [None, "3–5"])
async def test_null_optional_ai_text_needs_no_second_request(team_size):
    data = {
        **_ANNOUNCEMENT,
        "prize": None,
        "team_size": team_size,
        "cases": [{"title": "Кейс", "prize": None}],
    }
    client = SimpleNamespace(achat=AsyncMock(return_value=_giga_resp(json.dumps(data))))
    draft = await GigaChatLLM(_s(), client).structured(system="s", user="u", schema=AIDraft)
    assert (draft.prize, draft.team_size) == ("", team_size or "")
    assert draft.cases[0].prize is None
    assert client.achat.await_count == 1


@pytest.mark.parametrize(
    "bad",
    [
        {"prize": 0},
        {"team_size": False},
        {"team_size": []},
        {"title": None},
        {"starts_on": None},
        {"ends_on": None},
        {"cases": [{"title": "Кейс", "prize": 0}]},
    ],
)
def test_ai_draft_keeps_validation(bad):
    with pytest.raises(ValidationError):
        AIDraft.model_validate({**_ANNOUNCEMENT, **bad})


@pytest.mark.parametrize("field", ["prize", "team_size"])
def test_form_still_rejects_null_text(field):
    with pytest.raises(ValidationError):
        HackathonDraft.model_validate({**_ANNOUNCEMENT, field: None})


async def test_shared_gigachat_serializes_feed_and_brief():
    busy = False

    async def chat(payload):
        nonlocal busy
        if busy:
            raise RateLimitError("https://example.org", 429, b"busy", None)
        busy = True
        try:
            await asyncio.sleep(0)  # вторая задача успевает запросить модель
            if payload["messages"][-1]["content"] == "лента":
                return _giga_resp(json.dumps(_ANNOUNCEMENT))
            return _giga_resp(
                '{"summary":"Хак","audience":"Всем","verdict":"maybe","verdict_reason":"Идея"}'
            )
        finally:
            busy = False

    llm = GigaChatLLM(_s(), SimpleNamespace(achat=chat))
    draft, brief = await asyncio.gather(
        llm.structured(system="s", user="лента", schema=AIDraft),
        llm.structured(system="s", user="досье", schema=BriefAI),
    )
    assert draft.title == "Хакатон" and brief.verdict == "maybe"


@pytest.mark.parametrize("stage", ["chat", "json", "download", "proxy", "proxy_json"])
async def test_provider_error_does_not_expose_input_or_sdk_details(stage):
    marker = "PRIVATE_FIXTURE"
    client = MagicMock()
    error = httpx.ConnectError(marker)
    client.achat = AsyncMock(side_effect=error)
    with pytest.raises(AIError) as caught:
        if stage == "chat":
            await GigaChatLLM(_s(), client).text(system="s", user="u")
        elif stage == "json":
            client.achat = AsyncMock(return_value=_giga_resp(marker))
            await GigaChatLLM(_s(), client).structured(system="s", user="u", schema=Out)
        elif stage == "download":
            client.achat = AsyncMock(return_value=_giga_resp('<img src="file"/>'))
            client.aget_image = AsyncMock(side_effect=error)
            await GigaChatImage(_s(), client).image("тема")
        elif stage == "proxy":
            client.messages.create = AsyncMock(side_effect=error)
            await ProxyApiClaude(_s(), client).text(system="s", user="u")
        else:
            msg = SimpleNamespace(stop_reason="end_turn", parsed_output={"title": [marker]})
            client.messages.parse = AsyncMock(return_value=msg)
            await ProxyApiClaude(_s(), client).structured(system="s", user="u", schema=Out)
    assert marker not in "".join(traceback.format_exception(caught.value))
    if stage in ("chat", "download", "proxy"):
        assert "ConnectError" in str(caught.value)
