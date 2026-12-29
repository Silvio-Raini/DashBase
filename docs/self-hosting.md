# Self-host DashBase

This guide is for people who run their own DashBase server. DashBase has a public
gallery, a login, a library for uploaded recordings and an editor for them. It
needs its API and PostgreSQL, and the browser needs the server for every start.

You choose the host and the tools. DashBase only expects a container runtime, or
Node.js with FFmpeg, a PostgreSQL database, persistent storage and HTTPS in front
of it.

Code licensing and branding follow [README.md](../README.md#license).

## Run DashBase

The root `Dockerfile` builds one image with the web app and the API. To run it
with PostgreSQL on your own computer:

```sh
docker compose -f docker-compose.yml -f docker-compose.s3.yml -f docker-compose.dev.yml up -d --build app
```

Open [localhost:8080](http://localhost:8080). Set your own values for the
variables below and create your account before other people can reach the
installation.

`docker-compose.dev.yml` publishes ports on the host, including those of the
optional MinIO service, so Compose needs `docker-compose.s3.yml` to load it.
Naming `app` starts only DashBase and PostgreSQL.

### On a server

1. **Containers:** use only `docker-compose.yml`, which binds no host ports, or
   build the root `Dockerfile` and connect it to your own PostgreSQL. The app
   listens on port 8080 inside the container.
2. **HTTPS:** point your reverse proxy at that port.
3. **Configuration:** set the [variables](#configuration), including the public
   address of your installation.
4. **Storage:** mount a persistent volume at `/app/data` and back it up together
   with the database.
5. **Health:** `GET /health` or `GET /api/health` returns `200`.

Database migrations run automatically on every container start. The app image is
built from your checkout and is not published to a registry, so update by
rebuilding it:

```sh
docker compose up -d --build
```

### Configuration

[`.env.example`](../.env.example) documents all variables. A server needs:

| Variable | Notes |
| --- | --- |
| `PORT` | `8080` |
| `DASHBASE_PUBLIC_ORIGIN` or `APP_URL` | `https://your-domain` (no trailing slash) |
| `DATABASE_URL` | Postgres URL |
| `DASHBASE_COOKIE_SECRET` | ≥ 32 random characters |
| `DASHBASE_TRUST_PROXY` | `1` behind a reverse proxy |
| `DASHBASE_COOKIE_SECURE` | `1` with HTTPS |

If a required variable is missing or invalid, the container exits immediately and
prints a bilingual checklist in its log.

There is no default login, and login details are not read from the environment.
The first person who opens a new installation creates its only account with an
email, a username and a password, and can then save a passkey. Until that is done,
every page shows only this form. Open the installation yourself before you share
its address, because whoever comes first gets the account.

The email, username, password and passkeys can be changed later under Settings.
Passkeys need HTTPS and a domain name, or `localhost`, and belong to the
[public address](#public-address): they stop working when it changes.

An installation from an earlier release keeps its account, password and library
and needs no setup. If it has several accounts, only the one used last can sign
in. A password that earlier guides printed is refused at sign-in.

There is no password reset by email. To replace a lost or refused password, run
this command. It asks for the new password and signs out all devices:

```sh
docker compose exec app npm --prefix server run set-password
```

### Public address

The repository contains no public address. Set `DASHBASE_PUBLIC_ORIGIN` to the
HTTPS origin of your installation in two places:

- **At run time** for the container, so cookies and CSRF origin checks match.
- **At build time** as the build argument of the same name. Canonical URLs, link
  previews and the sitemap are fixed when the image is built.
  `docker-compose.yml` passes the variable on when it is set.

```sh
docker build --build-arg DASHBASE_PUBLIC_ORIGIN=https://your-domain -t dashbase .
```

Without the build argument the image still builds and runs, but those URLs name
`http://localhost:8080`. Rebuild the image after changing the address.

### Storage path

- A fresh API start creates a default folder under `DASHBASE_DATA_DIR` (container
  default `/app/data/dashbase-objects`, or `./data/dashbase-objects` on the host)
  and stores that path in Postgres so uploads work immediately. Change it anytime
  in the web panel (Settings).
- Mount `/app/data` as a persistent volume so library bytes survive
  redeploys. Logs go to stdout/stderr only.
- For a NAS or another disk, mount it on the API host (or into the container),
  then enter that folder path in Settings. Files are stored under
  `<path>/objects/`.
- NAS examples: mount NFS/SMB (or a Windows share) on the API host, then enter
  that mount path in Settings — for example `/mnt/nas/dashbase-objects` or
  `D:\DashBaseObjects`.
- Network storage (NFS/SMB) can add latency and lock cost for multipart
  uploads. Prefer a mount with enough throughput; keep Postgres on local disk
  rather than the same fragile share.

To run the API without a container, see [DashBase local development](dashbase-dev.md).

## Enable Yandex Maps

Yandex Maps needs your own API key at build time. Adding a key to a running
server or container cannot change built browser assets.

1. Follow the [Yandex Tiles API quickstart](https://yandex.ru/maps-api/docs/tiles-api/quickstart.html)
   to obtain a key for the **Tiles API** package. Wait for the key to activate.
2. If the key's settings offer
   [domain restrictions](https://yandex.ru/maps-api/docs/tiles-api/limit.html),
   configure them for the addresses people will use to open your installation.
   If the field is absent, continue without it. The key is public in the browser;
   restrictions do not make it private or guarantee protection against reuse.
   Yandex documents these restrictions as applying only to billable requests.
   Requests come from each visitor's device, so do not restrict the key to the
   hosting server's IP.
3. Pass the key as a build argument, then select **Yandex Maps** in the app's map
   settings:

```sh
docker build --build-arg VITE_YANDEX_TILES_API_KEY=YOUR_TILES_API_KEY -t dashbase .
```

Add the [public address](#public-address) argument to the same command. Docker
builds exclude local `.env` files, and `docker run -e` cannot supply this build
setting. Rebuild the image whenever you change the key.

## HTTPS and local networks

Some editing and export features require a secure browser context:

- `http://localhost` counts as secure, so an installation on the same computer
  works fully over plain HTTP.
- A plain HTTP address on your local network does not. Video, the route, charts
  and original-quality export keep working, but editing, previews and some
  export options are unavailable.

Use HTTPS through your reverse proxy when other devices connect to DashBase over
the network. The app also explains this limitation when it detects an insecure
address.

## Network access

The browser loads basemaps from a map service. Without an internet connection the
basemap is blank, but the route, markers, chart and video continue to work as long
as the browser reaches your server. Nothing else is contacted unless you enable an
optional integration from `.env.example`.

## License and branding

Exports that are encoded again carry a DashBase watermark, which can be turned off
in the export panel. Original quality exports are left untouched.

See [README.md](../README.md#license) and [LICENSE](../LICENSE) for source
availability obligations and the separate branding boundary.
