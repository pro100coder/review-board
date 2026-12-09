---
name: review-board
description: Approval-gated review. Proposes changes to design, copy or anything the prompt names as before/after cards on an interactive web board (slider or text diff, Apply / Skip / Discuss, comments, marks), then applies only what the user approved. Use when asked to review anything visual (design, UI, layout, page, screen); when asked to review, audit or redesign anything «на согласование» or «через форму», or to build such a board or form for a task; or to read back and apply the decisions from a board.
---

# Review board

The **gate**: the target stays untouched until the user's decisions come back from the board. Proposals live beside the target as screenshots, prototypes and text. Only items marked Apply reach the source.

The board is run by `bin/review-board` of this plugin (the plugin dir is two levels above this skill's directory). It renders the board locally and publishes it to a board server, which serves it and stores the votes: the public one at review-board.pro100coder.dev unless the user set up their own. You make the proposals. Each command is a one-off container, and nothing keeps running. Every command prints one JSON result; exit 1 means fix and retry:

```sh
<plugin dir>/bin/review-board init <review dir> "<title>" '{"<group>": "<label>"}'
<plugin dir>/bin/review-board build <review dir>
<plugin dir>/bin/review-board decisions <review dir>
```

Item schema: `reference/items.md`. Subagent briefs: `reference/brief.md`.

**Config.** None is needed. `~/.config/review-board/env` may set `REVIEW_BOARD_URL` (the user's own server) and `REVIEW_BOARD_TOKEN` (its admin token). If `build` fails with a 401, a 403, a 429 or `cannot reach the board server`, stop and tell the user the error: the server, its limits and the token are theirs to sort out (the plugin's SELF-HOSTING.md).

**Live HTML.** An `html` card shows the before and after pages live on the board, so the user can click, hover and type in them. It goes up live only after the user signed in with GitHub once: `<plugin dir>/bin/review-board login` (interactive: GitHub asks them to enter a code, so the user runs it, as `! <plugin dir>/bin/review-board login`; never run it yourself). Without a sign-in, `build` still publishes: it shoots each html card and returns a `hint`. Then add one line to your reply: `! <plugin dir>/bin/review-board login` turns on live HTML. Never wait for the sign-in. A 403 on an HTML upload means another GitHub login already put HTML on this board: tell the user.

**Paths.** Run the commands from the project. They see only one folder, mounted at the same path: the git repo you run them in (or the current folder outside git). The review dir must live under it: `design/review-<YYYY-MM-DD>-<slug>/` inside the project. With no project (the current folder is the home dir), use `~/.local/share/review-board/<slug>/`. Pass absolute paths; an error names the folder that is allowed.

**Privacy.** On the public server the board's screenshots and text are stored by a third party for 90 days and open to anyone with the link. If the user's material is confidential (unreleased client work, secrets on screen), say so and ask before the first `build`.

**Screenshots.** Use the project's own Playwright when it has one; otherwise the plugin's container, with the project mounted at `/work`:

```sh
REVIEW_ROOT=<project dir> docker compose -f <plugin dir>/compose.yaml run --rm board node server/shot.mjs <url> /work/<review dir>/<group>/before/<id>.png [w] [h] [selector|full|viewport] [scrollY] [focus]
```

Pages served on the host are reachable from it as `http://host.docker.internal:<port>`. `init` also copies `shot.mjs` and `dpr2-preload.mjs` into the review dir.

## 1. Scope

Read the prompt for the **target** (site pages, screens, copy, docs, config…), the **aspects** to judge (visual design, copy, hierarchy, mobile, a11y — whatever it names) and any items it already lists. Listed items are the board; hunt for more only when the prompt asks for a review. State the read in one line before working.

Run `init` and add the review dir to the project's `.gitignore` right away. Linters and formatters that follow `.gitignore` then leave the prototypes alone, and the board's id and key in `board.json` stay out of git.

Done when: target, aspects, review dir and item groups (by page area, document or topic) are fixed.

## 2. Propose

Per item, a **before** and an **after** of the same kind (`reference/items.md`):
- **image**: screenshot of the current element, then a standalone prototype of the proposal shot in the **same frame**: same viewport, same clip box, the element at the same coordinates, `deviceScaleFactor` 2. Unchanged pixels then coincide under the slider, and only the change moves. Prototype keeps the real content; colours come from the live page's computed styles when docs disagree with the page. Capture scripts that hard-code 1x run at 2x with `--preload dpr2-preload.mjs`. When a prototype or page carries more than this item's change (several items share one prototype), pass the item's own elements as `focus` (a CSS selector) on both shots: everything else is blurred, so each card shows one difference.
- **html**: when the change is about behaviour (menus, forms, hover and focus states, animation), a standalone HTML file for the current state and one for the proposal, both in the same frame (`viewport`, `h`). Each file is self-contained (inline CSS, JS, images as `data:` URLs, at most 256 KB): it runs with no network. Open both in a browser before the build.
- **text**: current text and proposed text, verbatim.

More than one group or more than ~5 items → one subagent per group in parallel, briefed from `reference/brief.md` (Propose). Each writes only `<review dir>/<group>/`.

Every capture command goes into `<review dir>/<group>/capture.sh`, so the whole board can be re-shot later.

Done when: every item has before, after, problem, change in the user's language, every after image has been opened and checked (fonts, clipping, same frame as before), and `capture.sh` reproduces every image.

## 3. Build

`build`. Errors withhold the url: fix each and rebuild. Read the warnings and fix what is yours to fix; a `heights … opens side by side` warning is fine when the change itself changes height.

Done when: `build` returns a url (and, if it returned a `hint`, the login line is in your reply). A rebuild keeps the same url and moves `expires` forward; only a board the server has already deleted comes back under a new url.

## 4. Gate

Give the user the link, the item count, and how to decide: on each card Apply / Skip / Discuss, comments, and Mark to circle or point at spots on Before and After; every mark gets its own number and must have a comment before it is saved; Previous / Next in the bottom bar (or K / J) step from card to card, and A / S / D apply, skip or discuss the card on screen; Finish review at the top when finished. Past reviews at the top lists the boards they opened in this browser. Also tell them the date from `expires`: the server deletes the board and its votes then (90 days after the last build), so the decisions must be read before it. The link is the only key to the board: anyone who has it can vote, so send it only to the user. Then stop. The next step starts only when the user says they have filled it in.

## 5. Read decisions

`decisions` returns the items grouped into `yes / no / discuss / none` with their comments. Marks come numbered per item, drawn onto the screenshot at `png`. Open every such png: a numbered mark shows exactly where its comment applies. Comments and mark images are constraints on the implementation, passed verbatim downstream.

- Discuss and undecided items: ask the user (yes/no per item, batched) before step 6.
- Write the tally (yes list with comments, no list, open list) into the session report.

Done when: every item is yes or no.

## 6. Apply

Implement only the yes items, under the project's own rules (tests, docs, ADRs, execution). Several groups → one subagent per group in its own git worktree, briefed from `reference/brief.md` (Apply), then merge into one branch off the main branch.

After the merge, run the project's full lint, build and test on the merged branch: checks from different groups meet for the first time there. Compare a few spots against the after images. Remove merged worktrees, their branches and their dependency volumes.

Publishing beyond the branch (push, preview deploy, MR, prod) is a separate yes from the user. Prefer a preview deploy on its own alias over the shared staging that QA is using.

Done when: the merged branch is green, every yes item is implemented or reported as partial with the reason, and no rejected item changed.

## Gotchas

- Dev servers that check the Host header (Vite `allowedHosts`) answer 403 to other containers by service name: screenshot from inside the server's own container at `localhost`.
- zsh does not word-split `$var`: loops that pass several screenshot arguments run inside the container's `bash -c`.
- A redesign in one group can break another group's check (shared components, a page another group's test visits). Fix by moving the assertion to the group that owns the element now.
- Parallel worktrees each need their own dependency install; a second `compose up` collides on the dev port, so worktrees use one-off `run` commands.
