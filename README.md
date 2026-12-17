# ХАК ИТ · Кубок ИРИП

**[Открыть демо без Telegram](https://irip.bloomee.ru/demo/)** · [Документы №1–8](docs/README.md) · [Бот в Telegram](https://t.me/hackit_irip_bot)

ХАК ИТ — бот и мини-приложение в Telegram для команд на хакатонах. Перед сдачей капитан видит, кто уже добавил ссылку на свою часть решения, а от кого её ещё ждут.

Например, капитан проверил прототип и презентацию. Если участник заменит ссылку на слайды, **обе ссылки останутся в списке, а отметка «Готово к сдаче» исчезнет**. Капитан увидит, что слайды нужно проверить ещё раз.

До Кубка в [исходной версии](https://github.com/B1oomEe/hack-it-irip/tree/a21d0c0c8eed38f181aa09054cb80e9ead1dd044) уже были каталог хакатонов, задачи и напоминания. К Кубку мы добавили список материалов для каждого задания, назначение ответственных и проверку готовности.

## Как проверить за пять шагов

В демо уже есть команда «Северный ветер» и задание «Маршрут без барьеров». Свои файлы, регистрация и пароли не нужны. Разрешите браузеру сохранять cookies.

1. **Откройте обе роли.** В [демо](https://irip.bloomee.ru/demo/) выберите капитана Веру → «К кейсу». Откройте [демо](https://irip.bloomee.ru/demo/) во второй вкладке того же профиля браузера и выберите участника Максима → «К кейсу». У обоих пока пустой список. На телефоне вместо двух вкладок можно менять роль по имени вверху, затем нажимать «К кейсу».
2. **Вера составляет список.** Нажмите «Добавить материал». Введите «Ссылка на прототип», назначьте Веру и сохраните. Повторите для «Презентации», назначив Максима. Перезагрузите обе вкладки. У обоих появится «Готово 0 из 2».
3. **Максим добавляет слайды.** У презентации выберите «Добавить ссылку» → «Слайды А» → «Сохранить». Затем «Заменить ссылку» → «Слайды Б» → «Сохранить». Во вкладке Веры нажмите «Обновить». На счётчике «Готово 1 из 2». Подтвердить готовность пока нельзя.
4. **Вера проверяет обе работы.** У прототипа выберите «Добавить ссылку» → «Прототип» → «Сохранить». Если появится «Проверить заново», нажмите эту кнопку. Откройте прототип и слайды Б. После просмотра закрывайте вкладку с работой, чтобы вернуться к Вере. Нажмите «Готово к сдаче» и перезагрузите обе вкладки. Оба увидят отметку капитана.
5. **Максим меняет ссылку после проверки.** Замените слайды Б на А и сохраните. Во вкладке Веры нажмите «Обновить». Обе ссылки на месте, поэтому на счётчике **«Готово 2 из 2»**. Но отметка капитана исчезла, а кнопка подтверждения неактивна. Нажмите «Проверить заново», откройте слайды А и подтвердите ещё раз.

<details>
<summary>Как выглядит шаг 5: до и после замены ссылки</summary>

| Капитан проверил обе ссылки | Максим заменил ссылку |
| --- | --- |
| ![Две ссылки, есть отметка «Готово к сдаче»](docs/screens/confirmed.png) | ![Ссылок по-прежнему две, появилась кнопка «Проверить заново»](docs/screens/changed.png) |

</details>

<details>
<summary>Как проверить ошибку, права участника и повторный вход</summary>

- В шаге 3 попробуйте сохранить одни пробелы. Появится «Добавьте ссылку». Исправьте ввод в той же форме. Максим не может изменить ссылку Веры или назначить другого ответственного.
- Сеанс длится два часа. Вкладки одного браузера видят одну команду. Если открыть демо в другом браузере, там будет отдельная команда. Если снова видите выбор роли, выберите её и нажмите «К кейсу».
- Чтобы очистить список в обеих вкладках, закройте окно материалов кнопкой «Назад» и выберите «Начать заново» → «Сбросить демо». На команды других посетителей это не повлияет.

</details>

**Что проверяет ХАК ИТ.** Счётчик показывает, сколько ссылок добавили. Капитан сам сверяет список с заданием, проверяет доступ к файлам и отправляет решение организаторам. Правки в файле по прежнему адресу сервис не видит.

## Что ещё можно проверить

- **[Макет СДО](https://irip.bloomee.ru/sdo/).** Каталог и карточки получают опубликованные анонсы из ХАК ИТ. Подписка и команда в учебном примере работают только в браузере. К университетской СДО макет не подключён. [Попробовать API](https://irip.bloomee.ru/sdo/docs/) · [Контракт](contracts/sdo-openapi.yaml).
- **[Чем список отличается от задач](docs/evidence/baseline.md).** В тесте закрыли пять задач, но добавили только три ссылки. По статусам задач всё было готово. Список показал «3 из 5» и оба пропуска [во всех десяти комбинациях](tests/domain/test_submissions.py#L265-L295). Это проверка на учебных данных. Экономию времени у студентов мы не измеряли.

## Версия и запуск

[Версия стенда](https://irip.bloomee.ru/version.txt) должна совпасть с полным хешем в карточке №9. Если вы проверяли проект в браузере, на этом можно закончить. Ниже — инструкции для тех, кто хочет сверить исходники или запустить свою копию.

<details>
<summary>Сверить коммит и скачать исходники</summary>

Ветка `release/irip-2026`. Сравните **все 40 символов**: в карточке №9, по ссылке выше и в выводе Git. Сведения для дополнительной сверки по SSH организаторы получают отдельно.

```bash
git clone --branch release/irip-2026 https://github.com/B1oomEe/hack-it-irip.git
cd hack-it-irip
git rev-parse HEAD
curl -fsS https://irip.bloomee.ru/version.txt
```

Если хеш Git отличается от карточки, выполните `git checkout --detach <SHA>` с полным хешем из №9 вместо `<SHA>` и снова проверьте `git rev-parse HEAD`. Не используйте для проверки другую версию.

</details>

<details>
<summary>Запустить демо локально без Telegram и ключей API</summary>

Нужны Bash, OpenSSL, Caddy 2.8+ (команда `caddy`), Docker с доступом к `postgres:16`, Python 3.13 с `uv`, Node.js 22.12+ и npm. Для первой установки нужен доступ к реестрам пакетов. Запускайте **в чистой копии без `.env`**, без переменных рабочего бота и `ALEMBIC_URL`. Зависимости зафиксированы в `uv.lock` и `frontend/package-lock.json`. Порты 25546, 28081 и 24173 должны быть свободны. На машине не должно быть контейнера с именем `irip-judge-local`.

**Терминал 1** — из корня репозитория в отдельной оболочке Bash. Все пароли создаются на один запуск; рабочие ключи не копируются. Две локальные базы в одноразовом контейнере; Alembic применяется только к пустой основной БД.

```bash
set -e
if test -f .env || test -f frontend/.env.local; then echo "Нужна чистая копия без .env"; exit 1; fi
unset ALEMBIC_URL VITE_API_URL VITE_DEV_INIT_DATA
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

Перейдите на **http://127.0.0.1:24173/demo/**. Не подменяйте `127.0.0.1` на `localhost`: адрес проверяется при записи. При первом входе демо создаст команду и две роли. Повторите пять шагов из начала README. Остановка: Ctrl+C в обоих терминалах и `docker stop irip-judge-local` (только ваш временный контейнер; его данные удалятся). Закройте тестовые оболочки.

**Отдельная локальная проверка макета СДО** (для неё нужен Docker с образом `postgres:16-alpine`) после сборки, из чистого терминала: `uv run --frozen python -m scripts.sdo_demo`. Откройте http://127.0.0.1:18317/sdo/ — шесть учебных анонсов создаются в одноразовой БД. Ctrl+C завершает показ.

</details>

<details>
<summary>Развернуть свой стенд с Telegram: настройки, службы и условия доступа</summary>

Для создания собственного бота см. [подготовку VPS](deploy/README.md). Для совместного запуска используйте команды ниже. [Как изолированы учебные данные](docs/development/browser-demo.md). Нужны Docker Compose v2, PostgreSQL 16, домен и HTTPS через Caddy. Только для своего нового стенда: создайте закрытый `.env` по `.env.example`, укажите настройки, создайте отдельный `.env.demo` (права обоих `0600`). Не используйте секреты конкурсного стенда. Для приложения и демо собирается **один образ**, демо и Mini App используют одни и те же правила работы с материалами. Сайт `/` требует входа через Telegram. Для браузера откройте `/demo/`. Демо не запускает импорт, ИИ и отправку уведомлений.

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

Примените [маршруты Caddy](deploy/Caddyfile.snippet) для своего домена. Отдельно настройте [публикацию полного SHA](deploy/README.md#как-опубликовать-версию-своего-стенда): `version.txt` не входит в сборку Vite. Храните оба файла окружения вне Git.

</details>

<details>
<summary>Проверить логику, интерфейс и API</summary>

Из корня чистой копии в новом терминале. Нужны Docker с `postgres:16-alpine`, Python 3.13, `uv`, Node.js 22.12+ и npm. Тесты создают временную базу. Запрос к настоящему GigaChat исключён.

```bash
uv sync --frozen --python 3.13
(cd frontend && npm ci)
uv run --frozen pytest -q --deselect=tests/ai/test_providers.py::test_live_extract_smoke
uv run --frozen ruff check .
(cd frontend && npm test && npm run lint && npm run build)
cmp contracts/sdo-openapi.yaml frontend/dist/sdo/docs/openapi.yaml
```

[Проверка в Chromium и WebKit](docs/development/browser-demo.md) · [Проверка API каталога](docs/integration/README.md)

</details>
