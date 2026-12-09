# ADR-0008: Live HTML cards, uploaded only after a GitHub sign-in

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** repo owner
- **Supersedes:** the "only data is uploaded" (no uploaded HTML) point and the rejected "GitHub sign-in" alternative of [ADR-0006](0006-public-board-service.md)

## Context

[ADR-0006](0006-public-board-service.md) stopped serving uploaded HTML, so the public domain would not become free hosting for phishing pages, and it rejected a GitHub sign-in so the plugin would need no setup. Since then, proposals for interactive things (menus, forms, hover states, animations) lose most of their meaning as two screenshots. The owner wants such a card to be the live page, while the domain stays useless for phishing and the common case stays setup-free.

Spec: [docs/specs/live-html-cards.md](../specs/live-html-cards.md).

## Decision

A board may hold `kind:"html"` cards whose before and after are HTML files, shown live in two stacked iframes under the slider. Only a caller signed in with GitHub can upload them. Everything else stays as ADR-0006 describes.

- **Isolation.** `GET /b/<id>/html/<name>.html` answers only to `Sec-Fetch-Dest: iframe`; any other request gets 404, so a link to the file shows nothing as a page. It is sent with `Content-Security-Policy: sandbox allow-scripts` (no `allow-same-origin`, forms, popups or top navigation), so the document has an opaque origin and cannot reach the board's API, and with a CSP that blocks all network (`default-src 'none'`, `connect-src 'none'`, `form-action 'none'`, `frame-ancestors 'self'`), so a fake form cannot send anything. The board page's iframes also carry `sandbox="allow-scripts"`. The board page's CSP gains `frame-src 'self'`; its `script-src` stays nonce-only.
- **Upload.** `PUT /api/boards/<id>/html/<name>.html` needs the board key and `X-GitHub-Token`. The Worker checks the token with `GET https://api.github.com/user`. A missing or invalid token gets 401 naming `bin/review-board login`. The first HTML upload stores the login in the Board Durable Object; another login gets 403. Each file is at most 256 KB and counts toward `BOARD_MAX_MB`, not `BOARD_MAX_IMAGES`. `board.json` may name only HTML files uploaded to that board.
- **Attribution.** The Worker adds `htmlBy` (the stored login) to the published data of a board with HTML cards; the page shows "HTML by @login". The value from the agent's data is dropped.
- **Sign-in.** `bin/review-board login` runs GitHub's OAuth device flow with no scopes, so the token only proves who the user is. The `client_id` comes from the server (`GET /api/config`, from the `GITHUB_CLIENT_ID` var), so a self-hosted server has one place to set it. The token is saved as `REVIEW_BOARD_GITHUB_TOKEN` in `~/.config/review-board/env` (mode 0600); only `login` mounts that folder into the container.
- **Off switch.** Without `GITHUB_CLIENT_ID`, `/api/config` says HTML is off and HTML uploads get 501.
- **Never blocking.** With no token, or when the server answers 401 or 501 to an HTML upload, `build` shoots each HTML card at 2x in its own frame (390 px wide for `viewport: "mobile"`, 1280 px otherwise; `h` px tall, 600 by default), publishes the shots as image cards and returns a `hint` that the agent passes on.

## Consequences

- Positive: interactive proposals can be tried on the board instead of being described.
- Positive: a phishing page cannot work here: it does not open as a page, it cannot send what is typed into it, and it carries the uploader's GitHub login.
- Positive: nothing changes for users who never sign in: their HTML cards arrive as screenshots.
- Negative: the Worker now calls `api.github.com` on each HTML upload, so GitHub being down blocks live HTML (the agent then sees the error, not a fallback).
- Negative: HTML cards have no marks (marks are drawn onto screenshots) and no side-by-side mode.
- Negative: a reported author can only be stopped with the existing IP ban or by deleting the board: no ban per login, no minimum account age and no hourly limit per login, by decision.
- Negative: the device flow needs a GitHub OAuth App per server (no secret), registered by the server's owner.
- Negative: `/user` accepts any valid GitHub token, not only one issued to this app (checking the app needs the client secret). The login is still a real GitHub account, but the token goes to whichever server `REVIEW_BOARD_URL` names, so a hostile server could replay it elsewhere for its scope-less lifetime.
- Negative: browsers that send no `Sec-Fetch-Dest` (Safari before 16.4) show HTML cards as empty frames.

## Alternatives considered

- **Serve HTML from a separate sandbox domain.** Isolation by origin without a CSP sandbox, but a second domain to buy and configure, and a phishing page would still open there as a top-level page.
- **No sign-in, only the sandbox.** No setup at all, but every abusive page would be anonymous, so the only tools left would be IP bans.
- **Allowlist of GitHub logins.** Tighter, but the owner would approve every user, which defeats a public service.
- **OAuth web flow with a client secret.** Needs a callback and a secret in the Worker; the device flow fits a CLI and needs neither.
