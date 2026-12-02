# ADR-0001: review-board as a plugin with its own MCP server and local board

- **Status:** Accepted; the MCP server and its per-session runtime are superseded by [ADR-0002](0002-review-board-on-demand.md)
- **Date:** 2026-11-18
- **Deciders:** repo owner

## Context

The review-board skill built a before/after board and published it as a Claude Artifact. Votes and comments lived in the Artifact's database (`window.claude.use("db")`) and could only be read back through the Claude-only `ArtifactData` tool. Codex and other agents could neither publish the board nor read the decisions, and each model followed the six-step process slightly differently, so the board was not predictable across models. Only the owner votes; nobody else needs the link.

## Decision

review-board becomes a plugin in this repo's local marketplace (`plugins/`). The plugin ships a thin skill and an MCP server with four tools: `init_board`, `build_board`, `open_board` and `get_decisions`. The model still makes the screenshots, prototypes and manifests; the server only validates, renders, serves and stores.

- **Runtime.** `bin/review-board-mcp` (sh) starts the server over stdio in Docker for each client session. It publishes the board on the first free port in `127.0.0.1:47800-47899` and mounts `~/Projects` read-write at the same path, so the tools take plain absolute paths. The image holds only dependencies; the server code is mounted read-only.
- **Storage.** The board page talks to the server through the same `window.claude.use` interface it was written for (an injected shim). Votes go to `decisions.json`, `comments.json` and `state.json` (the «Готово» flag) inside the review dir.
- **Validation.** Only render-breaking problems are errors and withhold the url: a missing file, a duplicate id, invalid JSON, before/after of different widths, or a text item without strings. Everything else is a warning.
- **Distribution.** Manifests for Claude Code and Codex. `bin/harness-plugins` accepts `path = "<folder>"` as well as `repo`. Other MCP clients use the README's `mcpServers` block.

## Consequences

- Positive: any MCP client gets the same board and the same decision format, and no hosting or account is needed.
- Positive: the decisions sit next to the proposals in the review dir, so they survive restarts and can be inspected by hand.
- Negative: the container can write anywhere under `~/Projects`. Review dirs outside it (such as Claude's scratchpad) are refused, and project-less reviews go to `~/Projects/_reviews/`.
- Negative: the board link changes when a new session picks another port. `open_board` serves the same board again.
- Negative: two sessions starting at the same instant can race for one port; the second one fails to start.
- Negative: the first start builds a Playwright image. `review-board-mcp --build` builds it ahead of time; Codex's startup timeout is set to 600 s.
- Removed: Artifact publishing and sharing with other voters. Old Artifact boards are not migrated.

## Alternatives considered

- **Keep Claude Artifacts.** This is Claude-only, so the main goal (any model) fails.
- **One long-running HTTP MCP service.** It gives stable links, but the owner chose per-session stdio so that nothing has to be kept running.
- **Hosted board (Cloudflare Pages with D1/KV).** It would allow other voters, but it needs auth and hosting, and only the owner votes.
- **Upload images as base64 through tool calls.** Not filesystem-bound, but costly in tokens and unreliable for models to produce.
- **Strict validation that refuses any schema deviation.** The owner chose to keep warnings soft.
- **The MCP server also takes the screenshots.** The owner kept capture with the model; predictability comes from the fixed renderer and validation.
