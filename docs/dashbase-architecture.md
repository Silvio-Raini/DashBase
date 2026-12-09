# DashBase architecture

DashBase is a derivative of everydashcam. The editor, parsers, export and
on-device blur stay in the browser. Accounts, the library and sharing are a
separate Node API. The AGPL-3.0-only terms in `LICENSE` still apply, including
the network-use source obligation. `NOTICE` records the upstream work.
The GPX extension namespace stays `https://everydashcam.app/xmlschemas/gpx/1`
so existing notes files still open.

## Chosen shape

| Piece | Choice | Why |
| --- | --- | --- |
| API | Hono on Node | TypeScript, small, same language as the editor |
| Database | PostgreSQL | Relational library, tenant indexes, job queue without a second server |
| SQL access | `postgres` | Parameterized SQL next to `server/migrations`, no second schema language |
| Object storage | S3 API, MinIO locally | Video bytes stay out of Postgres; any S3-compatible host can replace MinIO |
| Jobs | `processing_jobs` with `SKIP LOCKED` | One database, retries, no Redis |
| Passwords | Node `scrypt` | No native add-on |
| Sessions | Random token, SHA-256 at rest, HttpOnly cookie | Server can revoke a session |
| Browser upload | Presigned multipart PUT | The API does not buffer the file |

The API process also runs the worker unless `DASHBASE_WORKER=0`. A second
process can run the same binary later; the job claim is safe across processes.

## Request path

1. The signed-in product lives in `index.html`. `#/dashboard`, `#/library`, `#/editor` and the other hash routes are areas of that page. `cloud.html` only redirects to the matching hash. The page talks only to `/api` on the same origin.
2. Mutating requests must send `Origin` equal to `DASHBASE_PUBLIC_ORIGIN`.
3. Session middleware loads the user and every library query includes that user id.
4. The browser uploads parts straight to object storage, then asks the API to complete the multipart upload.
5. The worker checks size and hash. Status moves `uploading` → `processing` → `ready` or `failed`.
6. Playback uses `GET /api/assets/:id/content` with HTTP Range. The browser does not receive a storage key. Dashcam originals run at 20-35 Mbit/s, so after ingest a `playback` job (`server/src/playback.ts`) encodes a lighter H.264 copy: 1080p for the front camera, 720p for the others. `hasPlayback` tells the editor to request `?playback=1`; share and gallery playback use the copy on their own. Downloads, cuts and blur renders read the original. The worker runs one job at a time and takes playback jobs last.
7. The worker reads embedded GPS with the editor's extractors (`src/cloud/node-gps.ts`) and stores the track in `gps_tracks.points`: position, measured speed, bearing and accelerometer per point. Detected brake events go to `overlay.events` unless a reviewer already saved events; `max_speed_mps` comes from measured speed only. The image carries the extractor as one bundle (`scripts/build-server-gps.mjs`), because it ships `server/` without the web sources. On start the worker re-reads originals whose `telemetry_version` is older than the current one; an approved clip takes its range of the original's track, since cutting drops the camera's GPS boxes.
8. "Open in editor" stays on the same page and does not download the recording. `src/cloud/cloud-session.ts` builds the editor candidates from asset metadata (`recordedAt`, `durationSec`, `channel`), `/api/assets/:id/channels` and `/api/assets/:id/gps`; video streams from `/content`. Placeholder files are registered in `src/remote-source.ts`, so code that would read local bytes can check for them first. When metadata is missing or the browser cannot decode the stream, the editor falls back to the copy in the origin private file system and the existing `ingestFiles`.

## Not finished

- Local export encoding, auto-detect blur and Follow tracking still read local bytes. On a streamed recording they are off. Freischalten (approve) creates the library clip as a `render` job (`server/src/render.ts`): a stream copy, or an ffmpeg re-encode when the reviewer drew blur zones. It cuts every pending camera of the capture with the same range and each camera's own zones; the clips share a `batch_id`, so the library lists, opens and deletes them as one entry with the front camera leading. A camera left pending from an earlier one-camera approval joins that approval's batch. Moving zones are sent as short boxes that cover the zone's whole travel inside each step.
- Automatic save of every editor annotation. Opening cloud clips creates an editor project that records which assets were opened. Clip export can be uploaded with "Save to library" when the cloud banner is active.
- A download flag on a share hides the button and sets an inline disposition. It is not DRM.
- The public marketing pages, SEO host and locale strings still say everydashcam. Replacing them rewrites the public site graph and its tests. Inside the signed-in product the shell, editor bar and accent tokens are DashBase. The editor modules are the existing ones.
- Thumbnail and duration fields stay empty when `ffmpeg` / `ffprobe` are absent. The UI shows a placeholder rather than a fake preview.

## Security notes

- Assets, trips, notes, projects and shares are looked up with the session user id. A foreign id returns 404.
- Share pages send `X-Robots-Tag: noindex` and the cloud document is `noindex`.
- Public share JSON has filename, size and duration. It has no email, storage key or GPS.
- There is one operator identity, bootstrapped from `DASHBASE_ADMIN_EMAIL` /
  `DASHBASE_ADMIN_PASSWORD`. Self-service registration, email verification and
  password reset are not offered.
- Rate limits on login are in-memory per process, 10 requests per minute per address.
