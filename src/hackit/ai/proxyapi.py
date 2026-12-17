"""Claude Haiku через ProxyAPI (официальный anthropic SDK с base_url)."""

from typing import Any

from anthropic import AsyncAnthropic
from pydantic import BaseModel, ValidationError

from hackit.ai.provider import AIError
from hackit.config import Settings

_MAX_TOKENS = 16000


class ProxyApiClaude:
    def __init__(self, settings: Settings, client: Any = None):
        self._model = settings.claude_model
        self._client = client or AsyncAnthropic(
            api_key=settings.proxyapi_key, base_url=settings.proxyapi_base_url
        )

    async def _call(self, method: str, **kwargs: Any) -> Any:
        try:
            msg = await getattr(self._client.messages, method)(
                model=self._model,
                max_tokens=_MAX_TOKENS,
                output_config={"effort": "low"},
                **kwargs,
            )
        except Exception as e:
            raise AIError.from_sdk("Claude", e) from None
        if msg.stop_reason == "refusal":
            raise AIError("Claude: отказ модели (refusal)")
        return msg

    async def text(self, *, system: str, user: str) -> str:
        msg = await self._call(
            "create", system=system, messages=[{"role": "user", "content": user}]
        )
        return "".join(b.text for b in msg.content if getattr(b, "type", "") == "text")

    async def structured(self, *, system: str, user: str, schema: type[BaseModel]) -> BaseModel:
        msg = await self._call(
            "parse",
            system=system,
            messages=[{"role": "user", "content": user}],
            output_format=schema,
        )
        out = getattr(msg, "parsed_output", None)
        if out is None:
            raise AIError("Claude: ответ не разобран по схеме")
        if not isinstance(out, schema):
            try:
                out = schema.model_validate(out)
            except ValidationError as e:
                raise AIError.from_sdk("Claude: невалидный ответ", e) from None
        return out
