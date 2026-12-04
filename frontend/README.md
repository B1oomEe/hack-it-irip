# hack-it Mini App

Vite + React 19 + TypeScript + Tailwind 4 + react-query + `@telegram-apps/sdk-react`.

## Команды

- `npm run dev` — dev-сервер; `/api` проксируется на `127.0.0.1:8080`.
- `npm run gen:api` — перегенерировать `src/api/schema.d.ts` из `../contracts/openapi.json`.
- `npm test`, `npm run build`, `npm run lint`.

## Авторизация

`src/api/client.ts` добавляет `Authorization: tma <initDataRaw>`. Внутри Telegram initData берётся из SDK.
Вне Telegram (локальная разработка) — из переменной `VITE_DEV_INIT_DATA` (например, в `frontend/.env.local`):
подписанная строка initData, её можно сгенерировать тем же способом, что `sign_init_data` в `tests/api/conftest.py`
с токеном вашего бота. `VITE_API_URL` — базовый адрес API (по умолчанию origin страницы).

## Тема

`src/theme.ts` пробрасывает `themeParams` Telegram в CSS-переменные `--tg-theme-*`; `src/index.css` строит из них
`--color-*` с запасными значениями вне Telegram.
