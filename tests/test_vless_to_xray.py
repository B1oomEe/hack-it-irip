import importlib.util
from pathlib import Path

import pytest

_spec = importlib.util.spec_from_file_location(
    "vless_to_xray", Path(__file__).parents[1] / "deploy" / "xray" / "vless_to_xray.py"
)
v2x = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(v2x)

REALITY = (
    "vless://11111111-2222-3333-4444-555555555555@vpn.example.com:5443"
    "?encryption=none&flow=xtls-rprx-vision&type=tcp&security=reality"
    "&sni=www.example.org&fp=firefox&pbk=PUBKEY&sid=abcd#%F0%9F%87%AA%F0%9F%87%AA%20Test"
)


def test_reality_vision_link():
    cfg = v2x.build_config(REALITY)
    inbound = cfg["inbounds"][0]
    assert (inbound["protocol"], inbound["port"], inbound["listen"]) == ("socks", 1080, "0.0.0.0")
    out = cfg["outbounds"][0]
    node = out["settings"]["vnext"][0]
    assert (node["address"], node["port"]) == ("vpn.example.com", 5443)
    assert node["users"][0] == {
        "id": "11111111-2222-3333-4444-555555555555",
        "encryption": "none",
        "flow": "xtls-rprx-vision",
    }
    s = out["streamSettings"]
    assert (s["network"], s["security"]) == ("tcp", "reality")
    assert s["realitySettings"] == {
        "serverName": "www.example.org",
        "fingerprint": "firefox",
        "publicKey": "PUBKEY",
        "shortId": "abcd",
        "spiderX": "",
    }


def test_tls_ws_link():
    link = (
        "vless://u@h.example:443?security=tls&type=ws&path=%2Fws&host=cdn.example&sni=cdn.example"
    )
    s = v2x.build_config(link)["outbounds"][0]["streamSettings"]
    assert s["tlsSettings"]["serverName"] == "cdn.example"
    assert s["wsSettings"] == {"path": "/ws", "headers": {"Host": "cdn.example"}}


@pytest.mark.parametrize(
    "bad", ["https://example.com/sub", "vless://host-without-user:443", "vmess://abc"]
)
def test_rejects_non_vless(bad):
    with pytest.raises(ValueError):
        v2x.build_config(bad)
