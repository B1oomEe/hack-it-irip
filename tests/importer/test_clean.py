import json
from pathlib import Path

import pytest

from hackit.domain.pool import normalize_url
from hackit.importer.clean import clean

PAGES = Path(__file__).parent.parent / "fixtures" / "pages"
EXPECTED = json.loads((PAGES / "expected.json").read_text(encoding="utf-8"))
ALL = sorted(EXPECTED)
SCRIPT_PAGES = sorted(k for k, v in EXPECTED.items() if v["script_rendered"])
STATIC_PAGES = sorted(k for k, v in EXPECTED.items() if not v["script_rendered"])


def _clean(name: str):
    return clean((PAGES / name).read_text(encoding="utf-8"), EXPECTED[name]["url"])


@pytest.mark.parametrize("name", ALL)
def test_clean_extracts_text_and_links_and_og_image(name):
    exp = EXPECTED[name]
    c = _clean(name)
    assert exp["title"] in c.text
    for d in exp["dates"]:
        assert d in c.text
    if exp["registration_url"]:
        assert normalize_url(exp["registration_url"]) in {normalize_url(u) for u, _ in c.links}
    assert c.og_image == exp["og_image"]
    assert "<script" not in c.text and "<div" not in c.text
    assert len(c.text) <= 12_000
    assert len(c.links) <= 25


@pytest.mark.parametrize(
    "name", ["hackathony_rus_gorkycode.html", "hackathony_rus_kod_goroda.html"]
)
def test_clean_cuts_footer_partners(name):
    c = _clean(name)
    low = c.text.lower()
    assert EXPECTED[name]["dates"][0] in c.text  # содержательная часть цела
    for tail in ("хочешь узнавать о новых хакатонах", "наши партнеры", "услуги экосистемы"):
        assert tail not in low
    assert "Хакрус — агентство" not in c.text


@pytest.mark.parametrize("name", SCRIPT_PAGES)
def test_script_page_has_no_dates(name):
    assert _clean(name).has_dates is False


@pytest.mark.parametrize("name", STATIC_PAGES)
def test_static_page_has_dates(name):
    assert _clean(name).has_dates is True
