# review-board

How to use it (in Russian): [`USAGE.md`](USAGE.md).

Approval-gated review board: the agent proposes before/after changes, you vote on a web page, and only approved items get implemented. The board is rendered by this plugin's code in Docker and published to a Cloudflare Worker (`worker/`). Boards from any project or machine open by link from anywhere, and nothing runs locally between commands. The process is in `skills/review-board/SKILL.md`. Architecture: [`ARCHITECTURE.md`](ARCHITECTURE.md), decisions in [`docs/adr/`](docs/adr/README.md).

## Install

This repo is a single-plugin marketplace for Claude Code (`.claude-plugin/marketplace.json`) and Codex (`.agents/plugins/marketplace.json`). On a machine with the harness repo, `bin/harness-plugins sync` there installs it (entry `review-board` in `config/plugins.toml`, `path = "../review-board"`). Without harness:

```sh
claude plugin marketplace add <this repo> && claude plugin install review-board@review-board
codex plugin marketplace add <this repo>
```

The plugin ships only the skill; nothing starts with a session.

The host needs `sh` and Docker. The first command builds the Playwright image, which takes a few minutes. Every machine that publishes boards needs `~/.config/review-board/env`:

```sh
REVIEW_BOARD_URL=https://review-board.pro100coder.dev
REVIEW_BOARD_TOKEN=<the Worker's API_TOKEN>
```

## Cloudflare

You do this once per account. Every command runs in the plugin's container. `CLOUDFLARE_API_TOKEN` needs Workers Scripts, R2 and Durable Objects edit rights.

```sh
export CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=…
docker compose run --rm board npx wrangler r2 bucket create review-board
docker compose run --rm board npx wrangler deploy --config worker/wrangler.jsonc
openssl rand -base64 32 | docker compose run --rm -T board npx wrangler secret put API_TOKEN --config worker/wrangler.jsonc
```

`wrangler.jsonc` serves the Worker only on the custom domain `review-board.pro100coder.dev`, a zone in the same account; `workers.dev` is off. Put that URL and the same token into `~/.config/review-board/env`. Redeploy after you change `worker/`; the deploy keeps the secret.

## Commands

Each command prints one JSON result. Exit 1 means the agent must fix something.

| Command | Does |
|---|---|
| `bin/review-board init <review_dir> <title> '<groups json>'` | scaffolds `board.json` and, per group, `manifest.json`, `capture.sh`, `before/`, `after/`, `proto/` |
| `bin/review-board build <review_dir>` | builds the board, uploads it, returns `url`, `expires` and `warnings`. Render-breaking `errors` withhold the url. A rebuild keeps the link and moves `expires` forward |
| `bin/review-board decisions <review_dir>` | `yes / no / discuss / none` with comments, numbered marks drawn to png, and `done` |

The board id is a random UUID (122 random bits), saved in `board.json` on the first build. The link `<REVIEW_BOARD_URL>/b/<uuid>/` is the only key to the board and its votes: nothing lists boards, so another review cannot be found by guessing. Share the link like a private document. The Worker deletes a board, its images and its votes 90 days (`RETENTION_DAYS`) after its last build. Uploads and reading the votes need the token. Review dirs must be under `~/Projects` (or `$REVIEW_BOARD_ROOT`): the container mounts that folder at the same path.

## Develop

```sh
docker compose run --rm board sh -c 'node --test server/*.test.mjs worker/*.test.mjs'
```

The tests run the Worker locally with wrangler (workerd simulates R2 and the Durable Object) and open the boards in Playwright. `server/` and `worker/` are mounted, so edits apply on the next command. Skill changes reach Claude Code and Codex after a plugin update, because both install a copy of the plugin.
