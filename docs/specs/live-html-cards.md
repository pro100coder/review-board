# Spec: live HTML cards, only after GitHub sign-in

- **Status:** Implemented (ADR-0008)
- **Date:** 2026-12-02
- **Needs:** ADR-0008 (0007 was taken), which supersedes the "no uploaded HTML" and "no GitHub sign-in" points of [ADR-0006](../adr/0006-public-board-service.md)

## Goal

A board can show a before/after pair as live, interactive HTML instead of screenshots. Only a caller who signed in with GitHub may upload HTML. Everything else works as today.

## Why it is safe enough to reverse ADR-0006

ADR-0006 dropped uploaded HTML so the domain would not become free phishing hosting. This spec keeps that risk closed in other ways:

- The HTML runs in an opaque origin, so it cannot reach the board's API.
- It cannot be opened as a top-level page by link.
- It has no network, so a fake form cannot send anything anywhere.
- Every upload is tied to a GitHub login that is shown on the board.

## Decisions

### Card

- New item kind: `kind:"html"`. `before` and `after` name HTML files, such as `html/x.html`.
- Optional height `h`, in pixels, default 600. The width comes from the item's existing `viewport`.
- The board shows the card like the image cards: two iframes stacked, with the existing slider over them, and scale-to-fit. Both iframes stay interactive in their visible part, because `clip-path` also clips hit-testing.

### Upload and storage

- `PUT /api/boards/<id>/html/<name>.html` stores one file in R2, next to the images. Each file is at most **256 KB**, and it counts toward `BOARD_MAX_MB`.
- `cleanBoard` accepts `kind:"html"` only if each file it references was uploaded to this board.
- Retention and deletion work as for images: 90 days, and `DELETE /api/boards/<id>` removes the files.

### Serving and isolation

`GET /b/<id>/html/<name>.html` serves the file on the same domain:

- It sends `Content-Security-Policy: sandbox allow-scripts`, with no `allow-same-origin`, `allow-forms`, `allow-top-navigation` or `allow-popups`. The document gets an opaque origin.
- The same CSP blocks all network access: `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; frame-ancestors 'self'; base-uri 'none'`.
- It answers only when `Sec-Fetch-Dest: iframe`. Any other value, or a missing header, gets 404, so a link to the file shows nothing as a top-level page.
- It also gets the existing `PRIVATE` headers: no-store, no-referrer, noindex and nosniff.
- The board page's own CSP gets `frame-src 'self'`. Its `script-src` stays nonce-only.

### GitHub sign-in

- **CLI:** `bin/review-board login` runs GitHub's OAuth **device flow** and asks for **no scopes**, so the token only proves who the user is. The token is saved as `REVIEW_BOARD_GITHUB_TOKEN` in `~/.config/review-board/env`.
- **client_id:** The CLI gets the OAuth App's `client_id` from the Worker (`GET /api/config`). The Worker reads it from the `GITHUB_CLIENT_ID` var, so a self-hosted server has one place to set it. If the var is unset, HTML is turned off: `/api/config` says so, and HTML uploads get **501**.
- **Check:** Every HTML upload needs the board key (`Authorization: Bearer <key>`) and the GitHub token (`X-GitHub-Token`). The Worker checks the token with `GET https://api.github.com/user`.
  - A missing or invalid token gets **401**, with an error that names `bin/review-board login`.
  - On the first HTML upload, the Board DO stores the GitHub login.
  - A later upload from a different login gets **403**.
- **Who may sign in:** any GitHub user. There is no allowlist.
- **Existing boards:** HTML can be added to a board that was made before sign-in, because the check runs on each upload, not when the board is created.

### Attribution

The board shows "HTML by @login" on boards that have HTML. `PRIVACY.md` must say that the GitHub login of the person who uploaded HTML is stored with the board and shown on it.

### Skill behaviour

When the agent wants to propose HTML but there is no token, or the Worker answers 401 or 501, it falls back to today's flow. It renders the HTML to WebP with Playwright and adds one line to its reply: `! bin/review-board login` turns on live HTML. The review is never blocked.

### Anti-abuse

- 256 KB per HTML file, plus the existing `BOARD_MAX_MB` and hourly IP limit.
- **Not included, by decision:** banning a GitHub login, a minimum account age, and an hourly limit per login. A reported author can only be stopped with the existing IP ban or by deleting the board.

## Tests (same change)

- Rewrite `worker/worker.test.mjs:98` ("no uploaded HTML"). The new rule: HTML is served only from `/html/`, only to iframes, and only with the sandbox CSP. The board page still has no script from the data.
- Uploads: 401 with no token or a bad token (mock `api.github.com/user`), 403 for a different login, 413 over 256 KB, 501 without `GITHUB_CLIENT_ID`.
- Serving: 404 without `Sec-Fetch-Dest: iframe`, and the exact CSP header.
- `cleanBoard`: `kind:"html"` is rejected when it references a file that was never uploaded.
- Rendering: an html card gives two iframes and the slider, and "HTML by @login" is shown.
- CLI: the device flow saves the token; `build` falls back to WebP and prints the hint when the server answers 401.

## Docs to update

- New `docs/adr/0007-…md`, which supersedes the matching points of ADR-0006.
- `ARCHITECTURE.md`, `PRIVACY.md`, `SELF-HOSTING.md` (OAuth App and `GITHUB_CLIENT_ID`), `skills/review-board/SKILL.md`, and `skills/review-board/reference/items.md`.

## Before implementation, owner only

Register a GitHub OAuth App with **Device Flow enabled**, and set `GITHUB_CLIENT_ID` in the Worker's vars. No client secret is needed.

Done 2026-12-09: the app is registered, `client_id` is `Ov23liU7Dzen9QQd4ljB`, and device flow answers with a `user_code`. The id goes into `vars` in `worker/wrangler.jsonc` with the implementation, because a deploy resets vars to the file.

## Delivery

Do the work on a separate branch and open a PR. Every green push to `main` releases and deploys automatically.
