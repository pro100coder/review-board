# Item schema

One proposal = one item. A group's `manifest.json` is an array of items; paths are relative to the group folder.

```json
{
  "id": "core-pricing-terms",
  "kind": "image",
  "page": "Условия сотрудничества",
  "route": "/pricing/",
  "element": "Выбор роли и условия",
  "severity": "high",
  "viewport": "desktop",
  "problem": "Карточка в карточке, главное действие спрятано мелкой ссылкой.",
  "change": "Без внешней рамки, сегментный выбор роли, кнопка «Запросить условия».",
  "before": "before/core-pricing-terms.png",
  "after": "after/core-pricing-terms.png",
  "proto": "proto/core-pricing-terms.html"
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Unique across the whole board, kebab-case, prefixed with the group key. It is the key of the decision in the board's db. |
| `kind` | no | `image` (default): before/after are PNG paths, shown with the slider. `text`: before/after are strings, shown side by side with a word diff. Use `text` for copy, labels, docs, config, anything that reads better as text. |
| `page` | no | Section heading on the board: a page, screen, document or topic. Defaults to the group label. |
| `route` | no | URL path or file path shown next to the section heading. |
| `element` | yes | Short name of the thing being changed. |
| `severity` | no | `high` / `medium` / `low`. Order items by it. |
| `viewport` | no | `desktop` / `mobile` for image items; sets the slider's max width. |
| `problem` | yes | 1–2 concrete sentences in the user's language. |
| `change` | yes | 1–3 sentences: what the proposal does. |
| `before`, `after` | yes | PNG paths (`image`) or full text (`text`). Both PNGs come from the same frame (same viewport, clip box and scale), so their widths are equal; `build` refuses unequal widths (an error, no url). Missing `element`, `problem` or `change`, an unknown severity and a scale other than 2 are warnings. Heights may differ where the change itself changes height; such items open side by side. |
| `scale` | no | deviceScaleFactor of the screenshots. Overrides `board.json` `scales.<group>`, then `scale`, then 1. |
| `proto` | no | Path of the prototype file, printed under the comparison so the implementer can find it. |

`board.json` in the board folder:

```json
{ "title": "Playerly: что перерисовать", "lead": "Слева сейчас, справа предложение. Отметьте, вносим ли правку.", "scale": 2, "groups": { "core": "Основные страницы", "copy": "Тексты" } }
```

Board db (written by the page through the board server into `<review dir>/decisions.json`, `comments.json`, `state.json`; read with `bin/review-board decisions`):
- `decisions/<item id>` → `{ status: "yes" | "no" | "discuss", by, at }`. No document = no decision.
- `comments/<auto id>` → `{ item, text, by, at, marks? }`. `marks` = `[{ side: "before" | "after", pts: [[x, y], …] }]`: the stroke (or single point) drawn on that shot, coordinates 0–1 of the image. Every stroke opens a form at once and is saved only together with its comment text, so a marked comment always says what is wrong. Each stroke has its own number, counted per item in time order; deleting the comment deletes its stroke and renumbers the rest. Older boards saved a single `mark` or several strokes in one comment; the board and `decisions` read both and number every stroke.
- `state/done` → `{ at }` once the user pressed «Готово»; `decisions` reports it as `done: true`.
