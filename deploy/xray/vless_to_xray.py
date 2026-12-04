"""Ссылка vless://… → конфиг xray-клиента с SOCKS5-входом для бота.

Запуск: python3 deploy/xray/vless_to_xray.py <файл со ссылкой> <куда писать config.json>
Только стандартная библиотека — скрипт выполняется на сервере без venv.
"""

import json
import sys
import urllib.parse as up

SOCKS_PORT = 1080


def build_config(link: str) -> dict:
    p = up.urlsplit(link.strip())
    if p.scheme != "vless" or not p.username or not p.hostname or not p.port:
        raise ValueError("нужна ссылка вида vless://<uuid>@<host>:<port>?…")
    q = dict(up.parse_qsl(p.query))
    network = q.get("type", "tcp")
    security = q.get("security", "none")

    user = {"id": up.unquote(p.username), "encryption": q.get("encryption", "none")}
    if q.get("flow"):
        user["flow"] = q["flow"]

    stream: dict = {"network": network, "security": security}
    if security == "reality":
        stream["realitySettings"] = {
            "serverName": q.get("sni", ""),
            "fingerprint": q.get("fp", "chrome"),
            "publicKey": q.get("pbk", ""),
            "shortId": q.get("sid", ""),
            "spiderX": q.get("spx", ""),
        }
    elif security == "tls":
        tls: dict = {"serverName": q.get("sni", p.hostname), "fingerprint": q.get("fp", "chrome")}
        if q.get("alpn"):
            tls["alpn"] = q["alpn"].split(",")
        stream["tlsSettings"] = tls
    if network == "ws":
        stream["wsSettings"] = {"path": q.get("path", "/"), "headers": {"Host": q.get("host", "")}}
    elif network == "grpc":
        stream["grpcSettings"] = {"serviceName": q.get("serviceName", "")}

    return {
        "log": {"loglevel": "warning"},
        "inbounds": [
            {
                "listen": "0.0.0.0",
                "port": SOCKS_PORT,
                "protocol": "socks",
                "settings": {"auth": "noauth", "udp": False},
            }
        ],
        "outbounds": [
            {
                "protocol": "vless",
                "settings": {"vnext": [{"address": p.hostname, "port": p.port, "users": [user]}]},
                "streamSettings": stream,
            }
        ],
    }


def main() -> None:
    src, dst = sys.argv[1], sys.argv[2]
    lines = [ln.strip() for ln in open(src, encoding="utf-8") if ln.strip().startswith("vless://")]
    if not lines:
        sys.exit(f"в {src} нет строки vless://")
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(build_config(lines[0]), f, ensure_ascii=False, indent=2)
    print(f"конфиг xray записан в {dst}")


if __name__ == "__main__":
    main()
