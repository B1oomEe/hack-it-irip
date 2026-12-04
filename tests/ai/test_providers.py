import base64
import os
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from pydantic import BaseModel

from hackit.ai.factory import make_image, make_llm
from hackit.ai.gigachat import GigaChatImage, GigaChatLLM
from hackit.ai.provider import AIError
from hackit.ai.proxyapi import ProxyApiClaude
from hackit.config import Settings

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
