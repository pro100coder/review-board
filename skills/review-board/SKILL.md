---
name: review-board
description: Approval-gated review. Proposes changes to design, copy or anything the prompt names as before/after cards on an interactive web board (slider or text diff, «Вносим / Не вносим / Обсудить», comments, marks), then applies only what the user approved. Use when asked to review anything visual (design, UI, layout, page, screen); when asked to review, audit or redesign anything «на согласование» or «через форму», or to build such a board or form for a task; or to read back and apply the decisions from a board.
---

# Review board

The **gate**: the target stays untouched until the user's decisions come back from the board. Proposals live beside the target as screenshots, prototypes and text. Only items marked «Вносим» reach the source.

The board is run by `bin/review-board` of this plugin (the plugin dir is two levels above this skill's directory). It renders the board locally and publishes it to the plugin's Cloudflare Worker, which serves it and stores the votes. You make the proposals. Each command is a one-off container, and nothing keeps running. Every command prints one JSON result; exit 1 means fix and retry:

```sh
<plugin dir>/bin/review-board init <review dir> "<title>" '{"<group>": "<label>"}'
<plugin dir>/bin/review-board build <review dir>
<plugin dir>/bin/review-board decisions <review dir>
```

Item schema: `reference/items.md`. Subagent briefs: `reference/brief.md`.

**Config.** `build` and `decisions` read `REVIEW_BOARD_URL` and `REVIEW_BOARD_TOKEN` from `~/.config/review-board/env`. If they fail with `set REVIEW_BOARD_URL…` or a 401, stop and tell the user. The setup is in the plugin README («Cloudflare»), and the token is theirs to give.

**Paths.** The commands see only `~/Projects` (mounted at the same path). The review dir must live under it: `design/review-<YYYY-MM-DD>-<slug>/` inside the project, or `~/Projects/_reviews/<slug>/` when there is no project. Pass absolute paths.

**Screenshots.** Use the project's own Playwright when it has one; otherwise the plugin's container, with the project mounted at `/work`:

```sh
REVIEW_ROOT=<project dir> docker compose -f <plugin dir>/compose.yaml run --rm board node server/shot.mjs <url> /work/<review dir>/<group>/before/<id>.png [w] [h] [selector|full|viewport] [scrollY]
```

Pages served on the host are reachable from it as `http://host.docker.internal:<port>`. `init` also copies `shot.mjs` and `dpr2-preload.mjs` into the review dir.

## 1. Scope

Read the prompt for the **target** (site pages, screens, copy, docs, config…), the **aspects** to judge (visual design, copy, hierarchy, mobile, a11y — whatever it names) and any items it already lists. Listed items are the board; hunt for more only when the prompt asks for a review. State the read in one line before working.

Run `init` and add the review dir to the project's `.gitignore` right away. Linters and formatters that follow `.gitignore` then leave the prototypes alone, and the board id in `board.json`, the key to the board link, stays out of git.

Done when: target, aspects, review dir and item groups (by page area, document or topic) are fixed.

## 2. Propose

Per item, a **before** and an **after** of the same kind (`reference/items.md`):
- **image**: screenshot of the current element, then a standalone prototype of the proposal shot in the **same frame**: same viewport, same clip box, the element at the same coordinates, `deviceScaleFactor` 2. Unchanged pixels then coincide under the slider, and only the change moves. Prototype keeps the real content; colours come from the live page's computed styles when docs disagree with the page. Capture scripts that hard-code 1x run at 2x with `--preload dpr2-preload.mjs`.
- **text**: current text and proposed text, verbatim.

More than one group or more than ~5 items → one subagent per group in parallel, briefed from `reference/brief.md` (Propose). Each writes only `<review dir>/<group>/`.

Every capture command goes into `<review dir>/<group>/capture.sh`, so the whole board can be re-shot later.

Done when: every item has before, after, problem, change in the user's language, every after image has been opened and checked (fonts, clipping, same frame as before), and `capture.sh` reproduces every image.

## 3. Build

`build`. Errors withhold the url: fix each and rebuild. Read the warnings and fix what is yours to fix; a `heights … opens side by side` warning is fine when the change itself changes height.

Done when: `build` returns a url. A rebuild keeps the same url and moves `expires` forward.

## 4. Gate

Give the user the link, the item count, and how to decide: on each card «Вносим / Не вносим / Обсудить», comments, and «Пометить» to circle or point at spots on «До» and «После»; every mark gets its own number and must have a comment before it is saved; «Предыдущая / Следующая» in the corner (or K / J) step from card to card; «Готово» at the top when finished. Also tell them the date from `expires`: the Worker deletes the board and its votes then (90 days after the last build), so the decisions must be read before it. The link is the only key to the board: anyone who has it can vote, so send it only to the user. Then stop. The next step starts only when the user says they have filled it in.

## 5. Read decisions

`decisions` returns the items grouped into `yes / no / discuss / none` with their comments. Marks come numbered per item, drawn onto the screenshot at `png`. Open every such png: a numbered mark shows exactly where its comment applies. Comments and mark images are constraints on the implementation, passed verbatim downstream.

- «Обсудить» and undecided items: ask the user (yes/no per item, batched) before step 6.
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
