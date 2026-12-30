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
4. **Storage:** mount a persistent volume at `/app/data`. Back up PostgreSQL
   together with the object files at the same moment, including the folder
   saved in Settings when that path lies outside `/app/data`. Follow
   [backup and restore](#backup-and-restore).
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
| `DASHBASE_COOKIE_SECRET` | ≥ 32 random characters, not a documented development value |
| `DASHBASE_TRUST_PROXY` | `1` behind a reverse proxy |
| `DASHBASE_COOKIE_SECURE` | `1` with HTTPS |
| `DASHBASE_UPLOAD_LIMIT` | Optional, see [uploads in the local network](#uploads-in-the-local-network) |
| `DASHBASE_LAN_UPLOAD_LIMIT` | Optional, see [uploads in the local network](#uploads-in-the-local-network) |
| `DASHBASE_TRUSTED_PROXIES` | Optional, see [uploads in the local network](#uploads-in-the-local-network) |

`docker-compose.yml` starts only with that public HTTPS origin and its own
cookie secret. It sets `DASHBASE_COOKIE_SECURE=1` and `DASHBASE_TRUST_PROXY=1`
and does not fall back to local development values. Local defaults stay in
`docker-compose.dev.yml`.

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
  redeploys. Logs go to stdout/stderr only. A backup of that volume is not
  enough when Settings points at a folder outside `/app/data`; see
  [backup and restore](#backup-and-restore).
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

## Backup and restore

PostgreSQL stores library metadata, including the storage path from Settings.
The recording bytes live on disk under that path (`<path>/objects/` and any
unfinished uploads in `<path>/.multipart/`). Restore both from the same moment.
A database dump without the matching files, or files without the matching dump,
leaves recordings that will not open.

The default folder is under `/app/data`. If Settings points somewhere else, for
example `/mnt/nas/dashbase-objects`, copy that folder as well. The `/app/data`
volume alone does not contain those bytes.

DashBase has no read-only mode. The worker writes posters, GPS tracks and
playback copies even when nobody is uploading. Stop the app before the backup so
the database and the files stay a matching pair. Keep PostgreSQL running for the
dump. A reverse proxy that only hides the site from visitors is not enough while
the app process is still running.

Practice the restore on a copy of the installation while the live library stays
untouched.

### Take a backup

1. Note the storage path in Settings while the app is still running, or read
   it from the database:

```sh
docker compose exec -T postgres psql -U dashbase -d dashbase -Atc \
  "SELECT value FROM instance_settings WHERE key = 'object_storage_path';"
```

2. Stop the app and dump the database. These examples write under
   `/var/backups/dashbase` on the host:

```sh
docker compose stop app
mkdir -p /var/backups/dashbase
docker compose exec -T postgres pg_dump -U dashbase -d dashbase --format=custom \
  --file=/tmp/dashbase.dump
docker compose cp postgres:/tmp/dashbase.dump /var/backups/dashbase/dashbase.dump
docker compose exec -T postgres rm -f /tmp/dashbase.dump
```

3. Copy the object files from the same stopped moment. Always archive
   `/app/data`. `docker compose run` mounts that volume the same way the app
   service does. `-T` keeps the archive on standard output:

```sh
docker compose run --rm --no-deps -T --entrypoint tar app \
  -C /app/data -czf - . > /var/backups/dashbase/app-data.tgz
```

   When the path lies outside `/app/data`, also archive that folder. Use the
   path the API sees, which may be a bind mount inside the container:

```sh
tar -C /mnt/nas -czf /var/backups/dashbase/dashbase-objects.tgz dashbase-objects
```

4. Start the app again with `docker compose start app`.

On a host-run API, stop the API process, dump the database named in
`DATABASE_URL`, and copy the Settings folder. Do not put connection strings or
passwords into backup scripts that you commit.

### Restore onto a copy

Restore into empty volumes or a second installation. Leave the live library
untouched until the copy has been checked.

1. Start PostgreSQL for the copy and do not start the app yet, so migrations
   do not run on an empty database before the dump is loaded:

```sh
docker compose -p dashbase-copy up -d --wait postgres
```

   Use the same Compose files as the live stack. The project name keeps the
   copy on its own volumes. `--wait` returns after the Postgres health check
   (`pg_isready`) succeeds.

2. Restore the dump, then the files, into that copy. Place the object files at
   the path stored in the dump. If the copy uses a different mount, the restored
   path must still resolve, or recordings will not open.

```sh
docker compose -p dashbase-copy cp /var/backups/dashbase/dashbase.dump \
  postgres:/tmp/dashbase.dump
docker compose -p dashbase-copy exec -T postgres \
  pg_restore -U dashbase -d dashbase --no-owner --clean --if-exists \
  /tmp/dashbase.dump
docker compose -p dashbase-copy exec -T postgres rm -f /tmp/dashbase.dump
docker compose -p dashbase-copy run --rm --no-deps -T --entrypoint tar app \
  -C /app/data -xzf - < /var/backups/dashbase/app-data.tgz
```

   If the backup included a folder outside `/app/data`, extract that folder to
   the same path on the copy as well:

```sh
tar -C /mnt/nas -xzf /var/backups/dashbase/dashbase-objects.tgz
```

3. Start the app. Database migrations run automatically on every container
   start and only run forward. An older code revision must match the schema in
   the dump; it cannot roll the schema back. To return to earlier code after a
   later migration, restore a dump taken with that schema, or keep a code
   revision that works with the current schema.

```sh
docker compose -p dashbase-copy up -d --build --wait app
```

4. Check the copy. Server Compose publishes no host ports, so ask the app
   container:

```sh
docker compose -p dashbase-copy exec app wget -qO- http://127.0.0.1:8080/health
```

   A healthy app prints `{"ok":true,"service":"dashbase"}`. Then sign in with
   the restored account, open a recording from the library and confirm that
   playback starts.

The copy is a separate Compose project, so it uses its own volumes. Reach the
browser the same way you reach any DashBase server, and keep the live site on
its own volumes until those checks pass.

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

## Uploads in the local network

By default the browser uploads three files at once. When the server recognizes a
direct connection from its local network, it allows eight, and the upload list
shows **Local**. This suits split DNS, where one domain points to the server at
home and to a tunnel or CDN elsewhere.

`DASHBASE_UPLOAD_LIMIT` sets the general number and `DASHBASE_LAN_UPLOAD_LIMIT`
the local one, each from 1 to 32. Empty uses the defaults in
`server/src/upload-limit.ts`; equal values turn the increase off.
`docker-compose.yml` passes both variables and `DASHBASE_TRUSTED_PROXIES` on.

The server asks for all of the following and otherwise uses the general number:

- The request carries no Cloudflare header (`CF-*`) and no marker of another CDN
  or tunnel, such as `CDN-Loop`.
- Behind a reverse proxy (`DASHBASE_TRUST_PROXY=1`), the proxy connects from a
  private address, and every client address in `X-Forwarded-For`, `X-Real-IP`
  and `Forwarded` is private or loopback. A request without such a header does
  not count as local. To accept only certain proxies, list their addresses or
  CIDR ranges in `DASHBASE_TRUSTED_PROXIES`.
- Without a proxy (`DASHBASE_TRUST_PROXY=0`), the connection itself comes from a
  private address, carries no proxy headers, and the public address uses `http:`.

The browser goes beyond five only over HTTP/2 or HTTP/3, which most reverse
proxies offer with HTTPS. Over HTTP/1.1 it runs at most five, so that other
requests still get a connection. When the browser cannot ask the server, it
runs three.

Things to check when the upload list does not show **Local** at home:

- The reverse proxy must send the client address. nginx needs
  `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`.
- Devices that reach the server over a public IPv6 address, or over a VPN in
  `100.64.0.0/10`, count as remote. Point the local DNS record to the server's
  private IPv4 address.

A tunnel that adds no marker and hides the client address behind a private one
looks local. The result only chooses the number of concurrent uploads for the
signed-in account and never grants access.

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
