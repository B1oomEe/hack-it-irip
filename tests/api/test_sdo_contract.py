"""Проверяем артефакт потребителя, а не только функцию экспорта."""

import json
from pathlib import Path

import yaml

from hackit.api.app import create_docs_app
from hackit.domain.sdo_catalog import SdoDetail, SdoPage

CONTRACT = Path(__file__).resolve().parents[2] / "contracts" / "sdo-openapi.yaml"
ROOT = "/api/integration/v1/hackathons"


def test_sdo_contract():
    contract = yaml.safe_load(CONTRACT.read_text(encoding="utf-8"))
    actual = create_docs_app().openapi()
    assert contract["openapi"] == actual["openapi"] == "3.1.0"
    assert set(contract["paths"]) == {ROOT, ROOT + "/{id}"}
    for path, methods in contract["paths"].items():
        assert set(methods) == {"get"}
        assert methods == actual["paths"][path]
        responses = methods["get"]["responses"]
        assert set(responses) == ({"200", "422"} if path == ROOT else {"200", "404", "422"})
        model = SdoPage if path == ROOT else SdoDetail
        model.model_validate(responses["200"]["content"]["application/json"]["example"])
    id_schema = contract["paths"][ROOT + "/{id}"]["get"]["parameters"][0]["schema"]
    assert (id_schema["minimum"], id_schema["maximum"]) == (1, 2147483647)
    schemas = contract["components"]["schemas"]
    used = set()

    def visit(node):
        if isinstance(node, dict):
            if "$ref" in node:
                prefix, name = node["$ref"].rsplit("/", 1)
                assert prefix == "#/components/schemas"
                assert schemas[name] == actual["components"]["schemas"][name]
                if name not in used:
                    used.add(name)
                    visit(schemas[name])
            for value in node.values():
                visit(value)
        elif isinstance(node, list):
            for value in node:
                visit(value)

    visit(contract["paths"])
    assert set(schemas) == used
    text = json.dumps(contract)
    for field in ("Actor", "submitted_by", "tg_id", "reviewed_by", "source_url", "ReviewBrief"):
        assert field not in text


def test_sdo_yaml_up_to_date():
    from scripts.export_openapi import sdo_yaml

    assert CONTRACT.read_bytes() == sdo_yaml().encode("utf-8")
