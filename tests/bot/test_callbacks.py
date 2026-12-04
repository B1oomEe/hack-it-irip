import pytest

from hackit.bot.callbacks import Callback, build, parse


@pytest.mark.parametrize(
    "data,expected",
    [
        ("mark:done:5", Callback("mark", "done", 5)),
        ("mark:snooze:12", Callback("mark", "snooze", 12)),
        ("inv:acc:3", Callback("inv", "acc", 3)),
        ("inv:dec:3", Callback("inv", "dec", 3)),
        ("rev:ok:7", Callback("rev", "ok", 7)),
        ("rev:no:7", Callback("rev", "no", 7)),
        ("prop:ok:1", Callback("prop", "ok", 1)),
        ("prop:no:1", Callback("prop", "no", 1)),
        ("ovr:keep:9", Callback("ovr", "keep", 9)),
        ("ovr:take:9", Callback("ovr", "take", 9)),
        ("fwd:part:4", Callback("fwd", "part", 4)),
        ("fwd:kind:link", Callback("fwd", "kind:link", None)),
        ("fwd:kind:note", Callback("fwd", "kind:note", None)),
        ("bind:11", Callback("bind", "", 11)),
        ("take:7:12", Callback("take", "7", 12)),
    ],
)
def test_roundtrip(data, expected):
    cb = parse(data)
    assert cb == expected
    assert build(cb.action, cb.arg, cb.id) == data


@pytest.mark.parametrize("bad", ["", ":", "mark:done:x:"])
def test_parse_rejects_garbage(bad):
    with pytest.raises(ValueError):
        parse(bad)
