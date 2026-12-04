"""Защита от SSRF: ходим только на публичные адреса (R28).

Остаточный риск (принят: функция доступна только из вайтлиста, а оба случая требуют
подконтрольного атакующему DNS): (1) окно DNS-rebinding между проверкой и соединением
(httpx и Chromium резолвят имя заново); (2) расхождение IDNA2003/2008 между проверкой и
клиентом при резолве нестандартных доменных имён.
"""

import asyncio
import ipaddress
import re
import socket
from urllib.parse import urlsplit

from hackit.importer.errors import ImportFailed, NonPublicAddress

_LEGACY_IPV4 = re.compile(r"^[0-9a-fx.]+$", re.I)
_NO = "На такой адрес ходить нельзя"


async def _resolve(host: str) -> list[str]:
    loop = asyncio.get_running_loop()
    infos = await loop.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    return [str(i[4][0]) for i in infos]


def _literal(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    try:
        return ipaddress.ip_address(host)
    except ValueError:
        pass
    if _LEGACY_IPV4.match(host):  # 2130706433, 0x7f000001, 127.1, 0177.0.0.1
        try:
            return ipaddress.IPv4Address(socket.inet_aton(host))
        except OSError:
            return None
    return None


_NAT64 = ipaddress.IPv6Network("64:ff9b::/96")
_V4_COMPAT = ipaddress.IPv6Network("::/96")


def _is_public(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            return _is_public(ip.ipv4_mapped)
        if ip.sixtofour is not None and not _is_public(ip.sixtofour):
            return False
        if ip in _NAT64 or (ip in _V4_COMPAT and int(ip) > 1):  # ::1 и :: решает is_global
            return _is_public(ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF))
    return ip.is_global and not ip.is_multicast


async def assert_public_url(url: str) -> None:
    """Бросает `ImportFailed`, если адрес не http(s) или ведёт не на публичный IP."""
    try:
        parts = urlsplit((url or "").strip())
        host = (parts.hostname or "").rstrip(".").lower()
        parts.port  # noqa: B018  (ValueError при порте вне 0..65535)
    except ValueError:
        raise ImportFailed("Это не похоже на ссылку") from None
    if parts.scheme not in ("http", "https") or not host:
        raise ImportFailed("Ссылка должна начинаться с http:// или https://")
    ip = _literal(host)
    if ip is not None:
        if not _is_public(ip):
            raise NonPublicAddress(_NO)
        return
    if host == "localhost" or host.endswith((".localhost", ".local", ".internal")):
        raise NonPublicAddress(_NO)
    try:
        addrs = await _resolve(host)
    except OSError:
        raise ImportFailed("Страница не открылась: сайт не ответил") from None
    if not addrs:
        raise ImportFailed("Страница не открылась: сайт не ответил")
    for a in addrs:
        try:
            ok = _is_public(ipaddress.ip_address(a.split("%")[0]))
        except ValueError:
            ok = False
        if not ok:
            raise NonPublicAddress(_NO)
