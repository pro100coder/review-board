# ADR-0003: review-board boards are served and stored by a Cloudflare Worker

- **Status:** Accepted; board ids, domain and retention amended by [ADR-0004](0004-review-board-uuid-links-and-retention.md)
- **Date:** 2026-11-27
- **Deciders:** repo owner

## Context

[ADR-0002](0002-review-board-on-demand.md) runs the board server (`server/serve.mjs`) on demand in Docker on `127.0.0.1:47799`, with votes as JSON files in the review dir. That ties a board to one machine and the `~/Projects` mount. A board made by an agent on another host (Hermes, a cloud session) cannot be served, the link opens only on the owner's computer, and a link dies with the idle stop or a Docker restart.

The owner wants review-board fully serverless: boards from any project or machine, opened by link from anywhere, with nothing to keep running.

## Decision

A Cloudflare Worker (`worker/`) serves and stores every board. Each built board goes to R2 under `<board id>/` (`index.html`, `img/*.webp`). The votes (`decisions`, `comments`, `state`) live in one SQLite-backed Durable Object per board. It handles one request at a time, which replaces the local server's write queue.

`bin/review-board` stays the agent's interface. Each command is still a one-off container: `init` scaffolds locally, `build` renders locally (Playwright) and uploads, and `decisions` downloads the votes and draws the marks locally. `open` and `stop` are removed, because there is no local server to start or stop.

Access:

- Agents upload a board and read its votes with `Authorization: Bearer <API_TOKEN>`. There is one token, a Worker secret. Each machine keeps it in `~/.config/review-board/env` with `REVIEW_BOARD_URL`.
- The owner opens `/b/<id>/`. The id is 24 random base64url characters, created by the first `build` and saved in `board.json`. That id is the only key to the page and its voting API (a capability URL). Responses send `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex`.
- The voting API accepts writes only for a board that is already published, so a random id cannot create storage.

## Consequences

- Positive: a board link works from any device and does not expire. Any machine with the token and Docker can publish boards.
- Positive: nothing runs on the owner's machine between commands, and no port is taken.
- Positive: the board page and `server/shim.js` are unchanged, because the Worker serves the same `api/<collection>/<doc>` shape that the local server did.
- Negative: anyone who has a board link can vote on that board. Leaked links have to be treated like leaked documents. Cloudflare Access in front of `/b/*` is the upgrade if this becomes a problem.
- Negative: board content (screenshots of unreleased work) leaves the machine and is stored in the owner's Cloudflare account.
- Negative: the board needs a Cloudflare account, an R2 bucket, a deploy and a secret, and offline review no longer works.
- Negative: images from items removed on a rebuild stay in R2. They are not linked from anywhere, and nothing deletes boards yet.
- Removed: `server/serve.mjs`, the localhost Host check, the idle stop and `bin/review-board open|stop`. Votes are no longer files in the review dir.

## Alternatives considered

- **Keep the local server and expose it through a Cloudflare Tunnel.** The link becomes public, but the owner's machine still has to be up, and boards from other machines still don't work.
- **Render the board in the Worker from uploaded PNGs.** The local Playwright step would go away, but WebP encoding and mark drawing would need Browser Rendering or WASM codecs in the Worker. Screenshots are taken locally anyway, so rendering there costs nothing extra.
- **D1 or KV for votes.** KV is eventually consistent, and a vote could disappear after a reload. D1 works, but it is one shared database for all boards. A Durable Object per board isolates boards and serialises writes with no extra code.
- **Per-project tokens.** Not needed while one owner runs every agent. If boards from other people's agents should be accepted, add a token per project with a scope of its own board ids.
