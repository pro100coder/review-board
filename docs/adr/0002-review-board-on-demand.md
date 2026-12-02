# ADR-0002: review-board runs on demand from the skill instead of as an MCP server

- **Status:** Accepted; the local board server is superseded by [ADR-0003](0003-review-board-on-cloudflare.md)
- **Date:** 2026-11-25
- **Deciders:** repo owner

## Context

[ADR-0001](0001-review-board-mcp-plugin.md) shipped review-board as an MCP server that `bin/review-board-mcp` started over stdio in its own Docker container. Claude Code (and Codex) start every enabled plugin's MCP servers when a session opens, whether or not the tools are used; MCP has no start-on-first-call. With many terminals open, the owner had 14 containers running (about 0.9 GB of RAM) for a tool used in almost none of those sessions. Per-session ports also changed the board link between sessions, and two sessions starting at once could race for a port.

The owner's requirement: review-board starts only when a review is explicitly invoked.

## Decision

The plugin ships only the skill. The skill calls `bin/review-board init|build|open|decisions|stop`. Each command is a one-off container of the `server` compose service that runs `server/cli.mjs` and prints one JSON result (exit 1 = fix and retry). `build` and `open` also start the board server (`server/serve.mjs`, `127.0.0.1:47799`), the only long-lived process. It stops:

- by itself after `IDLE_MINUTES` (120) without a request; there is no restart policy, so it stays down;
- when `decisions` reports `done` (the owner pressed «Готово»);
- on `bin/review-board stop`.

Every request to the board server must carry a localhost Host header, or it answers 403. Otherwise a web page could write votes through DNS rebinding.

## Consequences

- Positive: nothing runs in a session that never reviews. Between reviews, no container runs at all.
- Positive: one fixed port gives stable board links, and there is no port race.
- Positive: Codex and any agent with a shell use the same commands. No MCP client config is needed.
- Negative: each command pays a container start (about 1 s), which is slower than a resident MCP tool call.
- Negative: the board server is shared. `decisions` with `done`, or `stop`, also stops a board another session is showing at that moment; that session's `open` brings it back at the same link.
- Negative: the agent learns the commands from the skill, not from MCP tool schemas. The skill has to name the plugin dir (two levels above the skill's directory).
- Removed: the MCP server, `bin/review-board-mcp`, `.codex-mcp.json` and the `nc` dependency.

## Alternatives considered

- **One shared HTTP MCP server (`restart: unless-stopped`).** It was briefly implemented in this change. It gave one container instead of one per session, but it still ran all the time, which breaks the requirement.
- **Keep per-session stdio containers.** The cost grows with every open terminal.
- **Disable the plugin by default and enable it per project.** It needs no code change, but the tool is then missing where a review is suddenly wanted, and enabled projects still start it in every session.
- **A stdio shim that answers the MCP handshake and starts Docker on the first tool call.** It still needs a process per session and a hand-written MCP handshake in sh, because the host has no runtime to run the SDK.
