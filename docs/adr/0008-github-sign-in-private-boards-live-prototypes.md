# ADR-0008: GitHub sign-in for private boards and live prototypes

- **Status:** Accepted
- **Date:** 2026-12-05
- **Deciders:** repo owner

## Context

Boards were made for changes to an existing interface: every card had a before and an after. The owner also wants to review interfaces designed from scratch. Those have no before. Some of them are best judged by clicking through them or watching their animations, not only from a screenshot.

A clickable prototype is HTML and script written by the agent. [ADR-0006](0006-public-board-service.md) made the public server take only data and WebP images, so that nothing uploaded could run on the service's origin and the domain could not host phishing pages. ADR-0006 also turned down GitHub sign-in, because it adds a setup step.

The owner decided two things:
- uploading runnable HTML is allowed only to people who signed in with GitHub, so that abuse can be traced to an account;
- a signed-in user's boards are private by default.

## Decision

**Cards without before.** `before` is optional on image and text cards. A card that has only the proposal shows it alone, with no slider and no word diff. Marks go on After.

**Live prototypes.** `live: true` on an image card publishes its `proto` file next to the after screenshot. The screenshot stays mandatory, because marks and decisions refer to it.
- `build` refuses any prototype that loads something other than `data:` URLs.
- A prototype is at most 5 MB, and it counts towards the board's `BOARD_MAX_MB` together with the images.
- The Worker serves a prototype at `/b/<id>/proto/<name>.html` only when the request has `Sec-Fetch-Dest: iframe`.
- The prototype's CSP holds `sandbox allow-scripts` (an opaque origin, so no cookies, storage or board API), `default-src 'none'` (no network), `form-action 'none'` and `frame-ancestors 'self'`.
- The board page frames it with `sandbox="allow-scripts"` in a Live mode of the viewer.
- The page's own CSP gains `frame-src 'self'`.

**Sign-in.** The server signs users in with the GitHub OAuth web flow (`/auth/`) when `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` are set. Without them sign-in is off.
- It keeps only the GitHub id and login. Each account has an `Account` Durable Object.
- The browser gets a 30-day `HttpOnly; SameSite=Lax` session cookie.
- The account page makes a CLI token `rbu_<github id>_<secret>`. The token never expires. A new token replaces the old one, and only its hash is stored.
- The CLI sends that token as `REVIEW_BOARD_TOKEN`.
- The admin token (`API_TOKEN`) counts as signed in, so a server without an OAuth app still takes prototypes from its admin.

**Ownership and privacy.**
- A board made with a user token belongs to that GitHub account and starts private.
- A private board's page, images, prototypes and vote API answer only to the owner's session. Anyone else gets a closed page with "Sign in with GitHub", or a 404 for the files and the API.
- The owner switches a board between private and open-by-link with a button on the board page (`PUT /b/<id>/access`).
- A build that carries a user token (`x-review-board-token` on uploads) adopts a board made without one. A board that already has an owner keeps it.
- Boards made with the admin token are owned by `admin` and stay open by link.
- Anonymous boards stay as in ADR-0006: open by link, no prototypes.
- The agent still reads decisions with the board key.

**Moderation.** Deleting a board as admin returns its GitHub owner. `PUT|DELETE /api/admin/bans/github/<id>` bans or unbans an account. A banned account cannot sign in, its token is refused, and its boards take no uploads. Creation limits stay per IP.

This supersedes two points of ADR-0006:
- "nothing uploaded can run as script on the service's origin" now holds for scripts with the origin's rights. Prototypes run, but only in an origin-less sandbox frame.
- The rejected "GitHub sign-in" alternative is now adopted. It is optional for users and required only for prototypes and private boards.

## Consequences

- Positive: greenfield screens and clickable or animated prototypes can be reviewed on the same board, by link, on any device.
- Positive: an abusive prototype is tied to a GitHub account that the admin can ban, not only to an IP.
- Positive: signed-in users get private boards without running their own server.
- Negative: the server now holds personal data (GitHub id and login) and sets cookies. PRIVACY.md says so.
- Negative: deploying the public server needs a GitHub OAuth app and its secret in Cloudflare. Until they are set, prototypes work only with the admin token.
- Negative: browsers without `Sec-Fetch-Dest` cannot open live prototypes. All current engines send it.
- Negative: a prototype must inline its fonts and images, so the agent produces larger files.
- Follow-on: per-account quotas, if per-IP limits stop being enough.

## Alternatives considered

- **Serve prototypes from a separate sandbox domain.** It isolates them without a sandbox CSP, but it needs a second domain per deployment and still lets anyone host pages.
- **Accept prototypes from anonymous boards.** No setup, but any HTML could go out under the owner's domain and nobody could be traced.
- **Record the prototype as a video or GIF.** Nothing runs, but the reviewer cannot click, and recording takes the agent time.
- **GitHub device flow for the CLI.** No copy-paste, but the CLI runs in a one-off container with no place for a polling login. The browser page and the env file reuse what the plugin already reads.
- **Short-lived CLI tokens.** Safer if one leaks, but the agent would need a refresh step. Revoking by making a new token covers a leak.

## Notes

- Code: `worker/auth.mjs` (sign-in, accounts), `worker/index.mjs` (ownership, gating, prototype serving), `server/board.mjs` (prototype checks).
- Tests: `worker/auth.test.mjs` plays GitHub with a local server. `server/new-design.test.mjs` covers cards without before and the Live view.
