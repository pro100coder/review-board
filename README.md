# review-board

**Your AI agent proposes, you decide.** The agent lays out every change it wants to make as a before/after card on a web board. You pick Apply, Skip or Discuss on each card, and only the approved changes reach your code.

[![CI](https://github.com/pro100coder/review-board/actions/workflows/ci.yml/badge.svg)](https://github.com/pro100coder/review-board/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![A review board: a landing page hero before and after, a numbered mark with its comment, and Apply / Skip / Discuss](docs/assets/board.png)

Ask a coding agent to "improve the landing page" and you get forty edits in one diff, twelve of which you never wanted. With review-board the agent stops before touching anything. You go through its proposals with a slider over real screenshots, or a word diff for copy. You can circle the spot that bothers you, leave a comment, and send it back. The agent then implements exactly the cards you approved, with your comments as constraints.

It is a plugin for **Claude Code** and **Codex**. It works for UI and visual design, landing pages, copy, docs, config: anything you can show as "now" and "proposed".

## How it works

![Going through a board: dragging the slider, a numbered mark with a comment, Apply and Discuss, then Done](docs/assets/demo.gif)

1. **Propose.** The agent screenshots the current state, builds a prototype of each change in the same frame, and publishes a board. You get a link.
2. **Decide.** Open the link on any device. For each card, choose Apply / Skip / Discuss, comment, or draw numbered marks on Before and After. New screens show only the proposal, and a Live button runs a clickable prototype. Press Finish review.
3. **Apply.** Say "done" in the chat. The agent reads your decisions back, asks about the cards you marked Discuss, and implements only the approved ones.

## Quick start

You need Docker. Install the plugin:

```sh
# Claude Code
claude plugin marketplace add pro100coder/review-board
claude plugin install review-board@review-board

# Codex
codex plugin marketplace add pro100coder/review-board
```

Then, in a project, ask the agent in plain words:

- "Review the design of the home page on a board"
- "Propose copy fixes for the pricing page for approval"
- "Here are the changes I want: … Put them on a board first"

That is all the setup. Boards go to the public server at `review-board.pro100coder.dev`: no account, no token. The first command pulls a ~2 GB image with Playwright, which takes a minute or two once.

Walkthrough of the board and the agent's steps: [USAGE.md](USAGE.md).

## Privacy in one paragraph

Screenshots and texts on a board are uploaded to the board server and kept for 90 days after the last build, then deleted with the votes. Sign in with GitHub and your boards open only for you; otherwise anyone who has a board's link can open it and vote, and nothing lists boards, so a link cannot be guessed. Do not put secrets or confidential client work on the public server: [run your own](SELF-HOSTING.md) in a few minutes on a free Cloudflare account. Details: [PRIVACY.md](PRIVACY.md).

## Your own server

The board server is a Cloudflare Worker with R2 and Durable Objects, and it fits Cloudflare's free tier. Deploy it and point the plugin at it with one line in `~/.config/review-board/env`. Step by step: [SELF-HOSTING.md](SELF-HOSTING.md).

## What the agent runs

The skill drives three commands. Each runs in a throwaway container and prints one JSON result; exit 1 means the agent fixes something and retries.

| Command | Does |
|---|---|
| `bin/review-board init <review_dir> <title> '<groups json>'` | scaffolds `board.json` and, per group, `manifest.json`, `capture.sh`, `before/`, `after/`, `proto/` |
| `bin/review-board build <review_dir>` | validates and renders the board, uploads it, returns `url`, `expires` and `warnings`. Errors that would break the page withhold the url. A rebuild keeps the link |
| `bin/review-board decisions <review_dir>` | `yes / no / discuss / none` with comments, numbered marks drawn onto the screenshots, and `done` |

The container sees only the git repository the command runs in, so review dirs live inside the project (`design/review-<date>-<topic>/`, gitignored). How it fits together: [ARCHITECTURE.md](ARCHITECTURE.md). Decisions and their reasons: [docs/adr/](docs/adr/README.md).

## Develop

```sh
docker compose run --rm board sh -c 'node --test server/*.test.mjs worker/*.test.mjs'
```

The tests run the Worker locally under wrangler (workerd simulates R2 and Durable Objects) and open real boards in Playwright. `server/` and `worker/` are mounted into the container, so edits apply on the next run. CI runs the same command on every push and pull request. Every green push to `main` is a release `v0.YYMMDD.N` (the day, then a counter): it publishes the image to `ghcr.io/pro100coder/review-board`, writes the version into both plugin manifests, creates a GitHub Release and deploys the public server after approval.

## License

[MIT](LICENSE)
