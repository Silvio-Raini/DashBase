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
| Object storage | Files on disk under a path set in Settings | Video bytes stay out of Postgres; a volume or NAS mount is enough |
| Jobs | `processing_jobs` with `SKIP LOCKED` | One database, retries, no Redis |
| Passwords | Node `scrypt` | No native add-on |
| Passkeys | Web Authentication API, checked with `node:crypto` in `server/src/webauthn.ts` | The browser exports the public key as SPKI, so no CBOR parser or extra package is needed |
| Sessions | Random token, SHA-256 at rest, HttpOnly cookie | Server can revoke a session |
| Browser upload | Multipart PUT through the API | The API holds one part at a time, not the whole file; an interrupted upload can resume |

The API process also runs the worker unless `DASHBASE_WORKER=0`. A second
process can run the same binary later; the job claim is safe across processes.

## Start and delivery

The website starts as DashBase and loads the editor only for a route that needs
it.

1. The inline bootstrap in `index.html` sets `data-product` from the path before the first paint, which keeps the editor markup hidden. The splash stays until `dashbase:ready`. `dc:ready` only reports that the editor is ready. A watchdog in the bootstrap removes the splash if the app never reports.
2. `src/dashbase-entry.ts` wires the shared shell (`src/app-shell.ts`): top bar, theme, language and settings. It then starts the router in `src/cloud/host.ts`.
3. The router shows the view and fires `dashbase:ready` once it stands. An unknown hash opens the public gallery. A route that needs a session opens the login instead when `/api/me` fails. Until the first visitor has created the account, every route shows the setup form (`src/cloud/setup.ts`).
4. Editor routes import `src/app.ts` and `src/cloud/editor-bridge.ts` on first use. The build fails when editor modules reach the start bundle (`vite-plugins/lazy-boundaries.ts`).

| Route | View | Session | Editor |
| --- | --- | --- | --- |
| `/<lang>/`, `/<lang>/v/<id>`, `/<lang>/p/<id>` | Public gallery | no | no |
| `/<lang>/login`, `/<lang>/s/<token>` | Login, share page | no | no |
| `/<lang>/dashboard`, `/<lang>/library`, `/<lang>/playlists`, `/<lang>/plates`, `/<lang>/map` | CMS | yes | no |
| `/<lang>/library?assets=<id>` | Library detail | yes | yes |
| `/<lang>/pending` (`/<lang>/editor` redirects here) | Review before approval | yes | yes |

Old hash addresses such as `/<lang>/#/library` still open the matching page and rewrite to the path form.

The hosted app keeps no copy of itself in the browser:

- HTML is sent with `no-store`, so every page load gets the current build. Files under `/assets/` are immutable because their name changes with their content. The rules exist per host type in `server/src/static-site.ts`, `docker/nginx.conf` and `public/_headers`.
- No service worker is registered. Each start removes leftover workers and clears Cache Storage (`clearServiceWorkerAndCaches` in `src/ui/reset.ts`), so nothing that must persist may live in Cache Storage.
- `public/sw.js` replaces the service worker of earlier versions. Such a browser shows its cached shell once more, fetches the new `/sw.js`, clears its caches, unregisters and reloads all open windows. The reload does not check for unsaved work. Settings and notes live in other storage and survive.
- A start without a connection to the server fails.

## Request path

1. The signed-in product lives in `index.html`; its path routes are areas of that page. `cloud.html` only redirects to the matching path. The server, nginx and the Vite preview serve the locale shell for those paths. The page talks only to `/api` on the same origin.
2. Mutating requests must send `Origin` equal to `DASHBASE_PUBLIC_ORIGIN`.
3. Session middleware loads the user and every library query includes that user id.
4. The browser uploads several files at once. `src/cloud/upload-queue.ts` asks `GET /api/upload-limit` for the limit whenever the queue starts and falls back to three. `server/src/local-network.ts` decides whether the connection is local, and `server/src/upload-limit.ts` picks the local or the general limit; that decision must never grant access (see [uploads in the local network](self-hosting.md#uploads-in-the-local-network)). GPS files finish before recordings start. The browser sends the parts to the API, which streams them to the storage path, then asks it to complete the multipart upload. `DASHBASE_MAX_UPLOAD_BYTES` caps a single file; an account has no storage limit. An open upload of the same name and size can resume; a finished original is kept only when its SHA-256 is new for that account.
5. Complete stores the hash and drops a second copy of the same bytes. Check and commit are one step in the store, so copies completing together keep exactly one. The worker checks size and hash again. Status moves `uploading` → `processing` → `ready` or `failed`. An uploaded recording stays `processing`, and so out of Pending, until every step has finished: file check, poster, GPS, playback copy, plates and following distance (`server/src/processing-state.ts`). A step that does not apply or failed after its retries counts as finished; `failedSteps` names the latter. Only a failed file check makes the asset `failed`. The cameras of one capture are released together. The browser announces the files it still has queued or in flight (`PUT /api/upload-batches/:id`), so a capture also waits for cameras and GPS files not uploaded yet; that hold ends when the queue ends or goes silent. The worker settles held recordings on every tick and restarts those without a job. Assets that are already `ready` never go back to `processing`. `GET /api/processing` feeds the per-step list in the upload tray (`src/cloud/upload-tray.ts`).
6. Playback uses `GET /api/assets/:id/content` with HTTP Range. The browser does not receive a storage key. Dashcam originals run at 20-35 Mbit/s, so after ingest a `playback` job (`server/src/playback.ts`) encodes a lighter H.264 copy: 1080p for the front camera, 720p for the others. `hasPlayback` tells the editor to request `?playback=1`; share and gallery playback use the copy on their own. Downloads, cuts and blur renders read the original. A `plates` job (`server/src/plates/`) samples the original, finds plate boxes with the local ONNX detector, tracks each plate across frames and reads only its best crops with the local OCR models in `server/ocr/`. A character vote over those crops gives one result per vehicle. The server stores one reading per sighting with number, raw text, ISO country, region, confidence, time span, box and box history; sightings of one vehicle share a `trackId`. Between detector samples a cheap image follower (`server/src/plates/follow.ts`) traces each plate on smaller gray frames from the same decode pass; it links detections and fills the box history. Hover and outlines follow the box history (`readingsAtTime` in `src/cloud/plate-hit.ts`) and show nothing outside it or across an implausible jump; `server/src/plates/history.ts` keeps stored samples within those limits. In the editor they use the time of the frame on screen. `GET /api/assets/:id/plates` returns the sightings as `readings` and one entry per vehicle as `plates`. The plate dialog lists one row per vehicle across the open recordings (`src/cloud/plate-vehicles.ts`); a correction applies to all sightings of that plate in the recording and to those named in `alsoReadingIds`. A well-supported reading below the sure level is kept and marked uncertain (`server/src/plates/recognize.ts`). Region codes come from a pinned per-country index in `server/src/plates/regions/data/`, generated by `scripts/generate-plate-regions.mjs` and loaded per country on first use; `server/src/plates/layouts.ts` says where each country prints its code: in the plate text, in the right blue band or in an inscription beside the text. Region names follow `?lang=` or `Accept-Language`. Bump `PLATES_VERSION` in `server/src/plates/types.ts` to re-read existing videos. A `distance` job (`server/src/following-distance/`) finds vehicles across the full width of the frame with the local ONNX detector in `server/models/` and tracks them. It runs only for the front camera of an original capture with a 16:9 frame. The distance is measured in the middle of the frame and follows from the apparent vehicle width, an assumed width per vehicle class and an assumed focal length, because recordings carry no camera calibration; these assumptions live in `server/src/following-distance/calibration.ts`. A surely read plate of known standard width refines the assumed width of its vehicle, or supplies it when the class gives none. Only reliable stretches are stored, each sample with the position of the measured vehicle. The player draws a line to that vehicle and shows nothing elsewhere (`src/cloud/following-distance-overlay.ts`). `GET /api/assets/:id/following-distance` returns them to the owner only, with one path per recognized vehicle. These paths are objects with the detector's class and the boxes in the `vehicles` column of `following_distances` (`VehicleTrack` in `server/src/following-distance/estimate.ts`). Bump `DISTANCE_VERSION` in `server/src/following-distance/job.ts` to measure existing videos again. The worker runs one job at a time. It takes ingest and GPS jobs first, then the overlay GPS, playback, plate and distance jobs of recordings still in `processing`, oldest recording first, and backfills last.
7. A `gps` job reads embedded GPS with the editor's extractors (`src/cloud/node-gps.ts`) and stores the track in `gps_tracks.points`: position, measured speed, bearing and accelerometer per point. Detected brake events go to `overlay.events` unless a reviewer already saved events; `max_speed_mps` comes from measured speed only. The image carries the extractor and the capture grouping as bundles (`scripts/build-server-gps.mjs`), because it ships `server/` without the web sources. On start the worker re-reads originals whose `telemetry_version` is older than the current one; an approved clip takes its range of the original's track, since cutting drops the camera's GPS boxes. When neither the file nor another camera of the capture has a track, an `overlay-gps` job (`server/src/overlay-gps/`) reads coordinates burned into the picture, using the text recognizer in `server/ocr/`. It belongs to the GPS step, so a new recording reaches Pending only afterwards. It accepts only unambiguous coordinates that agree over time, fills no gaps and stores the result as an ordinary track; an unreadable overlay or a failed read leaves the recording without GPS. File GPS always wins, also when it arrives later. On start the worker queues this job for existing recordings without GPS; the finished job records the examined version, so bump `OVERLAY_GPS_VERSION` in `server/src/overlay-gps/job.ts` to read them again.
8. Opening a recording in the editor stays on the same page and does not download the recording. `src/cloud/cloud-session.ts` builds the editor candidates from asset metadata (`recordedAt`, `durationSec`, `channel`), `/api/assets/:id/channels` and `/api/assets/:id/gps`; video streams from `/content`. A capture is one frame of the editor's grouping (`groupFrames` in `src/trips.ts`): the same camera identity and start, one file per channel. The counter in the name only breaks ties. The server computes captures from stored metadata whenever it reads them (`src/cloud/capture-frames.ts`, `server/src/capture-groups.ts`), across all uploads of one account. Lists, counts, the map, plates, approval and deletion use that grouping. Opening, trimming and deleting reach only cameras with the same review status, so a capture approved in part stays split between Pending and the library until the rest is approved. Placeholder files are registered in `src/remote-source.ts`, so code that would read local bytes can check for them first. When metadata is missing or the browser cannot decode the stream, the editor falls back to the copy in the origin private file system and the existing `ingestFiles`.

## Not finished

- Local export encoding, auto-detect blur and Follow tracking still read local bytes. On a streamed recording they are off. Freischalten (approve) keeps the original file and stores the visible range in `overlay.trimStartSec` / `trimEndSec`. It approves every pending camera of the capture with that range. Playback, the gallery and an original download show only that range; removing the cut restores the whole file. Quality, blur and overlays stay on the download's custom mode. Moving zones are sent as short boxes that cover the zone's whole travel inside each step.
- Automatic save of every editor annotation. Opening cloud clips creates an editor project that records which assets were opened. Clip export can be uploaded with "Save to library" when the cloud banner is active.
- A download flag on a share hides the button and sets an inline disposition. It is not DRM.
- S3-compatible storage. The adapter in `server/src/storage/s3.ts` and the `S3_*` variables exist, but the API always starts with disk storage (`server/src/index.ts`).
- Thumbnail and duration fields stay empty when `ffmpeg` / `ffprobe` are absent. The UI shows a placeholder rather than a fake preview.

## Security notes

- Assets, trips, notes, projects and shares are looked up with the session user id. A foreign id returns 404.
- Plate lists, plate search and a plate's videos are owner-only (`GET /api/plates`, `GET /api/plates/:key/assets`). The owner corrects a stored reading with `PATCH /api/assets/:id/plates/:readingId` and adds a missing reading with `POST /api/assets/:id/plates`. Clients cannot set confidence: the server ignores it in both requests and stores every corrected or added reading as sure (`OWNER_PLATE_CONFIDENCE` in `server/src/plates/types.ts`). A corrected number or country derives its region again without changing the typed text (`server/src/plates/rows.ts`). A correction stays through a later automatic re-read. The owner restores the automatic reading, including its confidence, with `{ corrected: false }`. In the editor these actions live in the plate dialog (`src/cloud/plate-editor.ts`), which lists the plates of every opened camera. Plate times count from the start of the original file; `src/cloud/plate-moment.ts` maps them onto the presented timeline, including a cut. Hover or tap on a playing video may read that video's stored readings (`GET /api/assets/:id/plates`, `GET /api/public/videos/:id/plates`, `GET /api/public/shares/:token/assets/:id/plates`). The signed-in editor can outline those readings with the same geometry (`src/cloud/plate-outlines.ts`). One toggle in the player bar, off by default, shows the overlays of every analysis kind (`src/cloud/video-analysis.ts`); a new kind adds a color token in `src/styles/tokens.css`, names it there and supplies its boxes. While outlines show, a right-click or long press on one opens a menu (`src/cloud/plate-context-menu.ts`) that edits or deletes that plate; only the owner's plate dialog supplies these actions. The edit form of the plate dialog offers the same deletion. `DELETE /api/assets/:id/plates/:readingId` removes every sighting of the plate in that recording and stores a suppression per sighting. Every automatic read passes through `planReread` in `server/src/plates/rows.ts`, which drops readings that match a suppression by time span and path, whatever their text, or by the same text elsewhere in the recording (`server/src/plates/suppress.ts`). Public gallery and share listing JSON stay without plate text. Logs and job errors never carry a plate number.
- The server sends `X-Robots-Tag: noindex, nofollow` with every response, including share pages.
- Public share JSON has filename, size and duration. It has no email, storage key or GPS.
- There is one operator identity, created by the first visitor. A unique index
  keeps it single when two visitors register at once. Until it exists, the API
  answers `setup_required` to everything except the setup and the health checks.
  See [configuration](self-hosting.md#configuration). Further registration, email verification
  and password reset by email are not offered.
- Changing the email, username or password and adding a passkey need the current
  password. A new password signs out all other sessions.
- Passkeys are discoverable and require user verification. Challenges are stored
  in Postgres, work once and expire after five minutes.
- Rate limits on login and password checks are in-memory per process, 10 requests per minute per address.
