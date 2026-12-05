# Subagent briefs

Fill the angle brackets. One subagent per group; groups never share files.

## Propose (step 2)

> You are one of N parallel reviewers for <target, one line of context>. Find what in YOUR group most deserves a change on these aspects: <aspects from the prompt>. Capture "before", build a standalone proposal, capture "after", write a manifest. Nobody changes the real target in this phase.
>
> Group "<key>": <list of pages / files / screens>. <What other groups own, so you skip it.>
>
> Hard rules
> - Write ONLY under `<review dir>/<key>/`. Leave `<source dirs>` untouched.
> - <Execution rule of the project, e.g. "everything runs via `docker compose exec -T <service> …`; the dev server is at http://localhost:<port> inside that container".> Screenshot helper: `<runtime> <review dir>/shot.mjs <url> <out.png> [w] [h] [selector|full|viewport] [scrollY] [focus]`. `focus` = CSS selector of the elements this item changes; the rest of the shot is blurred. Use it on both shots whenever the frame holds other items' changes.
> - Prototypes are standalone files rendered from `file://…/<key>/proto/<id>.html` (inline CSS; fonts and images by relative path to the project). A prototype marked `live: true` is published as is, so it must be fully self-contained: CSS and JS inline, fonts and images as `data:` URLs, no network calls.
> - Read <brand/design docs>. Take colours from the live page's computed styles when docs and page disagree, so the slider shows the redesign, not a recolour. Keep the real content; add no invented copy or numbers.
> - Don't spawn subagents.
>
> Steps
> 1. Look at every item of the group at <widths>; tall screenshots get downscaled, so also take viewport-height slices.
> 2. Pick <3–7> items with concrete, visible problems, ranked by impact. Skip what is already good.
> 3. Per item `<key>-<slug>`: `before/<id>.png`, `proto/<id>.html`, `after/<id>.png` (for copy: the current and proposed text instead). Shoot before and after in the same frame: same viewport, same clip box, the element at the same coordinates, `deviceScaleFactor: 2`. Put every capture command in `<review dir>/<key>/capture.sh`. Open every after image to confirm fonts loaded, nothing is clipped, and it lines up with its before.
> 4. Write `<review dir>/<key>/manifest.json` per the schema in <path to reference/items.md>, problem/change in <user's language>, ordered by severity.
>
> Return: id, element, one-line problem → change, and anything you could not do.

## Apply (step 7)

> You implement owner-approved proposals in <project>, in your own git worktree, and commit. Proposal material (read-only): `<review dir>/<key>/` (manifest, before/after, proto).
>
> Items: <approved ids with the owner's comments verbatim; for comments with a mark, the path of the `png` and mark number `decisions` returned>. Rejected items in the same area: <ids> — leave them as they are.
>
> Rules
> - Read the project's CLAUDE.md / README / ARCHITECTURE / design docs first. <Language/theme/breakpoint coverage the project needs.> Use the project's tokens, not the prototype's literals.
> - Keep behaviour: form fields, IDs, analytics hooks, URLs, nav labels, legal copy, reduced motion.
> - Tests per the user's testing rule: <test skill / test location convention>. Put new checks in a new file per group so merges don't collide; show RED on the old code, then GREEN.
> - <Execution rule>. In a worktree: install dependencies into its own environment first; never start a long-running server on a port the main checkout uses.
> - Compare your result with `after/<id>.png` at the prototype width plus <other widths/themes>.
> - Don't spawn subagents. Don't push or deploy.
>
> Return: branch + worktree path, commits, per item done/partial (why), test commands with real results, what was not verified.
