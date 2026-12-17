"""Экспортирует общую схему для Mini App и только два GET для интеграции."""

import json
from pathlib import Path

import yaml

from hackit.api.app import create_docs_app

OUT = Path(__file__).resolve().parent.parent / "contracts" / "openapi.json"
CATALOG = "/api/integration/v1/hackathons"


def sdo_yaml() -> str:
    api = create_docs_app().openapi()
    paths = {p: {"get": api["paths"][p]["get"]} for p in (CATALOG, CATALOG + "/{id}")}
    schemas = {}

    def collect(node):
        if isinstance(node, dict):
            if "$ref" in node:
                name = node["$ref"].removeprefix("#/components/schemas/")
                if name not in schemas:
                    schemas[name] = api["components"]["schemas"][name]
                    collect(schemas[name])
            for child in node.values():
                collect(child)
        elif isinstance(node, list):
            for child in node:
                collect(child)

    collect(paths)
    contract = {
        "openapi": api["openapi"],
        "info": {
            "title": "ХАК ИТ · публичный каталог хакатонов",
            "version": "1.0.0",
            "description": "Только чтение. Календарные даты без времени, точные сроки в МСК.",
        },
        "paths": paths,
        "components": {"schemas": schemas},
    }
    return yaml.safe_dump(contract, allow_unicode=True, sort_keys=False, width=100)


def main() -> None:
    spec = create_docs_app().openapi()
    OUT.write_text(
        json.dumps(spec, sort_keys=True, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    OUT.with_name("sdo-openapi.yaml").write_bytes(sdo_yaml().encode("utf-8"))


if __name__ == "__main__":
    main()
