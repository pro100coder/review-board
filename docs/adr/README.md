# Architecture Decision Records

This directory captures the load-bearing architectural decisions for review-board. Each record explains *why* a choice was made, what alternatives were weighed, and what follows from it — the kind of context that's invisible in the code itself and expensive to re-derive six months later.

## When to add an ADR

Write a new ADR when a change meets **any** of the following:

- Introduces, replaces, or removes a runtime process, container, or external dependency (e.g. adding Redis, swapping SQLite for Postgres, dropping the worker).
- Changes how data is persisted or modelled at the schema level (new tables with non-obvious cardinality, new storage format, new index strategy that callers must understand).
- Alters a cross-cutting pipeline contract: stage ordering, idempotency rules, job-queue mechanics, cache-key derivation.
- Adds a pluggable interface / backend split (e.g. a new `stub` vs. `real` implementation boundary).
- Locks in an API-shape convention that the frontend and backend must both honour (casing, error envelope, pagination style).
- Changes build, deployment, or dev-loop expectations (e.g. abandoning Docker-only dev, adding a second frontend bundle).

A bug fix, refactor, or feature that slots into existing patterns does **not** need an ADR.

## How to add one

1. Copy the next free number. Filenames are `NNNN-kebab-case-title.md`.
2. Use the template at [0000-template.md](0000-template.md).
3. Update the [index](#index) below with a one-line entry.
4. Supersede rather than rewrite: if a new decision replaces an old one, mark the old record `Superseded by ADR-NNNN` and link both ways. Never delete an accepted ADR — the reasoning behind an abandoned path is as valuable as the reasoning behind the current one.

## Status values

- **Proposed** — written up, not yet agreed.
- **Accepted** — in force; reflects the code today.
- **Superseded** — replaced by a later ADR (link it).
- **Deprecated** — no longer followed but not yet fully removed from the code.

## Index

| # | Title | Status |
|---|-------|--------|
| [0001](0001-review-board-mcp-plugin.md) | review-board as a plugin with its own MCP server and local board | Accepted (MCP server superseded by 0002) |
| [0002](0002-review-board-on-demand.md) | review-board runs on demand from the skill instead of as an MCP server | Accepted (local board server superseded by 0003) |
| [0003](0003-review-board-on-cloudflare.md) | review-board boards are served and stored by a Cloudflare Worker | Accepted (ids, domain and retention amended by 0004) |
| [0004](0004-review-board-uuid-links-and-retention.md) | review-board boards live at a UUID link on review-board.pro100coder.dev for 90 days | Accepted (upload access and domain config amended by 0006) |
| [0005](0005-review-board-own-repository.md) | review-board lives in its own repository, which is also its marketplace | Accepted |
| [0006](0006-public-board-service.md) | review-board is a public board service with per-board keys and server-rendered pages | Accepted (no uploaded HTML and no GitHub sign-in superseded by 0008) |
| [0007](0007-past-reviews-in-the-browser.md) | Past reviews are listed from the browser, with the server's deletion date in the page data | Accepted |
| [0008](0008-live-html-cards-after-github-sign-in.md) | Live HTML cards, uploaded only after a GitHub sign-in | Accepted |
