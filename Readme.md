# CreateCV — Bilingual ATS Resume Builder

> Professional Arabic + English resume builder with live preview, AI review,
> job matching, share links, and print-to-PDF export.

**Live:** https://createcvpro.com

## Requirements

- **Node.js 24 LTS** (`engines` enforces `>=24.8.0 <25`)
- No database. Optional Redis for multi-instance AI quotas (see below).

## Quick start

```bash
npm install
cp .env.example .env        # add ANTHROPIC_API_KEY to enable real AI
npm run dev                 # http://127.0.0.1:3001
```

Without an API key every AI feature runs in **clearly-labelled demo mode** —
useful for development, never silently presented as real analysis.

## Testing

```bash
npm run lint        # ESLint (src, server, tests, mjs)
npm test            # node:test — unit + integration + security suites
npm run test:html   # html-validate on public pages
npm run check       # all of the above
npm run test:e2e    # Playwright browser tests (requires: npx playwright install)
npm run test:a11y   # axe-core accessibility scan via Playwright
```

Tests always run with `NODE_ENV=test` and never read a local `.env`,
so a developer's real API key can never leak into a test run.

## Architecture

```
public/            Static front end (no build step)
  theme-init.js    Pre-paint theme bootstrap (external — CSP has no inline scripts)
src/
  main.js          Entry point / wiring
  modules/
    ResumeSchema.mjs  ★ Canonical schema — the ONLY definition of fields,
                       limits, enums, normalization, migration. Imported by
                       the browser, the server, and the tests.
    Schema.js         Thin re-export of ResumeSchema.mjs
    ApiClient.js      Single API gateway: timeouts, dedupe, structured errors
    StateCoordinator  Revision snapshots → AI results never clobber newer edits
    Storage.js        Startup/reset cleanup for resume keys from earlier releases
    ...
server/
  server.js        Express app (pipeline order documented in-file)
  lib/             config validation, quota store (memory/Redis), AI guard,
                   provider client, structured errors, client identity
```

## Environment variables

See [.env.example](.env.example) for the full annotated list. Highlights:

| Variable | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | — | Enables live AI; demo mode otherwise |
| `ALLOWED_ORIGINS` | production domains | CORS allow-list (**must** match your deployed domain) |
| `PROXY_MODE` | auto-detected | `railway` (trust 1 hop) or `direct` (trust none) |
| `AI_RATE_LIMIT_PER_MINUTE/HOUR/DAY` | 5 / 25 / 75 | Per-client and IP AI quotas |
| `AI_MAX_CONCURRENT_GLOBAL/PER_CLIENT` | 8 / 1 | Concurrency caps |
| `AI_QUOTA_STORE` | `memory` (`redis` if `REDIS_URL` set) | Quota backend |
| `API_BODY_LIMIT_BYTES` | 262144 | Fits a maximum-size Arabic UTF-8 resume |
| `SHUTDOWN_GRACE_MS` | 10000 | Drain window on SIGTERM/SIGINT |

Configuration is validated at startup; contradictory values (e.g. request
timeout below the provider timeout, Redis store without `REDIS_URL`) fail
fast instead of degrading silently. API keys are never printed.

## Railway deployment

[railway.json](railway.json) provides the build/deploy config:

- **Health checks:** `/api/health/live` (liveness), `/api/health/ready`
  (readiness — verifies the schema module and critical files; used by the
  Railway health check so broken instances are restarted / withheld traffic).
- **Proxy:** Railway terminates TLS at one reverse proxy. `PROXY_MODE=railway`
  (auto-detected from Railway's env vars) trusts exactly that one hop for the
  client IP. Forged or rotating `X-Forwarded-For` chains are never trusted —
  covered by tests.
- **Scaling caveat:** with the default in-memory quota store, each
  replica/PM2 worker enforces its own AI quota (effective global limit =
  limit × workers). Set `REDIS_URL` to enforce a true shared quota. If the
  Redis store becomes unavailable at runtime, AI requests are **refused**
  (fail-closed) rather than running unlimited; liveness stays green so the
  instance is not needlessly restarted.
- **Shutdown:** SIGTERM → stop accepting connections → abort in-flight
  provider calls → drain up to `SHUTDOWN_GRACE_MS` → exit. Uncaught
  exceptions exit non-zero after a fast drain.

## Security & privacy model

- **Request pipeline:** request-ID → CORS (preflights never rate-limited) →
  early abuse limiter (before body parsing) → content-type gate (415) →
  256kb JSON parser (413/400) → routes → structured error handler.
  Every error response carries a stable `code`, safe message, and
  `requestId`; stack traces and provider bodies are never exposed.
- **AI privacy:** prompts are built server-side only. Names, emails, phone
  numbers, locations, and profile URLs are **never** sent to the AI
  provider. Resume text and job descriptions are fenced inside
  randomized untrusted-content markers with explicit treat-as-data
  instructions. This *reduces* prompt-injection risk; it does not
  eliminate it — model output is therefore schema-validated and
  length-capped before it reaches the client, and raw model output is
  never logged.
- **Share links (`?cv=…`):** the link contains a versioned, base64url-encoded
  copy of the resume. **Encoding is not encryption** — anyone with the link
  can read the resume, and links cannot be revoked. Shared views are served
  with `X-Robots-Tag: noindex, nofollow`, a restrictive referrer policy,
  private cache-control, and open in a read-only mode that cannot touch the
  viewer's temporary editing session ("Make a copy" imports explicitly).
- **CSP:** executable scripts are self-hosted; the static JSON-LD block is
  authorized by its SHA-256 hash. Arbitrary inline scripts and script
  attributes are blocked. Inline *style attributes* remain allowed through
  `style-src-attr 'unsafe-inline'` — the documented residual relaxation for
  the few runtime style properties.
- **Memory-only resume sessions:** ordinary resume editing never writes CV data
  to localStorage, sessionStorage, IndexedDB, cookies, or the Cache API. Startup,
  explicit reset, and browser back/forward-cache restoration destroy the active
  resume and remove current and legacy resume-storage keys. Theme, language, and
  completed-onboarding preferences may remain in localStorage. Refreshing or
  reopening the builder discards unsaved resume work.

## Print / PDF

The **Print / Save PDF** button opens the browser's print dialog with a
print-specific stylesheet (`@page` A4, page-break control, text-native
output). Choose "Save as PDF" there. There is no server-side PDF renderer —
the button is named accordingly.

## Supported browsers

Evergreen Chrome, Edge, Firefox, and Safari (last ~2 versions). The mobile
preview's continuous scaling uses CSS `zoom` (supported in Firefox 126+);
a static fallback scale applies if JavaScript is disabled.

## Known limitations

- **URL-embedded sharing** exposes resume content to anything that logs
  URLs. Acceptable for a free local-first tool with the safeguards above;
  a server-side expiring-token model would require a datastore and is the
  recommended next step for a paid tier.
- **Prompt injection** is mitigated, not eliminated (see above).
- **In-memory quotas** are per-process (see Railway scaling caveat).
- `tests/e2e` Playwright specs require `npx playwright install` once.
- Browser-print pagination, screen-reader output, and Railway's live proxy
  headers still require the manual checks in `docs/QA_CHECKLIST.md`.

## License

ISC — © Nasser Al-Tamimi
