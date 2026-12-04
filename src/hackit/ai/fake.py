"""Подделки для тестов: отвечают заготовленным по очереди и запоминают вопросы."""

from dataclasses import dataclass

from pydantic import BaseModel

from hackit.ai.provider import AIError


@dataclass(frozen=True)
class LLMCall:
    method: str  # "structured" | "text"
    system: str
    user: str
    schema: type[BaseModel] | None = None


class FakeLLM:
    def __init__(self, responses: list[BaseModel | str] | None = None):
        self.responses: list[BaseModel | str] = list(responses or [])
        self.calls: list[LLMCall] = []

    def _next(self) -> BaseModel | str:
        if not self.responses:
            raise AIError("FakeLLM: нет заготовленного ответа")
        return self.responses.pop(0)

    async def structured(self, *, system: str, user: str, schema: type[BaseModel]) -> BaseModel:
        self.calls.append(LLMCall("structured", system, user, schema))
        r = self._next()
        if not isinstance(r, BaseModel):
            raise AIError("FakeLLM: ожидался BaseModel")
        return r

    async def text(self, *, system: str, user: str) -> str:
        self.calls.append(LLMCall("text", system, user))
        r = self._next()
        if not isinstance(r, str):
            raise AIError("FakeLLM: ожидалась строка")
        return r


class FakeImageGen:
    def __init__(self, png: bytes = b"\x89PNG fake"):
        self.png = png
        self.prompts: list[str] = []

    async def image(self, prompt: str) -> bytes:
        self.prompts.append(prompt)
        return self.png
