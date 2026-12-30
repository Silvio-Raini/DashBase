# DashBase production image, for docker compose or any container host.
# Builds the Vite web UI and runs the Node API (serves /api + static dist/).
#
#   docker build -t dashbase .
#   docker run --rm -p 8080:8080 -e PORT=8080 ... dashbase

FROM node:24-alpine AS frontend
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV META_CSP=1
# Public address of this site, for canonical URLs, link previews and the sitemap.
# Each installation passes its own with
# --build-arg DASHBASE_PUBLIC_ORIGIN=https://your-domain; the repository names
# none. The API reads its own value at run time.
ARG DASHBASE_PUBLIC_ORIGIN=
ENV DASHBASE_PUBLIC_ORIGIN=${DASHBASE_PUBLIC_ORIGIN:-http://localhost:8080}
ARG VITE_YANDEX_TILES_API_KEY=
ARG VITE_DEFAULT_MAP_PROVIDER=
ENV VITE_YANDEX_TILES_API_KEY=$VITE_YANDEX_TILES_API_KEY
ENV VITE_DEFAULT_MAP_PROVIDER=$VITE_DEFAULT_MAP_PROVIDER
RUN npm run build && node scripts/build-server-gps.mjs

FROM node:24-alpine AS server-deps
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev

FROM node:24-alpine AS app
RUN apk add --no-cache ffmpeg \
    && addgroup -S dashbase \
    && adduser -S -G dashbase -h /app dashbase
WORKDIR /app

COPY --from=server-deps /app/server/node_modules ./server/node_modules
COPY server/package.json server/package-lock.json ./server/
COPY server/src ./server/src
COPY server/ocr ./server/ocr
COPY server/models ./server/models
COPY server/migrations ./server/migrations
COPY server/tsconfig.json ./server/tsconfig.json
COPY --from=frontend /app/dist ./web
COPY --from=frontend /app/dist-server/node-gps.mjs ./server/gps/node-gps.mjs
COPY --from=frontend /app/dist-server/capture-frames.mjs ./server/gps/capture-frames.mjs
COPY docker/entrypoint.sh /app/entrypoint.sh

RUN chmod +x /app/entrypoint.sh \
    && mkdir -p /app/data \
    && chown -R dashbase:dashbase /app

ENV NODE_ENV=production \
    PORT=8080 \
    DASHBASE_STATIC_DIR=/app/web \
    DASHBASE_DATA_DIR=/app/data \
    DASHBASE_TRUST_PROXY=1 \
    DASHBASE_COOKIE_SECURE=1 \
    DASHBASE_WORKER=1

USER dashbase
EXPOSE 8080
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
    CMD wget -qO- "http://127.0.0.1:${PORT:-8080}/health" >/dev/null || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
