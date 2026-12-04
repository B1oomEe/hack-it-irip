"""Разбор и сборка callback_data: `action[:arg][:id]`.

Примеры: `mark:done:5` → (mark, done, 5); `bind:11` → (bind, "", 11);
`fwd:kind:link` → (fwd, "kind:link", None). Лимит Telegram — 64 байта.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class Callback:
    action: str
    arg: str = ""
    id: int | None = None


def parse(data: str) -> Callback:
    parts = data.split(":")
    if len(parts) < 1 or any(not p for p in parts):
        raise ValueError(f"Неверные callback_data: {data!r}")
    action, rest = parts[0], parts[1:]
    cb_id: int | None = None
    if rest and rest[-1].isdigit():
        cb_id = int(rest.pop())
    return Callback(action, ":".join(rest), cb_id)


def build(action: str, arg: str = "", id: int | None = None) -> str:
    parts = [action]
    if arg:
        parts.append(arg)
    if id is not None:
        parts.append(str(id))
    data = ":".join(parts)
    if len(data.encode()) > 64:
        raise ValueError("callback_data длиннее 64 байт")
    return data
