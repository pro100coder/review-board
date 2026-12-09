# Architecture

review-board is a plugin for Claude Code and Codex. It has three parts: a skill, the board code (Node, Playwright) that runs in a one-off container, and a board server (a Cloudflare Worker). The repo is also the plugin's marketplace. Install and usage: README.md and USAGE.md. Running your own server: SELF-HOSTING.md.

## Modules and data flow

- `skills/review-board/` is the process the agent follows: propose before/after items, publish the board, wait for votes, apply only the approved ones.
- `bin/review-board` is the skill's only entry point. Each of `init | build | decisions | login` runs as a one-off Docker container (`compose.yaml` service `cli`). The only folder the container sees is the git repo the command runs in; `login` also sees the folder of `~/.config/review-board/env`, where it saves the GitHub token.
- `server/` is the board code the container runs:
  - `cli.mjs` holds the commands and talks to the board server, and runs GitHub's device flow for `login`;
  - `board.mjs` validates the manifests in a review dir, encodes the shots to WebP, copies HTML cards (or shoots them, when they cannot go up live) and draws marks;
  - `render.mjs` and `board.template.html` make the page, used both for the local preview and by the Worker;
    the page also keeps the reader's theme and a list of past reviews in the browser's localStorage;
  - `shim.js` connects the page to the server's vote API.
- `worker/` is the board server, a Cloudflare Worker:
  - it creates boards and checks their keys;
  - it renders each page from the board's JSON and serves its images from R2;
  - it takes HTML cards only from a GitHub login (checked with `api.github.com/user`, one login per board) and serves them only into the page's iframes, sandboxed to an opaque origin with no network;
  - it adds the board's deletion date (`expires`) to the stored JSON, so the page can show it;
  - it keeps the votes in one `Board` Durable Object per board;
  - it counts board creations and bans in one `Limiter` Durable Object per client address.

`build` renders a review dir into `out/board.json`, `out/img/*.webp` and `out/html/*.html`. On the first build it asks the server for a board (`id` and `key`, both saved in the review dir's `board.json`). It then uploads the HTML (with `REVIEW_BOARD_GITHUB_TOKEN`), the images, then the data, and replies with the board's UUID link and the date it expires. The owner votes on the page. `decisions` reads the votes back with the board's key and draws the marks onto the local screenshots. Nothing runs locally between commands.

## External dependencies / integrations

- Docker. The image (`mcr.microsoft.com/playwright` with wrangler) is published as `ghcr.io/pro100coder/review-board:<version>` and built locally when it cannot be pulled.
- Cloudflare Workers, R2 and Durable Objects. The public instance is `review-board.pro100coder.dev`; anyone can deploy their own.
- GitHub Actions: tests on push and PR; every green push to `main` is a release `v0.YYMMDD.N`: the image, the version in both manifests, a tag, a Release and the gated deploy of the public instance.
- Claude Code and Codex CLIs, which install the plugin from this repo's marketplace manifests.
- GitHub OAuth (device flow, an OAuth App per server, no scopes, no secret) for `login`, and `api.github.com/user`, which the Worker asks on each HTML upload.

## Notable design decisions

- [ADR-0001](docs/adr/0001-review-board-mcp-plugin.md): review-board as a plugin with its own MCP server and a local board instead of Claude Artifacts.
- [ADR-0002](docs/adr/0002-review-board-on-demand.md): review-board runs on demand from the skill, not as an MCP server started with every session.
- [ADR-0003](docs/adr/0003-review-board-on-cloudflare.md): boards are served and stored by a Cloudflare Worker, so boards from any project or machine open by link.
- [ADR-0004](docs/adr/0004-review-board-uuid-links-and-retention.md): boards live at a UUID link and are deleted 90 days after their last build.
- [ADR-0005](docs/adr/0005-review-board-own-repository.md): review-board lives in its own repository, which is also its marketplace.
- [ADR-0006](docs/adr/0006-public-board-service.md): a public board service with per-board keys, server-rendered pages, limits, and one mounted project folder.
- [ADR-0007](docs/adr/0007-past-reviews-in-the-browser.md): past reviews are listed from the browser's localStorage, and the Worker puts the deletion date into the page data.
- [ADR-0008](docs/adr/0008-live-html-cards-after-github-sign-in.md): live HTML cards, sandboxed in iframes, uploaded only by a GitHub login that the board then shows.
