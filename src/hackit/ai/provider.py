"""Внутренний интерфейс ИИ (§9): структурированный ответ / текст / картинка.

Реализации (GigaChat, Claude Haiku через ProxyAPI) — Task 14; выбираются `AI_PROVIDER`.
Картинки — только GigaChat. Сбой провайдера любого рода → `AIError`.
"""

from typing import Protocol

from pydantic import BaseModel, ValidationError


class AIError(Exception):
    """Провайдер не ответил или ответил не по схеме."""

    kind = "AIError"

    @classmethod
    def from_sdk(cls, operation: str, error: Exception) -> "AIError":
        # str(error) у SDK может содержать URL, заголовки и тело ответа.
        kind = type(error).__name__
        status = getattr(error, "status_code", None)
        if isinstance(status, int):
            kind += f" (HTTP {status})"
        elif isinstance(error, ValidationError) and error.error_count():
            kind += f" ({error.errors(include_input=False)[0]['type']})"
        result = cls(f"{operation}: {kind}")
        result.kind = kind
        return result


class LLM(Protocol):
    async def structured(self, *, system: str, user: str, schema: type[BaseModel]) -> BaseModel:
        """Ответ, разобранный в `schema`."""
        ...

    async def text(self, *, system: str, user: str) -> str: ...


class ImageGen(Protocol):
    async def image(self, prompt: str) -> bytes:
        """PNG/JPEG-байты."""
        ...
