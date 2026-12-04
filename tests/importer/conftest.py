import pytest

from hackit.importer import netguard


@pytest.fixture(autouse=True)
def public_dns(monkeypatch):
    """Имена резолвятся в публичный адрес; тесты, которым нужно иное, подменяют сами."""

    async def resolve(host: str) -> list[str]:
        return ["93.184.216.34"]

    monkeypatch.setattr(netguard, "_resolve", resolve)
