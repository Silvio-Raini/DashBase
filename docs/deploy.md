# Deployment runbook

This runbook covers operating a DashBase installation and the inherited release
pipeline. To set up an installation, use [self-hosting](self-hosting.md).

The sections after [DashBase site](#dashbase-site) describe the inherited pipeline
for everydashcam.app and beta.everydashcam.app on Cloudflare Pages. Its deploy
jobs skip in a repository without the Cloudflare secrets.

## DashBase site

- The production image is built from the root [Dockerfile](../Dockerfile) on
  `main`. Variables are in [self-hosting](self-hosting.md#configuration). The
  public address comes from the deployment's own
  [configuration](self-hosting.md#public-address), at build and at run time, and
  never from this repository. The image contains the web app and the API; its
  [entrypoint](../docker/entrypoint.sh) applies database migrations before the
  API starts.
- Nothing in this repository makes a deployment wait for GitHub CI. If you want a full
  test run before a change reaches `main`, start CI by hand on its branch:
  `gh workflow run ci.yml --ref <branch>`.
- After a deployment, `GET /health` must return `200`. Load the gallery, sign in
  and open a recording from the library, which also loads the editor.
- HTML is sent with `no-store`, so the next page load gets the new build. The
  image contains only the assets of its own build. A tab opened before the
  deployment must reload before it can load the editor.
- To go back, rebuild and deploy an earlier commit. Migrations only run
  forward, so check that the older code works with the current schema.
- Back up PostgreSQL and the object files together. The database refers to the
  files under the storage path saved in Settings. The default folder is under
  `/app/data`; a path outside that volume must be copied as well. Restore on a
  copy first. See [backup and restore](#backup-and-restore).

## Backup and restore

The full commands are in [self-hosting](self-hosting.md#backup-and-restore).
The operational sequence is:

1. Stop the app, or otherwise make it unable to write. DashBase has no
   read-only mode, and the worker writes while the process is running. A proxy
   that only hides the site from visitors is not enough.
2. Dump PostgreSQL and copy the object files at that same moment. Include the
   folder saved in Settings when it lies outside `/app/data`.
3. Restore the dump and the files together onto a copy of the installation,
   not onto the only live library. Place the files at the path stored in the
   dump.
4. Start the app. Check that `GET /health` returns `200`, sign in, and open a
   recording from the library.

Database migrations run on every container start and only run forward. An older
code revision must match the current schema. After a failed restore, keep the
previous dump and files until the copy has passed the health, sign-in and
playback checks.

## Pages project and build

The `everydashcam` Cloudflare Pages project uses Direct Upload: GitHub Actions
builds the site and Wrangler uploads `dist/`. Dashboard build settings do not
build this project. The Pages production branch must be `release`; `main`
is the preview branch. Use Node from [`.nvmrc`](../.nvmrc).

Configuration belongs in GitHub Actions. The workflow `env:` blocks and
[`.env.example`](../.env.example) own the variable contract:

- `CLOUDFLARE_API_TOKEN` needs Cloudflare Pages: Edit; it and
  `CLOUDFLARE_ACCOUNT_ID` are Actions secrets. Deploy jobs skip without them.
- Production and staging use separate Sentry DSNs/projects. An absent DSN
  compiles reporting out. Source-map upload is bounded and non-fatal; hosted
  DevTools maps are published independently.
  Portable omits maps.
- IndexNow key storage, rotation and post-deploy submission follow
  [SEO](seo.md#indexnow).
- Regional builds must use the same source revision and regional map. Validate
  both artifacts before a coordinated cutover; see
  [deployment profiles](seo.md#regional-deployment-profiles). Actual mirror
  configuration stays in private deployment settings.
- Object Storage ignores `_redirects`. A mirror build also writes the legacy
  page redirects as complete bucket website settings in
  `_object-storage-website.json` ([redirects.ts](../vite-plugins/redirects.ts));
  the mirror operator applies them whenever that file changes.

## Deployment pipeline

| Entry point | Purpose |
| --- | --- |
| [ci.yml](../.github/workflows/ci.yml) | Full checks for a source revision, started by hand |
| [deploy.yml](../.github/workflows/deploy.yml) | Every `main` push builds and deploys staging |
| [release.yml](../.github/workflows/release.yml) | A `v*` tag publishes release artifacts and deploys production, followed by `release` promotion and IndexNow |
| [indexnow.yml](../.github/workflows/indexnow.yml) | Manual re-ping without deployment |

Only the release workflow moves the machine-managed `release` branch. Never
commit to it or force-push it. Production requires successful CI on the tagged
commit; staging is independent of CI. Preflight rules live in
[check-release-state.mjs](../scripts/check-release-state.mjs).

CI does not start on pushes or pull requests. Before pushing a tag, start it on
the `main` commit to release with `gh workflow run ci.yml --ref main` and wait
for it to pass. If only `detectors` failed because GitHub provided no Mac, repeat
it with `gh run rerun <run-id> --failed`.

The shared [portable workflow](../.github/workflows/portable.yml) builds once
and tests the same files across shards. CI runs it to protect the shared editor
code; no release publishes the result. Local `test:portable` runs both the
build-tooling and the artifact project.

Release prepares the self-host build. Tagged releases reuse
the successful source checks and run `test:artifact` against the fresh self-host
build; manual dry-runs retain the full source suite. Packaging consumes those
tested artifacts before attestation, image publication and Release publication.

Before uploading, workflows run
[retain-deployment-assets.mts](../scripts/retain-deployment-assets.mts) against
the live origin. This keeps the previous release's immutable assets available
to existing tabs. Missing or corrupt previous assets fail publication; a source
without a deployment manifest warns and retains nothing. Never silently bypass
retention to make a failed deployment pass.

For non-atomic hosts, `deployment-assets.json` must remain `publishing` until
all pages are uploaded, then become `complete`. Use the retention script's
current/retained inventories. Atomic hosts do not need an intermediate publication state.

HTML is sent with `no-store`, so the next page load gets the new release. Open
tabs keep running the old one until they reload; the app does not announce
updates. Asset retention covers the predecessor, not arbitrarily old tabs. A
dashboard-only rollback cannot add newer assets to an old artifact: use the
recovery procedure below.

Keep publishing `/sw.js`. It [retires](../public/sw.js) the service worker of
earlier versions, which otherwise keeps serving its cached shell. It reloads all
open windows of the site without checking for unsaved work.

Every start clears Cache Storage; settings and notes must stay outside it. Cache
headers live in [_headers](../public/_headers), [nginx.conf](../docker/nginx.conf)
and [static-site.ts](../server/src/static-site.ts); binary size/hash verification
lives in [asset-loader.ts](../src/tracking/asset-loader.ts). Exercise cache and
update behavior against production builds. Restart Vite dev after replacing
inference dependencies or models.

## Hosted recovery

Restore a saved `hosted-dist-primary-<tag>-<attempt>` Actions artifact. It
contains production configuration. The GitHub Release
archive is a separate self-host build and is not a production recovery artifact.
Select the successful run and artifact explicitly:

```sh
recovery_run="<actions-run-id>"
recovery_artifact="hosted-dist-primary-<tag>-<attempt>"
gh run download "$recovery_run" --name "$recovery_artifact" --dir recovery-dist
node --experimental-strip-types scripts/retain-deployment-assets.mts recovery-dist https://everydashcam.app
npx wrangler@4.114.0 pages deploy recovery-dist --project-name=everydashcam --branch=release
```

Use a checkout with the current retention script, Node from `.nvmrc`, configured
Cloudflare credentials and the Wrangler version pinned in the deployment
workflow. Verify the artifact's release identity before uploading. Artifacts
without the explicit public-asset inventory need rebuilding with current
deployment tooling. For staging, use the beta artifact, beta origin,
`--branch=main` and the smoke-check environment from `deploy.yml`.

A recovery upload does not move `release`; the next normal release restores
that branch's record. After GitHub Release publication, retry a transient deploy
failure by rerunning only the failed `deploy` job. A full rerun rejects the
already published tag.

If live metadata or an asset is unavailable:

1. Use the immutable Cloudflare deployment URL for the same live release as
   the retention source; verify its release identity first.
2. If that deployment is unavailable too, download the live release's saved
   hosted artifact into a separate `previous-dist` and serve it locally:

   ```sh
   python3 -m http.server 4179 --bind 127.0.0.1 --directory previous-dist
   ```

3. Run retention against `http://127.0.0.1:4179`, then upload and smoke-check.
   Local sources undergo the same manifest, size and hash validation.

Without a verified source, compatibility with existing tabs cannot be preserved.

## Custom domains

- Attach `everydashcam.app` and `www.everydashcam.app` to the Pages project,
  with active certificates and proxied CNAMEs to `everydashcam.pages.dev`.
- Attach `beta.everydashcam.app`, then set its proxied CNAME target to
  `main.everydashcam.pages.dev`. Both the Pages association and the proxied
  branch alias are required; an unproxied record serves production. See
  [Cloudflare's branch-domain guide](https://developers.cloudflare.com/pages/how-to/custom-branch-aliases/).
- Keep `www` attached and proxied, with a zone Single Redirect:

  | Setting | Value |
  | --- | --- |
  | Match | `http.host eq "www.everydashcam.app"` |
  | Target | `concat("https://everydashcam.app", http.request.uri.path)` |
  | Status | `301` |
  | Preserve query string | Enabled |

  Verify a nested URL and its query after changes:

  ```sh
  curl -sI "https://www.everydashcam.app/en/?ref=test"
  ```

  Expect 301 to the same path/query on `everydashcam.app`.

The `pages.dev` alias remains available but is not advertised. Canonical policy
is generated by the build; no hostname-redirect middleware is configured here.

## Releases

Follow the [release skill](../.claude/skills/release/SKILL.md) to prepare and
publish. Tags use `v<yyyy>.<mm>.<dd>`, zero-padded, with `.<n>` for additional
releases that day. Tag the pushed `main` commit validated on staging and by CI.
Never overwrite a published release; corrections require a new tag.

The workflow publishes an environment-free self-host build as a versioned zip,
fixed-name `everydashcam.tar.gz`, `SHA256SUMS`, and the GHCR image.
Production uses a separate configured build. Release notes derive from the
user-facing changelog; new entries are optional. A manual workflow run builds
artifacts without publishing a release or pushing an image.

A release contains no portable HTML and the site offers none. Release
publication precedes production deployment.

### Release integrity and registry access

- Enable release immutability in repository settings. The workflow attaches
  assets to a draft, attests them, then publishes once. Verify a download with
  `gh release verify-asset <tag> <archive>` and
  `gh attestation verify <archive> --signer-workflow <owner>/<repo>/.github/workflows/release.yml`.
- GHCR package visibility and Actions access are independent of repository
  visibility. After a transfer or repository recreation, verify public pulls
  and the new repository's push access. Image push happens before release
  publication; a manual dry run does not exercise registry permissions.
- Workflow provenance attestation is gated on repository visibility. Do not
  promise it for a private-repository build where the step is skipped.

Build/plugin configuration, headers and routing live in
[vite.config.ts](../vite.config.ts), [public/_headers](../public/_headers) and
[vite-plugins/redirects.ts](../vite-plugins/redirects.ts). Use these sources for
changing values; no extra SPA-fallback rule or backend is required.
