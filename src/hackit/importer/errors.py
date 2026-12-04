class ImportFailed(Exception):
    """Страница не открылась / не годится для разбора. Текст — человеку, по-русски."""


class NonPublicAddress(ImportFailed):
    """Адрес ведёт не на публичный IP (внутренняя сеть, loopback и т. п.)."""
