"""Сборка LLM и генератора картинок по настройкам."""

from hackit.ai.gigachat import GigaChatImage, GigaChatLLM
from hackit.ai.provider import LLM, ImageGen
from hackit.ai.proxyapi import ProxyApiClaude
from hackit.config import Settings


def make_llm(settings: Settings) -> LLM:
    if settings.ai_provider == "proxyapi":
        return ProxyApiClaude(settings)
    return GigaChatLLM(settings)


def make_image(settings: Settings) -> ImageGen:
    return GigaChatImage(settings)
