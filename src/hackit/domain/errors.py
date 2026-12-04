class DomainError(Exception):
    """Базовая ошибка доменного слоя."""


class Forbidden(DomainError):
    pass


class NotFound(DomainError):
    pass


class Conflict(DomainError):
    pass


class Invalid(DomainError):
    pass
