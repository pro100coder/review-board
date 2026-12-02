# Using review-board

The agent does not change your project right away. First it lays out its proposals as "before / after" cards on a board. You decide on each one: Apply, Skip or Discuss. Only what you approve reaches the project. This works for design, copy, docs and anything else that is easy to show as "now" and "proposed".

The board is built by the plugin's code in Docker and served by a board server, the public one unless you [set up your own](SELF-HOSTING.md). It looks the same whether Claude Code, Codex or any other agent with a shell made it. The link opens anywhere, including your phone. Nothing runs locally: each agent command starts a container and stops it.

## Before the first run

1. Install the plugin ([README](README.md#quick-start)).
2. Have Docker running. The first command pulls the image with Playwright (about 2 GB, once).
3. Optional: to use your own server, put its address (and admin token, if you want to skip the public limits) into `~/.config/review-board/env`:

   ```sh
   REVIEW_BOARD_URL=https://review-board.example.com
   REVIEW_BOARD_TOKEN=<that server's API_TOKEN>
   ```

The agent runs the commands from your project. The container sees only that project's git repository (or the current folder), and the review folder is created inside it.

## Start a review

Ask the agent in plain words, for example:

- "Review the home page design on a board"
- "Propose landing page copy fixes for approval"
- "Here is my list of changes: … Put them on a board"

The agent restates the goal and the review aspects in one line and creates `design/review-<date>-<topic>/` in the project. Without a project, it uses `~/.local/share/review-board/<topic>/`. It then prepares screenshots and prototypes, builds the board and sends you a link like `https://review-board.pro100coder.dev/b/<uuid>/`. The link is the key: whoever has it can vote, and it cannot be guessed. Do not post it anywhere public. The agent then stops and waits for you.

## Working with the board

**A card** shows the element, the problem and the proposal. A visual card has four modes: Before, Compare (a slider over the two screenshots), Side by side and After. A text card shows two blocks, Now and Proposed, with a word diff.

**Decision.** Each card has three buttons: Apply, Skip, Discuss. Click the selected one again to clear it.

**Comments.** Use the comment box for details like "yes, but a darker color". Send with ⌘/Ctrl+Enter or the Add button. The agent receives the text verbatim and follows it when implementing.

**Marks** show which spot of a screenshot a remark is about.
1. Press Mark.
2. Circle the spot on Before or After, or click a point.
3. Write what is wrong (a mark cannot be saved without a comment) and press Save.

Each mark gets its own number. Esc closes an unfinished mark; a second Esc turns drawing off.

**Navigation.**
- Filters at the top: All, Undecided, Apply, Discuss, High.
- The section list on the left: groups of cards.
- Previous / Next in the corner, or the K and J keys.

**Done** at the top: press it when you have gone through every card. Press again to clear it.

Everything is saved at once, so you can close the tab at any time. Decisions are stored on the board server, not in the browser. A board lives 90 days after its last build and is then deleted with its decisions; a rebuild extends it.

## Hand the decisions back

Write "done" (or similar) in the chat. The agent then:
1. reads the decisions from the board, with comments and numbered marks drawn onto the screenshots;
2. asks you separately about Discuss cards and cards without a decision;
3. implements only the Apply cards, under the project's own rules: tests, checks, a separate branch.

Push, deploy and merge requests happen only after a separate "yes" from you.

## What is in the review folder

| Path | What it is |
|---|---|
| `board.json` | board title, groups, and the board's `id` (from the link) and `key` (for uploads and reading votes) |
| `<group>/manifest.json`, `before/`, `after/`, `proto/`, `capture.sh` | cards, screenshots, prototypes and the commands to re-shoot them |
| `marks/` | screenshots with your marks drawn on them, for the agent |
| `out/board.json`, `out/img/` | what gets uploaded: the board's data and WebP images |
| `out/index.html` | a local preview of the board (voting works only at the link) |

The agent adds the review folder to the project's `.gitignore`, so the key never lands in git. To forget a review, delete the folder. The server copy and the votes are deleted by themselves 90 days after the last build.

## Troubleshooting

| Symptom | What to do |
|---|---|
| The first command is silent for a long time | Docker is pulling or building the image with Playwright, once |
| `review_dir must be an absolute path under …` | the review folder is outside the project the agent runs in. The error names the allowed folder; set `REVIEW_BOARD_ROOT` to allow another one |
| `cannot reach the board server …` | no network, or `REVIEW_BOARD_URL` points to a server that is down |
| `… 401 … REVIEW_BOARD_TOKEN …` | the token in `~/.config/review-board/env` is not that server's `API_TOKEN`. Remove it to publish as a public user |
| `… 429 … boards per hour …` | the public server's limit per address. Wait an hour, or use your own server |
| `… 403 … public uploads are off …` | that server is private. Set its `REVIEW_BOARD_TOKEN`, or use another server |
| `…/board.json exists; pick another review dir` | a board with that folder already exists. Ask the agent for another name, or delete the old folder |
| `board not built yet: run build` | ask the agent to build the board |
| The link answers `{"error":"not found"}` | the board was deleted (90 days after its last build). The next `build` publishes it again under a new link; the old decisions do not come back |
| Codex runs an old version of the plugin | Codex keeps a copy of the plugin. Reinstall it after an update |

How it works and why: [ARCHITECTURE.md](ARCHITECTURE.md) and [docs/adr/](docs/adr/README.md).
