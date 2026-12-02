# ADR-0005: review-board lives in its own repository, which is also its marketplace

- **Status:** Accepted
- **Date:** 2026-12-02
- **Deciders:** repo owner

## Context

ADRs 0001–0004 were written in the harness repo, where the plugin lived in `plugins/review-board/` next to harness's local marketplace. Since ADR-0003 the plugin has its own runtime (a Cloudflare Worker), deploy steps and test suite, none of which harness uses. The owner asked to move it to `~/Projects/PetProjects/review-board`.

## Decision

- The plugin moves to the root of its own repository. ADRs 0001–0004 come with it as its history. Harness keeps its copies.
- The repository root is also a single-plugin marketplace named `review-board`: `.claude-plugin/marketplace.json` and `.agents/plugins/marketplace.json` point at `./`. The plugin id becomes `review-board@review-board` (was `review-board@harness`).
- Harness still installs the plugin through `config/plugins.toml`, as a local folder outside the harness repo: `path = "../review-board"`.

## Consequences

- Positive: the plugin, its Worker, tests and decisions are versioned and reviewed in one place, apart from the harness configuration.
- Positive: it installs without harness: `claude plugin marketplace add <repo>`.
- Negative: the git history before the move stays in the harness repo (two commits, `f92b68f` and `a762635`).
- Negative: harness expects this repo next to it (`../review-board`). On another machine it has to be cloned there before `bin/harness-plugins sync`.

## Alternatives considered

- **Keep the plugin in harness.** It is the status quo, but the plugin's deploy, Worker and tests do not belong in a configuration repo.
- **Plugin in `plugins/review-board/` inside the new repo.** That mirrors the old layout but adds a level for a repo with one plugin. Claude Code accepts `source: "./"`, as single-plugin marketplaces like ponytail do.
- **`git subtree split` to keep the history.** The work since the last commit was never committed, so the split would carry two small commits. It was not worth the extra step.
