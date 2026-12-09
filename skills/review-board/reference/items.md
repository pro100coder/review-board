# Item schema

One proposal = one item. A group's `manifest.json` is an array of items; paths are relative to the group folder.

```json
{
  "id": "core-pricing-terms",
  "kind": "image",
  "page": "Pricing",
  "route": "/pricing/",
  "element": "Role picker and terms",
  "severity": "high",
  "viewport": "desktop",
  "problem": "A card inside a card; the main action hides behind a small link.",
  "change": "No outer frame, a segmented role picker, a Request terms button.",
  "before": "before/core-pricing-terms.png",
  "after": "after/core-pricing-terms.png",
  "proto": "proto/core-pricing-terms.html"
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Unique across the whole board, kebab-case, prefixed with the group key. It is the key of the decision in the board's db. |
| `kind` | no | `image` (default): before/after are PNG paths, shown with the slider. `html`: before/after are paths of self-contained HTML files (no network, at most 256 KB each), shown live in two iframes under the slider; needs a GitHub sign-in (`bin/review-board login`), and without one `build` uploads them as 2x screenshots instead. `text`: before/after are strings, shown side by side with a word diff. Use `text` for copy, labels, docs, config, anything that reads better as text. |
| `page` | no | Section heading on the board: a page, screen, document or topic. Defaults to the group label. |
| `route` | no | URL path or file path shown next to the section heading. |
| `element` | yes | Short name of the thing being changed. |
| `severity` | no | `high` / `medium` / `low`. Order items by it. |
| `viewport` | no | `desktop` / `mobile` for image items; sets the slider's max width. For `html` items it is the frame's width: `mobile` is 390 px, anything else 1280 px. |
| `h` | no | `html` items: the frame's height in pixels, 600 by default. Both pages get the same frame, scaled down to fit the board. |
| `problem` | yes | 1–2 concrete sentences in the user's language. |
| `change` | yes | 1–3 sentences: what the proposal does. |
| `before`, `after` | yes | PNG paths (`image`), HTML paths (`html`) or full text (`text`). HTML cards have no marks and no side-by-side mode. Both PNGs come from the same frame (same viewport, clip box and scale), so their widths are equal; `build` refuses unequal widths (an error, no url). Missing `element`, `problem` or `change`, an unknown severity and a scale other than 2 are warnings. Heights may differ where the change itself changes height; such items open side by side. |
| `scale` | no | deviceScaleFactor of the screenshots. Overrides `board.json` `scales.<group>`, then `scale`, then 1. |
| `proto` | no | Path of the prototype file, printed under the comparison (relative to the review dir) so the implementer can find it. |

`board.json` in the board folder (`build` adds the board's `id` and `key`; keep them out of git):

```json
{ "title": "Acme: what to redraw", "lead": "Current state on the left, the proposal on the right. Decide on each change.", "scale": 2, "groups": { "core": "Core pages", "copy": "Copy" } }
```

Board db (written by the page to the board server, read back with `bin/review-board decisions`):
- `decisions/<item id>` → `{ status: "yes" | "no" | "discuss", by, at }`. No document = no decision.
- `comments/<auto id>` → `{ item, text, by, at, marks? }`. `marks` = `[{ side: "before" | "after", pts: [[x, y], …] }]`: the stroke (or single point) drawn on that shot, coordinates 0–1 of the image. Every stroke opens a form at once and is saved only together with its comment text, so a marked comment always says what is wrong. Each stroke has its own number, counted per item in time order; deleting the comment deletes its stroke and renumbers the rest. Older boards saved a single `mark` or several strokes in one comment; the board and `decisions` read both and number every stroke.
- `state/done` → `{ at }` once the user pressed Finish review (Done in older boards); `decisions` reports it as `done: true`.
