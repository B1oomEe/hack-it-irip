"""Внутренний интерфейс ИИ (§9): структурированный ответ / текст / картинка.

Реализации (GigaChat, Claude Haiku через ProxyAPI) — Task 14; выбираются `AI_PROVIDER`.
Картинки — только GigaChat. Сбой провайдера любого рода → `AIError`.
"""

from typing import Protocol

from pydantic import BaseModel


class AIError(Exception):
    """Провайдер не ответил или ответил не по схеме."""


class LLM(Protocol):
    async def structured(self, *, system: str, user: str, schema: type[BaseModel]) -> BaseModel:
        """Ответ, разобранный в `schema`."""
        ...

    async def text(self, *, system: str, user: str) -> str: ...


class ImageGen(Protocol):
    async def image(self, prompt: str) -> bytes:
        """PNG/JPEG-байты."""
        ...
