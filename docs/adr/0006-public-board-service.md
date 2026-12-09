# ADR-0006: review-board is a public board service with per-board keys and server-rendered pages

- **Status:** Accepted (the "only data is uploaded" point and the rejected GitHub sign-in are superseded by [ADR-0008](0008-live-html-cards-after-github-sign-in.md))
- **Date:** 2026-12-02
- **Deciders:** repo owner

## Context

Up to 2.1.0 the Worker ([ADR-0003](0003-review-board-on-cloudflare.md), [ADR-0004](0004-review-board-uuid-links-and-retention.md)) served one person. A single `API_TOKEN` guarded uploads and vote reads, the plugin uploaded a ready `index.html` that the Worker served as is, and the CLI refused to run without `REVIEW_BOARD_URL` and the token. The container mounted `~/Projects`.

The plugin is now published on GitHub. The owner wants people to install it and get a board link with no setup: no Cloudflare account and no token. People who want their own server must be able to deploy one by following the docs.

Opening the old upload API to everyone would turn the owner's domain into free hosting for any HTML, phishing pages included. That puts the zone at risk of being blocked, and storage costs would grow without bound.

## Decision

The Worker at `review-board.pro100coder.dev` is a public service and the plugin's default server.

- **Board keys.** `POST /api/boards` makes a board and returns its UUID `id` and a random 256-bit `key`. The Board Durable Object stores only the key's SHA-256. Uploads and vote reads need `Authorization: Bearer <key>`. A board the server no longer has (expired or deleted) answers 404, and the CLI then makes a new board. `board.json` in the review dir keeps the `id` and `key`. The key also deletes its board at once (`DELETE /api/boards/<id>`), so people do not have to wait for retention.
- **Only data is uploaded.** The plugin uploads `board.json` (the page data) and WebP images. The Worker checks the RIFF/WEBP signature, checks every field of the data for type and length, drops unknown fields, and renders the page from the template in `server/board.template.html`. The same `server/render.mjs` makes the local preview. The page is sent with a CSP whose `script-src` is a nonce new for every response. The nonce goes into the template's script tags before the data is inserted.
- **Limits.** `CREATE_LIMIT_PER_HOUR` (20) new boards per IP per hour, counted in a `Limiter` Durable Object per address. Each board holds at most `BOARD_MAX_IMAGES` (200) images and `BOARD_MAX_MB` (25) of them. Retention stays at `RETENTION_DAYS` (90).
- **Admin.** `API_TOKEN` becomes the admin token. It skips the hourly limit, deletes any board (`DELETE /api/admin/boards/<id>`) and bans or unbans an address (`PUT|DELETE /api/admin/bans/<ip>`). Bans live in the same `Limiter` object. A request that sends a wrong token is refused with 401 instead of being treated as public. `PUBLIC_UPLOADS=false` leaves board creation to the admin token, which turns any deployment into a private server.
- **Self-hosting.** `wrangler.jsonc` deploys to `workers.dev` by default. A custom domain is `wrangler deploy --domain <host>`. The public instance's domain comes from the `production` environment of the release workflow. The plugin uses `REVIEW_BOARD_URL` (and optionally `REVIEW_BOARD_TOKEN`) from the environment or `~/.config/review-board/env`.
- **One mounted folder.** `bin/review-board` mounts the git repository it runs in (or the current folder). For the home dir or `/` it mounts `~/.local/share/review-board` instead, never the whole home dir.
- **Distribution.** Every green push to `main` is a release `v0.YYMMDD.N`, numbered like node-ctl's releases (no hand-picked semver). CI pushes `ghcr.io/pro100coder/review-board:<version>` (amd64 and arm64), writes the version into both plugin manifests in a commit on `main` (Claude Code updates a plugin when that version changes, and the plugin pulls the image of its version), tags it, creates a GitHub Release and, after approval in the `production` environment, deploys the Worker. Compose pulls the image for the plugin's version and builds it locally only when the pull fails.

## Consequences

- Positive: install and run. No account, no token, no deploy for the common case.
- Positive: nothing uploaded can run as script on the service's origin, so a board cannot be a phishing page on it. A leaked board link still gives its holder votes, as before.
- Positive: the same Worker code serves the public instance and private ones. Only vars and the domain differ.
- Negative: the owner pays for and answers for other people's boards. The admin delete, bans, the off switch and PRIVACY.md are the tools for that. PRIVACY.md says what is stored and who can see it.
- Negative: the page now depends on the deployed Worker's template. A template change needs a deploy, and the local `out/index.html` is a preview only.
- Negative: 2.x boards (uploaded HTML) are no longer served after the deploy. The owner chose not to keep them, and their alarms clear the storage.
- Negative: limits are per IP, so users behind one NAT share 20 boards an hour. `REVIEW_BOARD_TOKEN` on a private server lifts that.
- Follow-on: if abuse outgrows bans, put Cloudflare WAF rate-limit rules or Turnstile on `POST /api/boards`.

## Alternatives considered

- **Share one public token.** No code change, but anyone could upload arbitrary HTML to the domain, and the token could not be revoked without breaking everyone.
- **GitHub sign-in (device flow) for a personal token.** Abuse can be traced and quotas set per person, but every user gets a setup step and the owner an OAuth app. The owner chose no setup.
- **Keep uploading HTML, serve it from a separate sandbox domain.** Fewer changes, but phishing pages could still be uploaded, and a second domain is needed.
- **A local offline mode (the Worker under `wrangler dev` in compose).** It would avoid sending screenshots to a server, but nobody asked for it. Self-hosting covers private use.
- **KV for the ban list.** It needs one more resource to create per deployment. A Durable Object per address already holds the rate-limit window.
- **Cloudflare's rate-limiting binding.** Its period is 10 or 60 seconds, so it cannot express boards per hour.
