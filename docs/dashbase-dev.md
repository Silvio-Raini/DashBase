# DashBase local development

DashBase is a web app with an API, PostgreSQL and object storage. The browser
editor is one area of it and loads only when a recording opens. For the start
sequence, routes and cache rules see
[start and delivery](dashbase-architecture.md#start-and-delivery).

## Object storage path

On first API start DashBase creates a local default folder
`data/dashbase-objects` (under the API working directory) and stores that path
in Postgres. Uploads work immediately. Change the path anytime in Settings (or
the upload dialog) — for example to a NAS mount on the API host. Video bytes
are written under `<path>/objects/`. There is no `.env` setting for this path.

## Services

The API and Vite run on the host, Postgres in Docker. The API reads its settings
from the environment and does not load `server/.env` by itself. From the
repository root:

```bash
npm ci
npm --prefix server ci
cp server/.env.example server/.env
docker compose -f docker-compose.yml -f docker-compose.s3.yml -f docker-compose.dev.yml up -d postgres
set -a; . server/.env; set +a
npm run db:migrate
npm run dev:api
```

Start the web app in a second terminal:

```bash
npm run dev
```

Open `/dashboard` on the Vite origin. The dev server redirects `/` to a locale path, so the address becomes `/de/dashboard` or `/en/dashboard`. `cloud.html` forwards to the matching path.

- The locale home `/de/` or `/en/` opens the public gallery.
- The CMS and the editor for cloud recordings need the API. The editor opens
  from `/pending` or a recording in the library.
- API: `http://127.0.0.1:8787` (Vite proxies `/api`)
- Postgres: `127.0.0.1:5432` via `docker-compose.dev.yml` (`docker-compose.yml`
  alone does not publish :5432 on the host), database `dashbase`, user and password `dashbase`
- Object files: local `data/dashbase-objects` by default (change in Settings)
- `docker-compose.dev.yml` also publishes the ports of the optional MinIO
  service, so Compose needs `docker-compose.s3.yml` to load it. The API does not
  use MinIO; see [not finished](dashbase-architecture.md#not-finished).

Production-shaped stack (built image + Postgres) on `http://localhost:8080`:

```bash
docker compose -f docker-compose.yml -f docker-compose.s3.yml -f docker-compose.dev.yml up -d --build app
```

For a server, see [self-hosting](self-hosting.md#on-a-server).

## Login

A new database has no account. The first visit to the app creates it; see
[configuration](self-hosting.md#configuration) for the first setup, existing
installations and lost passwords. To replace a password here, load `server/.env`
as above and run `npm --prefix server run set-password`.

Passkeys work on `http://localhost:5173`, not on an IP address.

## What the worker does

After a multipart upload completes, the API hashes the object and keeps one
original per SHA-256 in that account. A Postgres-backed job checks the object
size and hashes the bytes again. When `ffprobe` and `ffmpeg`
are on `PATH`, the job also stores duration, frame size and one JPEG poster.
It then queues jobs that read the GPS data from the recording or its sidecar
files with the editor's extractors and store the full track, make the lighter
playback copy, scan the original for plates, estimate the distance to the
vehicle ahead or behind and analyze the traffic in the picture. Without GPS data, a further
job tries to read coordinates burned into the picture. The asset becomes ready
once all of them have finished. The plate scan uses the local detector
and OCR files; it does not call a recognition service. The worker loads the
hashed plate model from `DASHBASE_STATIC_DIR` and refuses to start when that
file is missing. The OCR models and the region index ship with the server,
and the worker refuses to start without them too. The same holds for the
vehicle detector in `server/models/` and the analysis models in
`server/models/analysis/`.
A later re-read keeps owner corrections and leaves out deleted plates. See [request path](dashbase-architecture.md#request-path).

## Checks

```bash
npm --prefix server run typecheck
npm run test:server
```

To check the start and cache headers, let the API serve a production build
instead of using Vite. Stop `npm run dev:api` and run this in the same terminal,
which already has the environment:

```bash
npm run build
DASHBASE_STATIC_DIR=../dist DASHBASE_PUBLIC_ORIGIN=http://localhost:8787 npm --prefix server start
```

Open `http://localhost:8787`. Every HTML response has `Cache-Control: no-store`,
and DevTools lists no service worker and no Cache Storage.
