# Architecture

review-board is a plugin for Claude Code and Codex: a skill, the board code (Node, Playwright) and a Cloudflare Worker. The repo is also the plugin's marketplace. Install and usage are in README.md and USAGE.md.

## Modules and data flow

- `skills/review-board/` — the process the agent follows: propose before/after items, publish the board, wait for votes, apply only the approved ones.
- `bin/review-board` — the skill's only entry point. `init | build | decisions` each run as a one-off Docker container (`compose.yaml` service `cli`).
- `server/` — board code run by the container: `cli.mjs` (commands), `board.mjs` (validate and render the manifests in a review dir), `board.template.html` and `shim.js` (the page and its link to the Worker API).
- `worker/` — the Cloudflare Worker. It serves each board's page and images from R2 and keeps the owner's votes in one Durable Object per board.

`build` renders a review dir and uploads it to the Worker; the reply is the board's UUID link and the date it expires. The owner votes on the page. `decisions` reads the votes back and draws the marks onto the local screenshots. Nothing runs locally between commands.

## External dependencies / integrations

- Docker, for the board image (`mcr.microsoft.com/playwright`, with wrangler).
- Cloudflare Workers, R2 and Durable Objects, on `review-board.pro100coder.dev`.
- Claude Code and Codex CLIs, which install the plugin from this repo's marketplace manifests.

## Notable design decisions

- [ADR-0001](docs/adr/0001-review-board-mcp-plugin.md) — review-board as a plugin with its own MCP server and a local board instead of Claude Artifacts.
- [ADR-0002](docs/adr/0002-review-board-on-demand.md) — review-board runs on demand from the skill instead of as an MCP server started with every session.
- [ADR-0003](docs/adr/0003-review-board-on-cloudflare.md) — boards are served and stored by a Cloudflare Worker, so boards from any project or machine open by link.
- [ADR-0004](docs/adr/0004-review-board-uuid-links-and-retention.md) — boards live at a UUID link on review-board.pro100coder.dev and are deleted 90 days after their last build.
- [ADR-0005](docs/adr/0005-review-board-own-repository.md) — review-board lives in its own repository, which is also its marketplace.
