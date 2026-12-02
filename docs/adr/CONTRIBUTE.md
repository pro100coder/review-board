# Architecture Decision Records (mandatory for architectural changes)

Load-bearing architectural decisions live in [`docs/adr/`](README.md), one Markdown file per decision. The directory's README spells out what counts as architectural — broadly: anything that adds/removes a process or external dependency, changes how data is persisted or modelled, alters a cross-cutting pipeline contract (stage order, idempotency, cache keys), introduces a pluggable backend boundary, or locks in an API-shape convention shared between frontend and backend.

When working in this repo, you must:

1. **Ship an ADR in the same commit or pull request as any architectural change.** Use [`0000-template.md`](0000-template.md) as the starting point. Pick the next free number, write context / decision / consequences / alternatives, and add a one-line entry to the index in [`README.md`](README.md).
2. **Supersede, do not rewrite.** If a change reverses or replaces an existing ADR, mark the old record `Superseded by ADR-NNNN` and cross-link both ways. Never delete an accepted ADR — the abandoned path is as valuable as the current one.
3. **Update the existing ADR instead of writing a new one** only for clarifications that do not change the decision (typos, dead links, a more accurate consequence).
4. **If you are unsure whether a change qualifies, read [`README.md`](README.md#when-to-add-an-adr) before deciding.** When in doubt, lean toward writing the ADR — the cost is an hour now, the cost of re-litigating the decision later is days.

Non-architectural changes — bug fixes, feature work that slots into existing patterns, refactors that preserve behaviour — do **not** need an ADR.
