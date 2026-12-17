# ХАК ИТ в браузере: `/demo/`

Откройте `/demo/` и выберите Веру (капитан) или Максима (участник). Откройте **новую вкладку** того же браузера по тому же адресу и выберите второй профиль. Если вкладка дублировалась с сессией, нажмите на имя со стрелками. Это две учебные личности, а не администраторы. Права на конкретную команду зависят от её актуального состава: например, передача капитанства действительно меняет права.

В «Командах» откройте «Северный ветер» → «Город в движении» → «Маршрут без барьеров» или нажмите «К кейсу». Оба кейса изначально пусты. В форме ссылки кнопки «Прототип», «Слайды А» и «Слайды Б» вставляют адрес и пытаются скопировать его в буфер. Можно открыть адрес без учётной записи в `/demo/examples/prototype`, `/demo/examples/slides-a`, `/demo/examples/slides-b`. Это учебные материалы, не результат отправки. Отметка «Готово к сдаче» ничего не отправляет.

## Локальный запуск без Telegram

Нужны Docker, Python 3.13 с `uv`, Node 22 с npm. В чистом дереве **без рабочего `.env`**, из корня проекта, в bash. Все пароли ниже временные, их не надо печатать или записывать в Git. Порты и имя контейнера должны быть свободны.

```bash
uv sync --frozen
(cd frontend && npm ci && npm run build)
export POSTGRES_PASSWORD="$(openssl rand -hex 24)" DEMO_DB_PASSWORD="$(openssl rand -hex 24)"
docker run -d --rm --name hackit-browser-pg -p 127.0.0.1:15546:5432 \
  -e POSTGRES_DB=hackit_demo -e POSTGRES_PASSWORD -e DEMO_DB_PASSWORD \
  -v "$PWD/deploy/demo-init.sql:/docker-entrypoint-initdb.d/10-demo.sql:ro" postgres:16
until docker exec hackit-browser-pg pg_isready -h 127.0.0.1 -U postgres -d hackit_demo; do sleep 1; done
docker exec hackit-browser-pg createdb -U postgres localwork
export DATABASE_URL="postgresql+asyncpg://postgres:${POSTGRES_PASSWORD}@127.0.0.1:15546/localwork"
export DEMO_DATABASE_URL="postgresql+asyncpg://trainee:${DEMO_DB_PASSWORD}@127.0.0.1:15546/hackit_demo"
export DEMO_ENABLED=true DEMO_ORIGIN=http://127.0.0.1:14173
# Обязательные настройки основного API. Только случайные локальные значения, не токен бота.
export BOT_TOKEN="$(openssl rand -hex 32)" WEBHOOK_SECRET="$(openssl rand -hex 24)"
export PUBLIC_BASE_URL="$DEMO_ORIGIN" SUPERADMIN_TG_ID=1 BOT_USERNAME=unused
uv run --frozen alembic upgrade head
uv run --frozen uvicorn hackit.api.app:create_api_only --factory --host 127.0.0.1 --port 18081 --no-access-log
```

`create_api_only` создаёт тот же FastAPI без вебхука, polling, инициализации Telegram и worker. `/api/me` без подписанных данных должен отвечать 401. Не запускайте `hackit.web_main` или worker для этой локальной проверки.

Во втором терминале, из того же каталога, **один** из вариантов на том же origin:

```bash
# Разработка. Прокси /api основного клиента не меняется.
(cd frontend && DEMO_DEV_UPSTREAM=http://127.0.0.1:18081 npm run dev -- --host 127.0.0.1 --port 14173 --strictPort)
```

```bash
# Production-сборка. Нужен Caddy 2. Подставляем только локальные пути, адреса и порты.
checkdir=$(mktemp -d)
{
  printf '{\n admin off\n auto_https off\n default_bind 127.0.0.1\n}\n'
  sed -e 's@hackit.example.com {@http://127.0.0.1:14173 {@' -e 's/:8080/:18081/g' \
      -e "s#/srv/hack-it/miniapp#$PWD/frontend/dist#" deploy/Caddyfile.snippet
} > "$checkdir/Caddyfile"
XDG_DATA_HOME="$checkdir/data" XDG_CONFIG_HOME="$checkdir/config" caddy run --config "$checkdir/Caddyfile"
```

Адрес: **http://127.0.0.1:14173/demo/**. Не меняйте `127.0.0.1` на `localhost` только в адресной строке: сервер сверяет Origin. Остановка — Ctrl+C в обоих терминалах и `docker stop hackit-browser-pg` (одноразовая БД удалится).

## Как устроено разделение

- По умолчанию `DEMO_ENABLED=false`. При включении обязательны `DEMO_ORIGIN` (HTTPS origin, без пути; HTTP разрешён только на loopback) и `DEMO_DATABASE_URL` (`postgresql+asyncpg`, отдельные БД `hackit_demo` и несуперпользователь с правами `deploy/demo-init.sql`). Проверяются также фактическое имя БД, привилегии и отсутствие рабочих таблиц. При ошибке запуска нет подстановки рабочего пула. Для публичного режима используйте **отдельный кластер**. Не передавайте эти настройки рабочему мигратору или воркеру.
- Рабочая БД мигрирует Alembic как раньше (`0008` на базе этой ветки). На учебной **не запускать Alembic**: на старте под блокировкой создаётся только реестр `public.demo_workspace`. Временные схемы создаются из текущих моделей SQLAlchemy при первом явном входе. При несовместимой смене моделей дайте средам истечь или используйте новый чистый том демо. Автоматической миграции живых учебных схем нет.
- Cookie `hackit_demo`: случайные 256 бит, HttpOnly, SameSite=Strict, Path=/demo/api, Secure на HTTPS. В реестре хранится хеш. `POST /demo/api/session` принимает только `profile: vera|maxim`. Вкладка хранит в `sessionStorage` ключ `X-Demo-Profile`, зависящий от cookie, профиля и поколения среды. Он не работает сам по себе. `GET /demo/api/session` проверяет оба значения до загрузки экранов. Все изменения сверяют Origin. Смена профиля перезапускает только текущий документ с новым кешем запросов. Из URL и TMA идентификаторы для входа не берутся.
- Один пул демо, по схеме на посетителя. Запрос держит блокировку реестра до завершения транзакции; `search_path` локален этой транзакции и содержит только серверную схему. Сброс (`POST /demo/api/reset`, `confirm: true`) эксклюзивно пересоздаёт только её и инвалидирует ключи вкладок. Старые запросы не смогут писать в новую схему. Нет пересечения с каталогом, витриной, профилями и задачами других посетителей.
- Срок фиксированный — 2 часа. Фоновая очистка раз в минуту и при создании следующей среды, до 10 истёкших за проход. На кластер до 100 сред и 30 новых в минуту, повторный сброс не чаще раза в 10 секунд. При превышении — 429. Эти ограничения защищают ёмкость, но не заменяют внешнее ограничение частоты на публичном прокси. Запросы к демо в Caddy ограничены 256 КБ. Не логируйте cookie и заголовки профиля.
- В дочернем API подключены обычные обработчики профиля, пользователей, команд, приглашений, дел, календаря, участия, материалов, заметок, предложений дат и витрины, каталог только на чтение. Импорт, новые заявки в каталог, модерация, AI, публикации, реальные уведомления и привязка чата не доступны. У профилей нет Telegram ID; предложения дат сохраняются без доставки. Приглашения между учебными профилями видны в интерфейсе. Не вводите личные данные.

## Интеграция

Один `frontend/dist`, обычные ассеты `/assets/*`. `deploy/Dockerfile` уже копирует всю сборку, `src` и рабочие миграции. Не нужны `VITE_DEV_INIT_DATA`, `VITE_API_URL` или вторая сборка. Существующий `/` и `/api/*` остаются Telegram-клиентом. Демо — `app.mount('/demo/api', ...)`, не попадает в основной OpenAPI. В Caddy не срезать префикс; `/demo/api` и `/demo/api/*` обрабатываются до `try_files`, `/demo`, `/demo/` и вложенные пути получают SPA.

Для обычного Compose есть **необязательное** дополнение `-f deploy/docker-compose.yml -f deploy/docker-compose.browser-demo.yml`. Не меняет рабочий образ. Настройки дополнения передаются отдельно через окружение Compose (например, вторым `--env-file .env.demo` после `--env-file .env`): `DEMO_ORIGIN`, `DEMO_DB_PASSWORD` (случайный hex), `DEMO_DB_ADMIN_PASSWORD` (иной случайный пароль). Оно формирует `DEMO_DATABASE_URL` только у `web`, добавляет `demo-db` без опубликованных портов, свой том и внутреннюю сеть. Инициализатор SQL применяется при первом создании чистого тома. Смена переменной не меняет уже назначенный пароль. Обычный web в этом режиме по-прежнему обслуживает реального бота; для запуска без бота используйте инструкцию выше. Не подключайте к `demo-db` рабочие службы. Проверка конфигурации без запуска: `docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.browser-demo.yml config --quiet` с заданным окружением.

С интеграцией СДО общие места — точка создания приложения, конфигурация Vite, сборка статики, Caddy и параметры web в Compose. Не перехватывать `/sdo/` и `/api/integration/v1/`. После объединения проверить оба префикса, вложенные пути, основной OpenAPI и типы, Telegram-авторизацию и Secure-cookie на реальном HTTPS в Safari/Chrome.

## Проверка на локальной production-сборке

Из чистого терминала **без** экспортированных выше переменных приложения:

```bash
uv run --frozen pytest
uv run --frozen ruff check .
(cd frontend && npm ci && npm test && npm run lint && npm run build)
uv run --frozen playwright install chromium webkit
shots=$(mktemp -d)
uv run --frozen python scripts/check_browser_demo.py --output "$shots/chromium"
uv run --frozen python scripts/check_browser_demo.py --mobile --output "$shots/mobile"
uv run --frozen python scripts/check_browser_demo.py --mobile --browser webkit --output "$shots/webkit"
```

Скрипт работает только с локальным адресом (`--url` меняет origin). Браузер создаётся с нуля, без перехвата ответов. Штатный трафик UI и намеренные проверки запретов разделены. Снимки пишутся вне репозитория. При высокой нагрузке можно ограничить Vitest: `npm test -- --maxWorkers=2 --testTimeout=20000`.
