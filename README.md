# DashBase

DashBase is a cloud library and editor for dashcam recordings. You upload
recordings to your own server, review and organize them, and edit them in the
browser. It is built on the everydashcam editor; accounts, uploads and sharing
live in `server/`. The source is in this
[GitHub repository](https://github.com/Silvio-Raini/DashBase). To run it, see
[self-hosting](#self-hosting). Developers start with the
[architecture](docs/dashbase-architecture.md) and
[local development](docs/dashbase-dev.md). The license is AGPL-3.0-only
(`LICENSE`, `NOTICE`). Upstream branding remains on the inherited marketing pages.

## Features

### Library

- **Upload and review:** new recordings wait for approval before they reach the
  library. Choose the visible range when you approve them.
- **Organize:** search, tags, playlists, and a map of recorded routes.
- **Share:** publish recordings and playlists in the gallery, or keep them
  unlisted and send the link. Public pages show no GPS data.
- **Playback:** the server keeps the original and streams a lighter copy.

### Editor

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
- **Blur:** mark faces and license plates manually, or use detection and
  tracking in the browser.

Automatic detection, tracking and parts of the export do not work yet on
recordings streamed from the library; see the
[current limits](docs/dashbase-architecture.md#not-finished). Feature limits by
browser and operating system are in [browser support](docs/browser-support.md).

## Supported cameras

Tested with recordings from VIOFO, 70mai, Vantrue, Thinkware, BlackVue, Garmin,
GoPro, Nextbase, REDTIGER and others. See
[GPS format coverage](docs/gps-format-coverage.md) for exact models, caveats
and formats implemented from open-source references.

Don't see your camera yet? You can help add it:

- List the file and folder names on the card.
- [Open a camera-support issue](https://github.com/Silvio-Raini/dashbase/issues/new?template=camera_support.md)
  and attach the list.

## Self-hosting

DashBase is one container image with the web app and the API, plus PostgreSQL.
Where and how you run it is up to you: any host that can run containers and
terminate HTTPS works. The [self-hosting guide](docs/self-hosting.md) covers
Docker, the configuration, storage on a NAS and HTTPS.

To try it on your own computer with Docker:

```sh
docker compose -f docker-compose.yml -f docker-compose.s3.yml -f docker-compose.dev.yml up -d --build app
```

Then open [localhost:8080](http://localhost:8080) and create your account.

## Built with

- [Mediabunny](https://github.com/Vanilagy/mediabunny) — video playback and MP4
  export.
- [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) — the route map.
- [Chart.js](https://github.com/chartjs/Chart.js) — speed and G-force charts.
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) — on-device
  plate and face detection.
- [Hono](https://github.com/honojs/hono) and
  [PostgreSQL](https://www.postgresql.org) — the API and its database.
- [OpenFreeMap](https://openfreemap.org) — keyless vector map tiles.

## License

The code is licensed under [AGPL-3.0-only](LICENSE). If you make a modified
version available to others over a network, the license requires you to offer
its complete source under the same terms.

DashBase is a derivative of [everydashcam](https://github.com/everydashcam/everydashcam)
by Alexander Kulikov; [NOTICE](NOTICE) records the upstream work.
The code license does not grant permission to use the **everydashcam** name or
branding for another project or service.
