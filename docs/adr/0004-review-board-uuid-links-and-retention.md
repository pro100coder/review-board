# ADR-0004: review-board boards live at a UUID link on review-board.pro100coder.dev for 90 days

- **Status:** Accepted; upload access (one token → per-board keys) and the domain config amended by [ADR-0006](0006-public-board-service.md)
- **Date:** 2026-11-29
- **Deciders:** repo owner

## Context

[ADR-0003](0003-review-board-on-cloudflare.md) put boards on a Cloudflare Worker at `review-board.pasha-busel.workers.dev`. Each board's link used a random base64url id, and boards were stored forever. The owner asked for three things:

- the Worker on its own domain, `review-board.pro100coder.dev`, with `workers.dev` off;
- reviews reachable only by the review's UUID, so the site needs no login and other reviews cannot be found by guessing;
- reviews kept for three months.

## Decision

- The Worker is served only on the custom domain `review-board.pro100coder.dev` (zone in the same account): `routes` with `custom_domain: true` and `workers_dev: false` in `wrangler.jsonc`.
- A board id is a random UUID v4, from `crypto.randomUUID()`, created by the first `build` and kept in `board.json`. The Worker accepts no other id format, and nothing lists boards. A `board.json` that still holds an id in the old format gets a new UUID on its next build.
- Every publish of a board's page sets that board's Durable Object alarm to `RETENTION_DAYS` (90) days ahead and returns the date as `expires`. When the alarm fires, it deletes the board's R2 objects (page and images) and the object's storage (votes). A rebuild moves the date forward. The count starts from the last build, not from the last vote.

## Consequences

- Positive: a UUID has 122 random bits. Without a listing, guessing a live board is infeasible, so the site can stay public without accounts.
- Positive: the alarm also removes images left over from items deleted on a rebuild, which ADR-0003 listed as a gap. Retention lives in code and is tested locally. It is not a bucket setting that can drift.
- Negative: an unread board is gone after 90 days, decisions included. The agent has to read `decisions` before then. `build` prints `expires` so that the date reaches the user.
- Negative: anyone who has a link can still vote. A UUID protects against guessing, not against a leaked link.
- Follow-on: the new domain depends on the `pro100coder.dev` zone staying in this account.

## Alternatives considered

- **Keep the 24-character base64url id.** It is just as hard to guess (144 bits), but the owner asked for UUIDs, and the format check is simpler.
- **An R2 lifecycle rule for 90 days.** It would delete the page and images but not the votes in the Durable Object. It would also be account configuration outside the repo, with no local test.
- **Cloudflare Access in front of `/b/*`.** That is real authentication, but every reviewer would need to log in, which the owner explicitly did not want.
- **Rate-limiting guesses.** With 122 random bits, guessing already fails without it, so a limit would add nothing.
