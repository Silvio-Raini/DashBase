# DashBase

This tree is **DashBase**, a cloud library built on the everydashcam editor.
Accounts, uploads and sharing live in `server/`. The browser editor still opens
local recordings without the API. See [DashBase architecture](docs/dashbase-architecture.md)
and [local setup](docs/dashbase-dev.md). The license is AGPL-3.0-only (`LICENSE`,
`NOTICE`). Upstream branding remains on the inherited marketing pages.

# everydashcam

<p align="center">
  <a href="https://everydashcam.app">
    <img src="docs/screenshots/readme-hero.webp" alt="everydashcam on desktop (dark theme) and on a phone (light theme): a two-camera trip with front and rear video side by side, a speed and G-force chart, and the speed-colored route on a map">
  </a>
</p>

everydashcam is a browser player and editor for dashcam recordings. It groups
clips into trips, shows synchronized cameras with GPS routes, speed and G-force
charts, and exports clips. Files stay on your device.

## Getting started

- [**everydashcam.app**](https://everydashcam.app) — the latest stable release.
- [**beta.everydashcam.app**](https://beta.everydashcam.app) — upcoming changes
  ([changelog](CHANGELOG.md)).
- **Install it** — open any version and install it from your browser. After the
  first visit, it can open without a network connection.
- **Portable HTML** — a single file you can open directly or keep on the
  memory card ([instructions](docs/self-hosting.md#open-the-portable-html)).

## Features

- **Trips and cameras:** groups clips into trips with a shared timeline and
  synchronized front, rear and cabin views. Supports favorites, notes, markers
  and search.
- **Map and charts:** routes are colored by speed, with an all-trips map to
  filter by location. Hover over the route or chart to jump to that moment.
- **Events:** detects hard braking and impacts from G-force data alongside
  dashcam-flagged events, and marks them on the chart and map.
- **Export:** trim without re-encoding, or combine cameras, make time-lapses
  and add speed, map and G-force overlays. Keep GPS data in the MP4 or save it
  as GPX.
- **Blur:** mark faces and license plates manually, or use on-device
  detection and tracking.

See [browser support](docs/browser-support.md) for feature limits by browser
and operating system.

## Supported cameras

Tested with recordings from VIOFO, 70mai, Vantrue, Thinkware, BlackVue, Garmin,
GoPro, Nextbase, REDTIGER and others. See
[GPS format coverage](docs/gps-format-coverage.md) for exact models, caveats
and formats implemented from open-source references.

Don't see your camera yet? You can help me add it:

- In the app, turn the card's file list into a report you can send me — see
  [everydashcam.app/add-my-camera](https://everydashcam.app/add-my-camera).
- On GitHub,
  [open a camera-support issue](https://github.com/everydashcam/everydashcam/issues/new?template=camera_support.md).

## Self-hosting

For a personal or internal installation, see the
[self-hosting guide](docs/self-hosting.md). It covers portable HTML, Node.js,
Docker and internal web servers.

### Coolify Deploy

DashBase is meant to deploy from this GitHub repo on self-hosted Coolify
without PaaS-specific forks: Dockerfile build, domain/HTTPS, auto-deploy on
push to `main`.

1. **Resource:** New Application → this repository → Build Pack **Dockerfile**
   (root `Dockerfile`). Port **8080**.
2. **Database:** Add a Coolify Postgres (or external) and set `DATABASE_URL`.
3. **Environment** (see [`.env.example`](.env.example)):

   | Variable | Notes |
   | --- | --- |
   | `PORT` | `8080` |
   | `DASHBASE_PUBLIC_ORIGIN` or `APP_URL` | `https://your-domain` (no trailing slash) |
   | `DATABASE_URL` | Postgres URL |
   | `DASHBASE_COOKIE_SECRET` | ≥ 32 random characters |
   | `DASHBASE_ADMIN_EMAIL` | Operator login email (alias: `DASHBASE_EMAIL`) |
   | `DASHBASE_ADMIN_PASSWORD` | Operator login password, ≥ 8 chars (alias: `DASHBASE_PASSWORD`) |
   | `DASHBASE_TRUST_PROXY` | `1` |
   | `DASHBASE_COOKIE_SECURE` | `1` |

   There is **no registration** and **no email verification**. Sign in with the
   admin email/password from the environment. If a required variable is missing
   or invalid, the container exits immediately and prints a bilingual checklist
   in the Coolify logs (fix under Environment Variables, then redeploy).

4. **Volume:** mount persistent storage at `/app/data` (object files + default
   library path). Back up this volume.
5. **Health:** `GET /health` or `GET /api/health` → `200`.
6. **Domain:** attach the Coolify domain / HTTPS; set `DASHBASE_PUBLIC_ORIGIN`
   to that HTTPS origin so cookies and CSRF origin checks match.

Migrations run automatically on container start. The Coolify compose file does
**not** bind host ports (Coolify’s proxy reaches container `:8080`; app talks
to `postgres:5432` on the compose network):

```sh
# Coolify / CI-shaped (no host :8080 / :5432)
docker compose up -d --build

# Local UI on http://localhost:8080
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build
```

Optional S3/MinIO for local experiments (Chainguard image; add `.dev.yml` to
publish :9000/:9001 on the host):
`docker compose -f docker-compose.yml -f docker-compose.s3.yml -f docker-compose.dev.yml up -d`

Static everydashcam-only (no API): `docker build -f docker/Dockerfile.static -t everydashcam .`

## Built with

- [Mediabunny](https://github.com/Vanilagy/mediabunny) — video playback and MP4
  export.
- [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) — the route map.
- [Chart.js](https://github.com/chartjs/Chart.js) — speed and G-force charts.
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) — on-device
  plate and face detection.
- [OpenFreeMap](https://openfreemap.org) — keyless vector map tiles.

## License

The code is licensed under [AGPL-3.0-only](LICENSE). If you make a modified
version available to others over a network, the license requires you to offer
its complete source under the same terms.

The code license does not grant permission to use the **everydashcam** name or
branding for another project or service.
