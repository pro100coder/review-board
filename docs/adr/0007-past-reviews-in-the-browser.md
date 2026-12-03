# ADR-0007: Past reviews are listed from the browser, with the server's deletion date in the page data

- **Status:** Accepted
- **Date:** 2026-12-02
- **Deciders:** project owner

## Context

An owner who wanted to reopen an old review could only find its link in an old chat. The board redesign adds a Past reviews list to the board page. The service has no accounts, and the link is the only key to a board (ADR-0004, ADR-0006). A list of the boards one person opened therefore cannot come from the server without new identity or new stored data. All boards are served from one origin, so the page's `localStorage` is shared by every board that browser opened. The list also needs the date when each board will be deleted. Until now only `build` learned that date, from the reply to its upload.

## Decision

Each board page writes one entry to `localStorage["rb:boards"]` when it opens with a vote connection. The entry is keyed by the board's URL and holds:

- the title;
- the number of cards and the tally;
- Done;
- the time it was last seen;
- `expires`.

The Past reviews drawer lists these entries. When the Worker stores a published `board.json`, it adds the board's `expires`: the date it has just set for the deletion alarm. The value overrides any `expires` that came with the upload, and the page reads it from its data. The theme choice is kept the same way, in `localStorage["rb:theme"]`.

## Consequences

- Positive: no accounts, no new server storage and no new endpoint. The server learns nothing about who opened which board.
- Positive: the deletion date on the page is the server's own, refreshed on every publish.
- Negative / trade-offs:
  - The list exists per browser and device. Clearing site data loses it.
  - A board deleted on the server stays in the list, shown as deleted and without a link, until the reader clicks Forget.
  - Anyone who can open that browser profile sees the titles and links of the boards in the list. Links are keys, so this is the same exposure as browser history.
- Follow-on work: a synced, cross-device list would need accounts. That is a separate decision.

## Alternatives considered

- **A server-side index per owner.** It needs an identity for owners, which the service deliberately does not have, and it would store who reviewed what.
- **Keep only the link in the list.** Then the drawer could not show progress or the deletion date without loading each board.
- **Read `expires` from a separate API call on page load.** That is an extra request and an extra endpoint for a value the Worker already knows when it stores the data.
