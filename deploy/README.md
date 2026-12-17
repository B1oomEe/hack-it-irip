# Развёртывание ХАК ИТ на VPS

Для проверки конкурсных историй достаточно [открыть демо](https://irip.bloomee.ru/demo/). Команды ниже предназначены **для владельца собственного сервера**. Они запускают базовый вариант с Telegram, без учебных аккаунтов. Чтобы развернуть такой же стенд, как на Кубке, используйте **оба** файла Compose и порядок из [раздела «Развернуть свой стенд» в README](../README.md). [Устройство учебной базы](../docs/development/browser-demo.md).

Рассчитано на общий VPS (2 vCPU / 4 ГБ), где уже работает Caddy (и другие сервисы). Свой Caddy мы **не** ставим: в compose — postgres, одноразовый `migrate`, `web`, `worker` и одноразовый `miniapp` (копирует статику на хост). Лимиты ресурсов заданы в `docker-compose.yml` (postgres 0.5 CPU / 512 МБ, web и worker по 1 CPU / 1 ГБ).

```
Telegram ──► Caddy (хост) ──► /api/*, /tg/webhook/*  ──► web 127.0.0.1:8080 ──► postgres
                         └──► остальное: /srv/hack-it/miniapp (статика)         worker ──┘
```

## 1. Подготовка

1. **Docker + compose plugin** на сервере: `docker compose version`.
2. **A-запись** поддомена (например `hackit.example.com`) на IP сервера. Дождитесь, пока DNS обновится (`dig +short hackit.example.com`).
3. **Бот** в @BotFather: `/newbot` -> токен (`BOT_TOKEN`) и username (`BOT_USERNAME`, без `@`). Кнопку меню Mini App web выставляет сам при старте (`setChatMenuButton` на `PUBLIC_BASE_URL`). Если хотите ещё и прямую ссылку на приложение: `/newapp` -> выберите бота -> URL = `https://hackit.example.com`. `/setdomain` не нужен.
4. **Telegram ID суперадмина** (`SUPERADMIN_TG_ID`) — например, через @userinfobot.
5. **GigaChat**: ключ авторизации (`GIGACHAT_CREDENTIALS`) из личного кабинета developers.sber.ru, scope (`GIGACHAT_SCOPE`, для физлиц `GIGACHAT_API_PERS`).
   - Сертификат НУЦ Минцифры (без него TLS к GigaChat не пройдёт): скачайте корневой сертификат с <https://gu-st.ru/content/Other/doc/russian_trusted_root_ca.cer> (формат PEM; если файл в DER, сконвертируйте: `openssl x509 -inform DER -in russian_trusted_root_ca.cer -out russian_trusted_root_ca.pem`).
   - Положите его (через `sudo`, каталог создаётся в шаге 2) в `/srv/hack-it/certs/russian_trusted_root_ca.pem` (каталог монтируется в контейнеры как `/certs`, только чтение).
6. **ProxyAPI** (необязательно): если `AI_PROVIDER=proxyapi`, задайте `PROXYAPI_KEY`. Модель — `claude-haiku-5-5`. Картинки в любом случае только через GigaChat.

## 2. Код и `.env`

```bash
# На новом сервере, где /opt/hack-it ещё нет:
sudo install -d -m 750 -o "$(id -un)" -g "$(id -gn)" /opt/hack-it
git clone --branch release/irip-2026 https://github.com/B1oomEe/hack-it-irip.git /opt/hack-it
cd /opt/hack-it
cp .env.example .env
chmod 600 .env
sudo mkdir -p /srv/hack-it/certs /srv/hack-it/miniapp
```

Заполните `.env`:

| Переменная | Значение |
|---|---|
| `BOT_TOKEN`, `BOT_USERNAME` | из BotFather (`BOT_USERNAME` обязателен, без «@») |
| `WEBHOOK_SECRET` | случайная строка, **только** `[A-Za-z0-9_-]{1,256}` (требование Telegram). Генерация: `openssl rand -hex 32` |
| `PUBLIC_BASE_URL` | `https://hackit.example.com` (без слэша на конце) |
| `SUPERADMIN_TG_ID` | ваш Telegram ID (обязателен, > 0) |
| `POSTGRES_PASSWORD` | длинный случайный пароль (`openssl rand -hex 24`) |
| `AI_PROVIDER` | `gigachat` (по умолчанию) или `proxyapi` |
| `GIGACHAT_CREDENTIALS`, `GIGACHAT_SCOPE`, `GIGACHAT_MODEL` | GigaChat |
| `GIGACHAT_CA_BUNDLE` | `/certs/russian_trusted_root_ca.pem` (путь **внутри контейнера**) |
| `PROXYAPI_KEY`, `PROXYAPI_BASE_URL`, `CLAUDE_MODEL` | только для proxyapi |
| `FEEDS_INTERVAL_HOURS` | период опроса лент хакатонов, по умолчанию 6 |
| `LINK_PROXY_URL` | необязателен: прокси (`socks5://…`) для страниц хакатонов и ссылок регистрации, которые с сервера напрямую не открываются; пусто — берётся `TELEGRAM_PROXY_URL` |

`DATABASE_URL`, `WEB_HOST` и `WEB_PORT` в `.env` для docker задавать не нужно: compose сам направляет приложение на контейнер `postgres` и слушает `0.0.0.0:8080` внутри контейнера (наружу порт публикуется только на `127.0.0.1:8080`).

На конкурсном стенде задан `TELEGRAM_MODE=polling`: сервер сам получает обновления бота, активного вебхука нет. `OPEN_REGISTRATION=true` разрешает регистрацию через Telegram без приглашения. Доступ к чужим командам от этого не появляется.

В режиме `TELEGRAM_MODE=webhook` (по умолчанию) URL вебхука (`PUBLIC_BASE_URL/tg/webhook/<хеш>`) `web` собирает и регистрирует в Telegram сам при каждом старте — настраивать его вручную не нужно. Секрет в путь не попадает: он передаётся только в заголовке `secret_token`.

Контейнеры работают от root, и Chromium (Playwright) запускается **без песочницы браузера** (`--no-sandbox`): Playwright так делает по умолчанию, а под root песочница Chromium всё равно не запускается. Чужие страницы хакатонов (импорт по ссылке в `web`, ленты в `worker`) отрисовываются без этого слоя изоляции — остаётся только сам контейнер: порты наружу не публикуются (кроме `127.0.0.1:8080`), заданы лимиты CPU/памяти, отрисовка идёт по одной странице за раз, запросы к внутренним адресам браузер обрывает.

**Риск** (принят): уязвимость Chromium на вредоносной странице даёт выполнение кода внутри контейнера `web`/`worker`, где есть `.env` (токен бота, ключи ИИ) и доступ к БД. При открытой регистрации не полагайтесь на список приглашённых как на защиту. Источники лент заданы в приложении. Если риск неприемлем — запускайте контейнер от непривилегированного пользователя с включённой песочницей (`chromium_sandbox=True` и seccomp-профиль Chromium) или выносите отрисовку в отдельный контейнер без секретов.

## 3. Сборка и запуск

Все команды — из корня репозитория:

```bash
docker compose -f deploy/docker-compose.yml --env-file .env build
docker compose -f deploy/docker-compose.yml --env-file .env up -d
docker compose -f deploy/docker-compose.yml --env-file .env ps
```

Порядок: `postgres` (healthy) -> `migrate` (`alembic upgrade head`, завершается с кодом 0) -> `web` и `worker`. Первая сборка тяжёлая (Chromium, npm) — несколько минут и ~2 ГБ места; собирайте в спокойное время, чтобы не мешать соседним сервисам.

Скопируйте статику Mini App на хост (после первой сборки и после каждого обновления фронтенда):

```bash
docker compose -f deploy/docker-compose.yml --env-file .env run --rm miniapp
ls /srv/hack-it/miniapp   # index.html, assets/
```

## 4. Caddy

Блок лежит в `deploy/Caddyfile.snippet`: `/api/*`, `/demo/api/*` и `/tg/webhook/*` → `127.0.0.1:8080`. Для `/sdo/*` Caddy отдаёт отдельную страницу; остальные маршруты интерфейса обрабатывает `index.html`. Замените поддомен и добавьте блок в существующий Caddyfile. Сначала выясните, как запущен Caddy:

```bash
systemctl status caddy        # systemd-служба?
docker ps | grep -i caddy     # или контейнер?
```

**Caddy как systemd-служба** (обычно `/etc/caddy/Caddyfile`): добавьте содержимое сниппета (или `import /opt/hack-it/deploy/Caddyfile.snippet`), затем
```bash
caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```
Адрес `127.0.0.1:8080` в сниппете подходит как есть. Пользователь `caddy` должен читать `/srv/hack-it/miniapp`.

**Caddy в контейнере**: `127.0.0.1` внутри контейнера — это он сам, поэтому upstream нужно заменить. Варианты:
- Основной: подключите контейнер Caddy к сети compose `hackit_default` (`docker network connect hackit_default <caddy>` или `networks:` в его compose) и пропишите `reverse_proxy web:8080`. Публикация порта при этом не нужна.
- Альтернатива: Caddy на `network_mode: host` — тогда оставьте `127.0.0.1:8080`.
- `host.docker.internal` (`extra_hosts: ["host.docker.internal:host-gateway"]`) **не заработает** с портом, опубликованным только на `127.0.0.1`: трафик из контейнера приходит на IP docker-моста, а не на loopback. Нужно публиковать порт на IP моста (`172.17.0.1:8080:8080`) или на `0.0.0.0` (тогда закройте 8080 файрволом), и это отходит от схемы «web слушает только 127.0.0.1», поэтому не рекомендуется.

Кроме того, смонтируйте в контейнер Caddy `/srv/hack-it/miniapp` (только чтение) по тому же пути. Проверьте и перезагрузите: `docker exec <caddy> caddy reload --config /etc/caddy/Caddyfile`.

Сертификат Let's Encrypt Caddy получит сам (нужны открытые 80/443 и готовая A-запись).

## 5. Проверка

```bash
curl -s -o /dev/null -w '%{http_code}\n' 127.0.0.1:8080/api/me           # 401
curl -s -o /dev/null -w '%{http_code}\n' https://hackit.example.com/api/me  # 401
curl -s -o /dev/null -w '%{http_code}\n' https://hackit.example.com/        # 200 (index.html)
```

Проверьте `getWebhookInfo` средствами Telegram Bot API, не выводя токен в лог или в историю терминала. В режиме `webhook` поле `url` должно вести на `https://hackit.example.com/tg/webhook/...`, а в режиме `polling` оно пустое. Проверьте, что нет новых ошибок и обновления не накапливаются.

Отправьте `/start` с учётной записи администратора: без этого `worker` пропускает импорт из лент. При закрытой регистрации приглашайте участников через «Админку» в Mini App.

**Свободная регистрация.** По умолчанию `OPEN_REGISTRATION=false`. С `OPEN_REGISTRATION=true`
новый пользователь может войти через `/start` или открыть Mini App в Telegram без приглашения.
После входа доступны имена и логины в списке для приглашений, а также общая витрина команд
и результатов. Доступ к рабочим материалам чужой команды не предоставляется. Для вступления
в команду нужно принять приглашение капитана. Блокировки и проверка прав действуют в обоих режимах.
После смены флага пересоздайте `web` через Compose; возврат к `false` закрывает только новые
регистрации и не удаляет уже созданные профили.

### Как опубликовать версию своего стенда

`/version.txt` относится к выпуску, а не к сборке Vite. Включите этот блок в Caddy **до** общего обработчика статики и перезагрузите проверенную конфигурацию:

```caddyfile
handle /version.txt {
    root * /srv/hack-it/verification
    header Cache-Control no-store
    file_server
}
```

Собирайте из чистой копии конкретного коммита. На конкурсном VPS при сборке в метку образа `org.opencontainers.image.revision` записан полный SHA. После проверки контейнеров, исходников и статики файл с этой же версией публикуется отдельно от `miniapp`. Для собственного стенда укажите метку при сборке и выполните проверку после запуска:

```bash
# Сначала, вместо обычного шага build, из чистой копии:
test -z "$(git status --porcelain)" && git rev-parse --verify HEAD > /dev/null || exit 1
rev=$(git rev-parse HEAD)
docker build --label "org.opencontainers.image.revision=$rev" -f deploy/Dockerfile -t hackit:latest .
# После запуска web и worker без повторной сборки и публикации статики:
for service in web worker; do
  actual=$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "hackit-$service-1") || exit 1
  test "$actual" = "$rev" || exit 1
done
sudo install -d -m 755 /srv/hack-it/verification
printf '%s\n' "$rev" | sudo tee /srv/hack-it/verification/version.txt >/dev/null
```

По HTTPS должна возвращаться строка ровно из 40 символов полного SHA. Страница приложения с HTTP 200 не подтверждает совпадение. Для локального запуска этот файл не нужен.

## 6. Обновление

```bash
cd /opt/hack-it && git pull
docker compose -f deploy/docker-compose.yml --env-file .env up -d --build
docker compose -f deploy/docker-compose.yml --env-file .env run --rm miniapp
```

`migrate` отработает перед перезапуском `web`/`worker`. `web` и `worker` получают 30 секунд на корректную остановку (дорабатывают текущую работу по SIGTERM). Бэкап БД:
`docker compose -f deploy/docker-compose.yml --env-file .env exec postgres pg_dump -U hackit hackit | gzip > hackit-$(date +%F).sql.gz`.

## 7. Если что-то не так

- **С сервера недоступен `api.telegram.org`** (`curl -s -m 10 https://api.telegram.org` не отвечает, web долго висит на «Waiting for application startup», в логах таймауты к Telegram) — некоторые российские хостеры режут Telegram (и обычный Tor тоже). Пустите исходящие запросы бота через свой VLESS-сервер:
  1. Положите ссылку `vless://…` (одна строка) в файл на сервере, например `/opt/hack-it/deploy/server/vless.txt` (`chmod 600`).
  2. Сгенерируйте конфиг xray: `sudo mkdir -p /srv/hack-it/xray && python3 deploy/xray/vless_to_xray.py deploy/server/vless.txt /srv/hack-it/xray/config.json` (поддерживаются Reality, TLS, tcp/ws/grpc).
  3. В `.env`: `TELEGRAM_PROXY_URL=socks5://xray:1080`.
  4. Запускайте compose с профилем: `... --profile xray up -d`.
  Входящий вебхук от Telegram идёт напрямую через Caddy, через прокси — только исходящие запросы бота (отправка сообщений, `setWebhook`). Ссылка из подписки коммерческого VPN работает, но её сервер и ключ могут смениться — тогда повторите шаги 1–2 и `restart xray`.
- **`getWebhookInfo` показывает `last_error_message: Connection timed out`, хотя сайт открывается** — хостер режет и входящие соединения от Telegram, вебхук работать не будет. Переключите бота на long polling: в `.env` `TELEGRAM_MODE=polling` (вместе с прокси из пункта выше), затем `restart web`. Web сам снимет вебхук и будет забирать апдейты через прокси; мини-апп по-прежнему открывается через Caddy.
- **`npm ci` в сборке висит/ECONNRESET** — провайдер дропает большой TLS ClientHello с пост-квантовым ML-KEM (Node 22 / OpenSSL 3.5) к Cloudflare-хостам вроде registry.npmjs.org, хотя `curl` с хоста работает. Dockerfile уже фиксирует классические TLS-кривые для Node (`NODE_OPTIONS=--require /opt/tls-classic.cjs`). Тот же симптом (ECONNRESET / SSL EOF) возможен у Python-запросов из контейнеров к сайтам за Cloudflare. Также базовые образы (`node`, `python`) в Dockerfile закреплены по digest: Docker Hub (`auth.docker.io`) бывает недоступен с сервера, а по digest образ берётся из локального кэша BuildKit без обращения к реестру; digest обновляйте осознанно.
- **`docker compose ... logs -f web|worker|migrate`** — первое, что смотреть.
- **compose ругается на `POSTGRES_PASSWORD`** — не передан `--env-file .env` или переменная пуста.
- **`migrate` упал** — смотрите его лог; `web`/`worker` не стартуют, пока он не завершится успешно. Если пароль postgres меняли после первого запуска, том хранит старый: пароль меняйте через `ALTER USER`, либо (потеряв данные) `down -v`.
- **`getWebhookInfo` показывает `last_error_message`** (например 502/404/certificate) — проверьте Caddy (`/tg/webhook/*` проксируется на web), DNS и сертификат; `WEBHOOK_SECRET` должен соответствовать `[A-Za-z0-9_-]{1,256}`. Web при ошибке Telegram на старте не падает, а пишет «не удалось настроить вебхук» — перезапустите: `docker compose ... restart web`.
- **GigaChat: ошибка SSL/сертификата** — проверьте, что файл лежит в `/srv/hack-it/certs/`, а `GIGACHAT_CA_BUNDLE=/certs/<имя файла>`.
- **Mini App открывается пустым / 404 на ссылках** — не скопирована статика (`run --rm miniapp`) или в Caddy нет `try_files {path} /index.html`.
- **Рендер страниц (Chromium) падает по памяти** — смотрите `docker stats`; при нехватке снизьте нагрузку соседей или поднимите лимит `memory` у worker/web в compose.
- **Остановить всё**: `docker compose -f deploy/docker-compose.yml --env-file .env down` (добавление `-v` удалит базу!).
