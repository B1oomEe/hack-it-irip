# Контекст сборки — корень репозитория: docker compose -f deploy/docker-compose.yml build
# --- фронтенд (Mini App) ---
# Базовые образы закреплены по digest: Docker Hub недоступен с сервера, по digest образы берутся из кэша без обращения к реестру; обновлять digest осознанно.
FROM node:22-slim@sha256:4b150b48b4116e2a22f2c39cc27025fbf4f153e2078fd3b14d159fdb5c7279da AS frontend
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json ./
# Провайдер VPS режет большой TLS ClientHello с пост-квантовым ML-KEM к Cloudflare
# (registry.npmjs.org): ECONNRESET в npm ci. Фиксируем классические кривые
# (проверено 2026-10-30). ENV действует только в стадии frontend.
RUN printf '%s\n' 'require("tls").DEFAULT_ECDH_CURVE = "X25519:prime256v1";' > /opt/tls-classic.cjs
ENV NODE_OPTIONS="--require /opt/tls-classic.cjs"
RUN npm ci
COPY frontend/ ./
COPY contracts/sdo-openapi.yaml /contracts/sdo-openapi.yaml
# VITE_API_URL не задаём: API на том же origin, что и страница
RUN npm run build

# --- python: web и worker (разные команды в compose) ---
FROM python:3.13-slim@sha256:e48f59cdba69a3cbd9ed2cf0f348d90d45a8d350d98134cf1070bc106ee9ed90
COPY --from=ghcr.io/astral-sh/uv:0.13.6 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy \
    PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
# chromium + системные библиотеки (рендер страниц хакатонов нужен и web, и worker).
# apt-get upgrade подтягивает исправления Debian, которых ещё нет в базовом образе (zlib на 2026-11-10).
RUN apt-get update && apt-get -y upgrade \
    && playwright install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/*
COPY src ./src
COPY migrations ./migrations
COPY alembic.ini ./
RUN uv sync --frozen --no-dev
COPY --from=frontend /frontend/dist /app/miniapp
# pip в работе не нужен (зависимости ставит uv), а его встроенные msgpack, urllib3 и
# pkg_resources помечаются сканером как уязвимые: убираем его из итогового образа.
# python в PATH — из .venv (без pip), поэтому удаляем pip у системного интерпретатора.
RUN /usr/local/bin/python -m pip uninstall -y pip
CMD ["python", "-m", "hackit.web_main"]
