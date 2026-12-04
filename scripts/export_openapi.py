"""Пишет contracts/openapi.json (фронтенд генерирует из него клиент)."""

import json
from pathlib import Path

from hackit.api.app import create_docs_app

OUT = Path(__file__).resolve().parent.parent / "contracts" / "openapi.json"


def main() -> None:
    spec = create_docs_app().openapi()
    OUT.write_text(
        json.dumps(spec, sort_keys=True, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    main()
