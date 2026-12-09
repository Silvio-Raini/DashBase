# DashBase local development

DashBase adds an API, PostgreSQL and S3-compatible storage next to the existing
browser editor. The editor still opens local files when the API is down.

## Object storage path

On first API start DashBase creates a local default folder
`data/dashbase-objects` (under the API working directory) and stores that path
in Postgres. Uploads work immediately. Change the path anytime in Settings (or
the upload dialog) — for example to a NAS mount on the API host. Video bytes
are written under `<path>/objects/`. There is no `.env` setting for this path.

## Services

From the repository root (API + Vite on the host, Postgres in Docker):

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d postgres
npm --prefix server ci
npm run db:migrate
npm run dev:api
npm run dev
```

Open `http://localhost:5173/#/dashboard`. The dev server redirects `/` to a locale path and keeps the hash, so the address becomes `/de/#/dashboard` or `/en/#/dashboard`. `cloud.html` forwards to the same hash.

- API: `http://127.0.0.1:8787` (Vite proxies `/api`)
- Postgres: `127.0.0.1:5432` via `docker-compose.dev.yml` (Coolify compose does not
  publish :5432 on the host), database `dashbase`, user and password `dashbase`
- Object files: local `data/dashbase-objects` by default (change in Settings)
- Optional MinIO (S3 backend only; not in Coolify compose):  
  `docker compose -f docker-compose.yml -f docker-compose.s3.yml -f docker-compose.dev.yml up -d`  
  → `http://127.0.0.1:9000` (console `:9001`). Without `.dev.yml` MinIO is only
  on the compose network as `minio:9000`. Official Hub/Quay MinIO images are gone.

Production-shaped stack (built image + Postgres, no MinIO):

```bash
docker compose up -d --build
```

Copy `server/.env.example` to `server/.env` if you run the API outside Compose's
environment. Coolify: [README Coolify Deploy](../README.md#coolify-deploy).

## Mail

There is no SMTP transport. Verification and reset links are printed by the API
and, when `DASHBASE_MAIL_DIR` is set, written to that directory.
`DASHBASE_DEV_EXPOSE_TOKENS=1` also returns the link in the JSON response so
local sign-up works without reading the log. Leave that off in production.

## What the worker does

After a multipart upload completes, a Postgres-backed job checks the object
size, hashes the bytes and marks the asset ready. When `ffprobe` and `ffmpeg`
are on `PATH`, the job also stores duration, frame size and one JPEG poster.
GPS parsing stays in the browser editor. The editor writes a summary back to
the asset; it does not upload the full track.

## Checks

```bash
npm --prefix server run typecheck
npm run test:server
```
