# SEO and URL structure

These rules cover the prerendered locale homes. They still carry the everydashcam name; see
[not finished](dashbase-architecture.md#not-finished). The library, login and
share views are path routes of the same app under `/<lang>/…` and have no
prerendered pages of their own. The static hosts serve the locale shell for
those addresses. Cloudflare Pages has no SPA fallback because `404.html` is
present, so [redirects.ts](../vite-plugins/redirects.ts) 200-proxies the known
app paths onto that shell.

The DashBase server sends `X-Robots-Tag: noindex, nofollow` with every response
([app.ts](../server/src/app.ts)), so an installation stays out of search results. The search policies below take effect on static hosts.

## URL structure and root redirect

All locale homes, including English, live under `/<lang>/`. Explicit locale
URLs win over saved/browser preferences and remain share-safe. Sources:
[SEO locale config](../src/i18n/seo-config.ts) and
[banner copy](../src/i18n/banner-copy.ts).

- `/` is a locale-selection stub. Its canonical/meta refresh targets the host's
  fallback locale; the client can honor a saved/browser language. Roots stay
  outside sitemap and hreflang.
- Camera, comparison, feature, privacy and terms pages no longer exist. Their
  addresses answer 404; only the retired-locale redirects in
  [redirects.ts](../vite-plugins/redirects.ts) remain.
- Navigation stays on the current host. `hreflang` describes translations
  actually published, including self; `x-default` is the primary English
  version of the same page. HTML and sitemap use the same
  [alternate graph](../vite-plugins/seo-alternates.ts).

The 404 page switches language in place with [doc-lang.js](../public/doc-lang.js).

## Site origin

`DASHBASE_PUBLIC_ORIGIN` sets the origin that a build publishes in canonical
URLs, `hreflang`, link previews, structured data, sitemaps and `robots.txt`. [deployment-profile.ts](../vite-plugins/deployment-profile.ts) owns
it and its default, everydashcam.app. The release workflow, the static images,
the mirror and IndexNow depend on that default.

The root [Dockerfile](../Dockerfile) builds the DashBase image and names no public
domain: without the build argument of the same name it uses
`http://localhost:8080`. Pass the address of the installation as that argument;
see [self-hosting](self-hosting.md#public-address).
The API reads the variable again at run time; changing it there does not change
pages that are already built.

The variable does not change the GPX namespace, the portable
build or page copy that names everydashcam.app.

## Regional deployment profiles

[deployment-profile.ts](../vite-plugins/deployment-profile.ts) owns build-time
policy. Runtime locale selection does not read private deployment configuration.
Export these variables in the build process; unprefixed Vite dotenv values do
not populate `process.env`.

| Configuration | Search policy |
| --- | --- |
| No mirror configuration | Primary-only site |
| Mirror without `SEO_CUTOVER=1` | Crawlable noindex canary with primary canonicals |
| Cutover without `regionalHreflangs` | Single-owner locale policy for migration compatibility |
| Cutover with `regionalHreflangs` | Both hosts indexable, self-canonical, with a shared regional graph |
| `VITE_NO_INDEX=1` | Staging noindex overrides production policy |

`SEO_MIRROR_CONFIG` supplies `origin`, `localeSegments`, `rootLocaleSegment`
and optional `regionalHreflangs`. In regional mode, `regionalHreflangs` must
match `localeSegments` one-to-one (either every locale or a configured regional
subset). Paired locales are self-canonical and indexable on both hosts;
unpaired locales on the mirror stay browseable but canonicalize to primary,
stay out of the mirror sitemap and hreflang graph, and carry Yandex noindex.
Region codes must match each language/script and be unique across the full
graph, including primary aliases.

Synthetic configuration examples live in
[profile tests](../src/i18n/deployment-profile.test.ts) and the
[regional build check](../scripts/test-seo-regional.mjs). Actual mirror settings
stay private.

Build both profiles from the same revision and regional map, with `SEO_CUTOVER=1`,
changing only `DEPLOYMENT_PROFILE`. Each sitemap lists its own host; canonical,
OG, structured data and breadcrumbs describe that regional page. Keep robots
crawlable even for staging/canary, so crawlers can see noindex meta/headers.
Technical noindex pages keep their own policy.

Validate both saved artifacts together:

```sh
npm run check:seo -- /path/to/primary /path/to/mirror
```

`npm run test:seo-regional` checks a synthetic pair. A single-artifact check
cannot confirm the other host's content. Publish through the
[deployment runbook](deploy.md) with a coordinated configuration switch; avoid
one host advertising a graph the other does not publish. Check live HTML,
headers, robots and sitemaps on both hosts afterwards.

Regional annotations are hints, not per-user routing or a ranking guarantee.
Retain HTML alternates as well as sitemap entries. References:
[Google localized pages](https://developers.google.com/search/docs/specialty/international/localized-versions),
[regional sites](https://developers.google.com/search/docs/specialty/international/managing-multi-regional-sites),
[Yandex locale pages](https://yandex.ru/support/webmaster/en/yandex-indexing/locale-pages).

## Content and modification dates

Canonical URLs and `lastmod` follow [AGENTS.md](../AGENTS.md#seo).
Only independently trackable URL sources receive modification dates. Page
families sharing monolithic content files omit dates rather than marking every
page changed. [git-mtime.ts](../vite-plugins/git-mtime.ts) handles shallow history
and omits dates when history cannot be recovered. Check emitted dates after
changing this logic.

## Verification after deployment

The build runs [check-seo.mjs](../scripts/check-seo.mjs); use `npm run check:seo`
for existing output. Then:

- Inspect representative pages from each changed family/language and both hosts
  in [Search Console](https://support.google.com/webmasters/answer/9012289): fetched
  HTML, rendered content, eligibility and selected canonical.
- Submit each host's own sitemap and monitor exclusions. Submission does not
  guarantee indexing.
- Check [rich results](https://search.google.com/test/rich-results) against visible
  content; never invent ratings/reviews. Valid markup does not guarantee a search
  enhancement.
- Use field Core Web Vitals and query/page/device performance for follow-up.
  Local test success does not establish real-user performance or search demand.
- Verify missing URLs return HTTP 404 and legacy URLs redirect correctly. Use
  the top-level 404 page; `_redirects` cannot provide a 404 rewrite.

## IndexNow

The `INDEXNOW_KEY` Actions secret feeds the ownership-file build plugin and
post-deploy ping. Keep the value and its URL out of the repository, logs,
sitemap and robots. The served ownership file is
unlinked; serving it does not authorize publishing the secret elsewhere.

The release workflow pings only after production deployment, submitting only
URLs whose crawlable HTML changed since the previous live release. Each build
writes `/seo-fingerprints.json` (`vite-plugins/seo-fingerprints.ts`, `noindex`); `scripts/indexnow-diff.mjs` compares the new manifest
against the currently live one right before upload, and pure code releases with
no SEO/content changes skip the ping altogether. For a regional host, set
`INDEXNOW_ORIGIN` and its matching ownership key. Staging must never be pinged.
The script verifies the live ownership file before submitting, so a
half-deployed key rotation fails clearly.

For an ad-hoc ping use [indexnow.yml](../.github/workflows/indexnow.yml) with
specific URLs (or `all: true` only for initial indexing or recovery), or run
`npm run indexnow -- --url <url>`, `--urls-file <file>`, or `--all` with
credentials supplied through the environment.
[scripts/indexnow-ping.mjs](../scripts/indexnow-ping.mjs) owns engine
endpoints (single-URL `GET` vs multi-URL `POST`), retry and status handling.
Direct submissions retain per-engine visibility; a successful ping does not
prove indexing.

To rotate a disclosed key:

1. Generate a new value with `openssl rand -hex 16`.
2. Replace the Actions secret for the affected host.
3. Deploy a new production release. Verify its ownership file and chained ping;
   the old ownership file need not remain available.

Google discovery uses Search Console and sitemaps rather than IndexNow.

## Implementation entry points

- [Prerender and sitemap](../vite-plugins/seo-prerender.ts).
- [Redirects](../vite-plugins/redirects.ts),
  [ownership file](../vite-plugins/indexnow-key.ts).
- Static no-JavaScript content lives in [index.html](../index.html) and is
  localized by prerender.
