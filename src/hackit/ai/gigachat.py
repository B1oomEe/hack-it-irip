"""GigaChat: текст, структурированный ответ и картинки."""

import asyncio
import base64
import json
import re
from typing import Any

from gigachat import GigaChat
from pydantic import BaseModel, ValidationError

from hackit.ai.provider import AIError
from hackit.config import Settings

_IMG_RE = re.compile(r'<img\s+[^>]*src="([^"]+)"')


def _client(settings: Settings) -> Any:
    kwargs: dict[str, Any] = {
        "credentials": settings.gigachat_credentials,
        "scope": settings.gigachat_scope,
        "model": settings.gigachat_model,
    }
    if settings.gigachat_ca_bundle:
        kwargs["ca_bundle_file"] = settings.gigachat_ca_bundle
        kwargs["verify_ssl_certs"] = True
    return GigaChat(**kwargs)


async def _complete(client: Any, messages: list[dict[str, str]], **extra: Any) -> str:
    try:
        resp = await client.achat({"messages": messages, **extra})
        return resp.choices[0].message.content or ""
    except Exception as e:  # любой сбой SDK/сети
        raise AIError.from_sdk("GigaChat", e) from None


class GigaChatLLM:
    def __init__(self, settings: Settings, client: Any = None):
        self._client = client or _client(settings)
        # В worker ленты и досье делят клиента. Лимит проекта — один запрос.
        self._lock = asyncio.Lock()

    async def _chat(self, messages: list[dict[str, str]], **extra: Any) -> str:
        async with self._lock:
            return await _complete(self._client, messages, **extra)

    async def text(self, *, system: str, user: str) -> str:
        return await self._chat(
            [{"role": "system", "content": system}, {"role": "user", "content": user}],
        )

    async def structured(self, *, system: str, user: str, schema: type[BaseModel]) -> BaseModel:
        sys_full = (
            f"{system}\n\nОтветь ТОЛЬКО валидным JSON без пояснений и markdown, "
            f"строго по JSON-схеме:\n{json.dumps(schema.model_json_schema(), ensure_ascii=False)}"
        )
        messages = [
            {"role": "system", "content": sys_full},
            {"role": "user", "content": user},
        ]
        error: AIError | None = None
        for _ in range(2):
            raw = await self._chat(messages, temperature=0.1)
            try:
                return schema.model_validate_json(_strip_fence(raw))
            except ValidationError as e:
                error = AIError.from_sdk("GigaChat: невалидный JSON", e)
                messages = [
                    *messages,
                    {"role": "assistant", "content": raw},
                    {
                        "role": "user",
                        "content": f"Ответ не прошёл проверку: {e}. Верни исправленный JSON.",
                    },
                ]
        assert error is not None
        raise error


def _strip_fence(raw: str) -> str:
    s = raw.strip()
    m = re.match(r"^```(?:json)?\s*(.*?)\s*```$", s, re.DOTALL)
    return m.group(1) if m else s


class GigaChatImage:
    def __init__(self, settings: Settings, client: Any = None):
        self._client = client or _client(settings)

    async def image(self, prompt: str) -> bytes:
        content = await _complete(
            self._client,
            [
                {"role": "system", "content": "Ты художник. Рисуй изображения по просьбе."},
                {"role": "user", "content": f"Нарисуй: {prompt}"},
            ],
            function_call="auto",
        )
        m = _IMG_RE.search(content)
        if not m:
            raise AIError("GigaChat: в ответе нет изображения")
        try:
            img = await self._client.aget_image(m.group(1))
            return base64.b64decode(img.content)
        except Exception as e:
            raise AIError.from_sdk("GigaChat: не удалось скачать картинку", e) from None
