# hack-it

Telegram-бот и Mini App для команд на хакатонах. Python 3.13, модульный монолит (`src/hackit`).

## Структура
- `src/hackit/config.py` — настройки из окружения; `clock.py` — время (всё по Москве, тихие часы 23:00–09:00 МСК)
- `src/hackit/db/` — SQLAlchemy (async), `domain/` — бизнес-логика
- `tests/` — pytest, БД через testcontainers (нужен запущенный Docker)

## Команды
- `uv run pytest` — тесты
- `uv run alembic upgrade head` — миграции
- `uv run ruff check .` — линтер

## Правила
- Бизнес-логика только в `hackit.domain`.
- Исходящие сообщения только через outbox.
- Интерфейс и бот — по-русски; секреты только из `.env`.
