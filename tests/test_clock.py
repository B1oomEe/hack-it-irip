from datetime import datetime

import pytest

from hackit.clock import MSK, is_quiet, now, parse_local, to_msk


def test_parse_local_date_only_is_2359_msk():
    assert to_msk(parse_local("2026-11-10")) == datetime(2026, 11, 10, 23, 59, tzinfo=MSK)


def test_parse_local_datetime():
    assert to_msk(parse_local("2026-11-10T15:00")) == datetime(2026, 11, 10, 15, 0, tzinfo=MSK)


def test_now_is_aware():
    assert now().tzinfo is not None


@pytest.mark.parametrize(
    "hh,mm,quiet", [(22, 59, False), (23, 0, True), (3, 0, True), (8, 59, True), (9, 0, False)]
)
def test_is_quiet_boundaries(hh, mm, quiet):
    assert is_quiet(datetime(2026, 11, 1, hh, mm, tzinfo=MSK)) is quiet


def test_parse_local_converts_aware_input_to_msk():
    from datetime import UTC, datetime

    from hackit.clock import MSK, parse_local

    for raw in ("2026-11-12T09:00Z", "2026-11-12T09:00+00:00"):
        dt = parse_local(raw)
        assert dt == datetime(2026, 11, 12, 9, 0, tzinfo=UTC)
        assert dt.tzinfo == MSK and dt.hour == 12
    assert parse_local("2026-11-12T09:00") == datetime(2026, 11, 12, 9, 0, tzinfo=MSK)


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("2026‑11‑08T00:00", datetime(2026, 11, 8, 0, 0, tzinfo=MSK)),  # неразрывный дефис
        ("2026–11–08", datetime(2026, 11, 8, 23, 59, tzinfo=MSK)),  # en dash, только дата
        ("2026-11-08 15:30", datetime(2026, 11, 8, 15, 30, tzinfo=MSK)),  # пробел вместо T
        ("  2026-11-08T15:30:00  ", datetime(2026, 11, 8, 15, 30, tzinfo=MSK)),
        ("２０２６-１１-０８", datetime(2026, 11, 8, 23, 59, tzinfo=MSK)),  # полноширинные цифры
    ],
)
def test_parse_local_normalizes_llm_quirks(raw, expected):
    assert parse_local(raw) == expected


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("2026‑11‑08T00:00:00", "2026-11-08T00:00"),
        ("2026-11-08 15:30", "2026-11-08T15:30"),
        ("2026-11-08T12:00:00Z", "2026-11-08T15:00"),  # UTC -> МСК
        ("2026–11–08", "2026-11-08"),
        ("послезавтра", "послезавтра"),
    ],
)
def test_canonical_date_str(raw, expected):
    from hackit.clock import canonical_date_str

    assert canonical_date_str(raw) == expected
