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
6. Playback uses `GET /api/assets/:id/content` with HTTP Range. The browser does not receive a storage key.
7. "Open in editor" stays on the same page, downloads the object into the origin private file system and calls the existing `ingestFiles`. Filename parsers still see the original name.

## Not finished

- Server-side GPS extraction. The editor reports a summary only. Full point lists are not stored.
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
