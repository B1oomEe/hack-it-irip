# ХАК ИТ · Кубок ИРИП

**[Открыть демонстрацию в браузере](https://irip.bloomee.ru/demo/)** · [Каталог для СДО](https://irip.bloomee.ru/sdo/) · [Контракт API](https://irip.bloomee.ru/sdo/docs/) · [Версия стенда](https://irip.bloomee.ru/version.txt)

Капитан команды хакатона видит, кто ещё не прислал материал по кейсу. Участник добавляет свою ссылку. Когда капитан проверяет комплект, он подтверждает готовность. Замена адреса снимает подтверждение, даже если у всех пунктов по-прежнему есть ссылки. Отправляет решение организатору сам капитан.

## Проверка за пять шагов

Откройте **`/demo/`**, не корень сайта. Нужен обычный браузер с cookies, без Telegram и личных данных. При первом выборе профиля сервер создаёт команду «Северный ветер», хакатон «Город в движении» и кейс «Маршрут без барьеров». Ничего заранее загружать не нужно. Используйте кнопки с учебными ссылками, не вводите свои данные.

| Шаг | Что сделать | Что проверить |
|---|---|---|
| 1. Вход | Выберите Веру (капитан), нажмите «К кейсу». **После входа Веры** откройте `/demo/` в новой вкладке того же профиля браузера, выберите Максима (участник) и тот же кейс. | В обоих окнах «Пока нет материалов». На телефоне роли можно менять нажатием на имя, затем «К кейсу». |
| 2. Вера | Дважды нажмите «Добавить материал». Сохраните «Ссылка на прототип» за Верой, «Презентация» за Максимом. Обновите обе вкладки. | «Готово 0 из 2». Названия и назначения сохранены. У Максима нет управления ответственными. |
| 3. Максим | У презентации выберите «Добавить ссылку». Попробуйте сохранить пробелы, затем «Слайды А» и «Сохранить». Замените ссылку на «Слайды Б». Вера нажимает «Обновить». | На пробелы — «Добавьте ссылку». Открываются слайды Б, счётчик 1 из 2. Максим не может менять прототип. Подтверждение недоступно. |
| 4. Вера | Добавьте к своему пункту ссылку кнопкой «Прототип». При необходимости нажмите «Проверить заново». Откройте обе работы, сверьте их и нажмите «Готово к сдаче». Перезайдите в кейс. | Обе роли видят «Готово 2 из 2» и «Готово к сдаче». Это внутренняя отметка, а не отправка организатору. |
| 5. Максим → Вера | Замените ссылку на «Слайды А». Вера обновляет список. | По-прежнему 2 из 2, открывается А, но подтверждения больше нет. Изменение содержимого файла по тому же адресу не отслеживается. |

**Повтор.** В течение двух часов войдите в тот же профиль браузера и выберите роль повторно. Другая вкладка видит ту же команду, другой профиль браузера — свою. «Начать заново» → «Сбросить демо» сбрасывает только вашу команду для обеих вкладок. После сброса выберите роли снова. Если открылась авторизация Telegram, проверьте, что адрес заканчивается на `/demo/`.

## Что именно проверяется

- **Браузерное демо:** тот же интерфейс материалов и серверные правила доступа, отдельный PostgreSQL и схема на посетителя. Две учебные роли, без прав администратора, реальных отправок, импорта и ИИ. Сеть и HTTPS нужны для стенда; личный аккаунт не нужен.
- **[Бот и Mini App](https://t.me/hackit_irip_bot):** отдельный рабочий режим. Корень сайта `/` ожидает подписанные Telegram данные; `401` на `/api/me` без них — штатный ответ. Для судейского сценария личный Telegram не используется.
- **[Макет СДО](https://irip.bloomee.ru/sdo/):** публичный [список](https://irip.bloomee.ru/api/integration/v1/hackathons) и карточка читают опубликованные анонсы ХАК ИТ. Команда и подписка внутри «Учебного примера» моделируются в браузере. Подключения к системе университета нет. [Справка](docs/integration/README.md) · [OpenAPI 3.1](contracts/sdo-openapi.yaml).

## Как сверить и запустить сдаваемую версию

Ветка `release/irip-2026`. Сверяйте **полный** SHA из переданной карточки №9 с `version.txt` и выводом `git rev-parse HEAD`. Не используйте вместо него текущую вершину `main`. Ограниченный SSH-доступ для сверки сборки передаётся организатору отдельно; он не нужен для двух учебных ролей.

```bash
git clone --branch release/irip-2026 https://github.com/B1oomEe/hack-it-irip.git
cd hack-it-irip
# Вставьте 40 символов из карточки, не короткий префикс.
read -r SHA
git checkout --detach "$SHA"
git rev-parse HEAD
curl -fsS https://irip.bloomee.ru/version.txt
```

### Локальное демо без аккаунтов и ключей

Нужны Bash, OpenSSL, Caddy 2.8+ (команда `caddy`), Docker с доступом к `postgres:16`, Python 3.13 с `uv`, Node.js 22.12+ и npm. Для первой установки нужен доступ к реестрам пакетов. Запускайте **в чистой копии без `.env`**, без переменных рабочего бота и `ALEMBIC_URL`. Зависимости зафиксированы в `uv.lock` и `frontend/package-lock.json`. Порты 25546, 28081 и 24173 должны быть свободны. На машине не должно быть контейнера с именем `irip-judge-local`.

**Терминал 1** — из корня репозитория в отдельной оболочке Bash. Все пароли создаются на один запуск; рабочие ключи не копируются. Две локальные базы в одноразовом контейнере; Alembic применяется только к пустой основной БД.

```bash
set -e
unset ALEMBIC_URL
uv sync --frozen --python 3.13
(cd frontend && npm ci && npm run build)
export POSTGRES_PASSWORD="$(openssl rand -hex 24)" DEMO_DB_PASSWORD="$(openssl rand -hex 24)"
docker run -d --rm --name irip-judge-local -p 127.0.0.1:25546:5432 \
  -e POSTGRES_DB=hackit_demo -e POSTGRES_PASSWORD -e DEMO_DB_PASSWORD \
  -v "$PWD/deploy/demo-init.sql:/docker-entrypoint-initdb.d/10-demo.sql:ro" postgres:16
for n in {1..60}; do docker exec irip-judge-local pg_isready -h 127.0.0.1 -U postgres -d hackit_demo && break; sleep 1; done
docker exec irip-judge-local createdb -U postgres localwork
export DATABASE_URL="postgresql+asyncpg://postgres:${POSTGRES_PASSWORD}@127.0.0.1:25546/localwork"
export DEMO_DATABASE_URL="postgresql+asyncpg://trainee:${DEMO_DB_PASSWORD}@127.0.0.1:25546/hackit_demo"
export DEMO_ENABLED=true DEMO_ORIGIN=http://127.0.0.1:24173
export BOT_TOKEN="$(openssl rand -hex 32)" WEBHOOK_SECRET="$(openssl rand -hex 24)"
export PUBLIC_BASE_URL="$DEMO_ORIGIN" SUPERADMIN_TG_ID=1 BOT_USERNAME=unused
uv run --frozen alembic upgrade head
uv run --frozen uvicorn hackit.api.app:create_api_only --factory --host 127.0.0.1 --port 28081 --no-access-log
```

**Терминал 2** — из корня той же копии. Caddy отдаст собранный интерфейс, а запросы к обоим API направит на локальный сервер. Штатный Caddy на машине останавливать не надо.

```bash
checkdir=$(mktemp -d)
{
  printf '{\n admin off\n auto_https off\n default_bind 127.0.0.1\n}\n'
  sed -e 's@hackit.example.com {@http://127.0.0.1:24173 {@' -e 's/:8080/:28081/g' \
      -e 's#/srv/hack-it/miniapp#./frontend/dist#g' deploy/Caddyfile.snippet
} > "$checkdir/Caddyfile"
XDG_DATA_HOME="$checkdir/data" XDG_CONFIG_HOME="$checkdir/config" caddy run --config "$checkdir/Caddyfile"
```

Перейдите на **http://127.0.0.1:24173/demo/**. Не подменяйте `127.0.0.1` на `localhost`: адрес проверяется при записи. Повторите пять шагов. Остановка: Ctrl+C в обоих терминалах и `docker stop irip-judge-local` (только ваш временный контейнер; его данные удалятся). Закройте тестовые оболочки.

**Отдельная локальная проверка СДО** после сборки, из чистого терминала: `uv run --frozen python -m scripts.sdo_demo`. Откройте http://127.0.0.1:18317/sdo/ — шесть учебных анонсов создаются в одноразовой БД. Ctrl+C завершает показ.

### Полный стенд и внешние сервисы

[Инструкция для VPS](deploy/README.md) и [изоляция демо](docs/development/browser-demo.md). Нужны Docker Compose v2, PostgreSQL 16, домен и HTTPS через Caddy. Только для своего нового стенда: создайте закрытый `.env` по `.env.example`, укажите настройки, создайте отдельный `.env.demo` (права обоих `0600`). Не используйте секреты конкурсного стенда. Для приложения и демо собирается **один образ**, отдельного приложения судьи нет.

| Настройки | Назначение и доступ |
|---|---|
| `POSTGRES_PASSWORD`, `PUBLIC_BASE_URL`, `SUPERADMIN_TG_ID`, `WEBHOOK_SECRET` | Случайный пароль основной БД, адрес HTTPS, ID администратора и случайная строка. Compose формирует `DATABASE_URL`. |
| `BOT_TOKEN`, `BOT_USERNAME`, `TELEGRAM_MODE`, `OPEN_REGISTRATION` | Telegram Bot API: бот из BotFather, базовые вызовы бесплатны. Стенд использует `polling`, регистрация открыта. Опционально `TELEGRAM_PROXY_URL`, `LINK_PROXY_URL` и профиль `xray` своего транспорта. |
| `AI_PROVIDER`, `GIGACHAT_CREDENTIALS`, `GIGACHAT_SCOPE`, `GIGACHAT_MODEL`, `GIGACHAT_CA_BUNDLE` | GigaChat по ключу, сертификату и квоте для разбора анонсов, текстов и обложек. Альтернатива для текста — платный ProxyAPI (`PROXYAPI_KEY`), на стенде не используется. |
| `FEEDS_INTERVAL_HOURS` | Интервал опроса открытых лент Hacklist, Changellenge и «Хакатоны.рус». Для импорта нужен доступ к источникам и модели. Первый `/start` администратора выполняется в собственном боте. |
| Только `.env.demo`: `DEMO_ORIGIN`, `DEMO_DB_PASSWORD`, `DEMO_DB_ADMIN_PASSWORD` | Точный HTTPS-адрес без пути и два разных случайных hex-пароля. Дополнение Compose включает демо у `web`, создаёт отдельную БД и роль. Не применять к ней рабочие миграции. |
| `WEB_HOST`, `WEB_PORT` | Адрес и порт прослушивания. Compose задаёт `0.0.0.0:8080` в контейнере; доступ с хоста — через loopback. |
| `PROXYAPI_BASE_URL`, `CLAUDE_MODEL` | Адрес API и модель только для альтернативного провайдера текста. |
| `CERTS_DIR`, `MINIAPP_DIR`, `XRAY_CONFIG` | Каталог сертификатов, каталог публикации фронтенда и путь к приватной конфигурации Xray на хосте. |

**До запуска** выделите отдельный каталог `MINIAPP_DIR` для статики: `miniapp` заменит его содержимое. Подготовьте каталог `CERTS_DIR` и укажите в `GIGACHAT_CA_BUNDLE` путь внутри `/certs`. Настройки Xray нужны только при использовании прокси.

```bash
dc() { docker compose --env-file .env --env-file .env.demo -f deploy/docker-compose.yml -f deploy/docker-compose.browser-demo.yml "$@"; }
dc config --quiet
dc build migrate
dc up -d --wait postgres demo-db
dc run --rm --no-deps migrate
# Только при использовании прокси со своим конфигом: dc --profile xray up -d xray
dc up -d --no-deps --wait web worker
dc run --rm --no-deps miniapp
```

Примените [маршруты Caddy](deploy/Caddyfile.snippet) для своего домена. Храните оба файла окружения вне Git.

### Проверки из чистого терминала

```bash
uv run --frozen pytest -q --deselect=tests/ai/test_providers.py::test_live_extract_smoke
uv run --frozen ruff check .
(cd frontend && npm test && npm run lint && npm run build)
cmp contracts/sdo-openapi.yaml frontend/dist/sdo/docs/openapi.yaml
```

[Десять пар пропусков из №6](tests/domain/test_submissions.py#L265-L295) — технический тест, не измерение поведения студентов. [Материалы №1–8](docs/competition/) · [Исходники документов](docs/product/). Файл состава команды, подтверждение капитана и закрытые доступы не входят в публичный репозиторий.
