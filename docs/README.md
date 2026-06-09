# Jukebox-v2 Documentation

This folder contains living documentation that is updated as each ROADMAP.md task is completed. If something in a doc contradicts the code, trust the code and update the doc.

## Index

| Document | Purpose |
|---|---|
| [architecture.md](architecture.md) | System design, component responsibilities, and key decisions |
| [development-setup.md](development-setup.md) | How to set up a local dev environment and run each component |
| [api-reference.md](api-reference.md) | Complete REST and WebSocket API reference |
| [testing.md](testing.md) | Testing strategy per phase, commands, and Playwright setup |
| [docker.md](docker.md) | Docker Desktop guide for building, running, and debugging |
| [ui-spec.md](ui-spec.md) | UI quick-reference: component map, stores, tokens, interactions |
| [git-workflow.md](git-workflow.md) | Branch naming convention, merge strategy, and Claude Code branch rules |
| [phases/](phases/) | Per-phase implementation notes added as each phase completes |

**Full UI design files** (in docs/):
- [`Jukebox_UI_Spec.md`](Jukebox_UI_Spec.md) — complete UI specification
- [`jukebox_ui_wireframe.html`](jukebox_ui_wireframe.html) — interactive HTML prototype (open in browser, resize across 768px)
- [`Jukebox_Architecture_v2.md`](Jukebox_Architecture_v2.md) — original architecture design document

**Manual test pages** (in docs/testing/):
- [`testing/test_communication_audit.html`](testing/test_communication_audit.html) — WebSocket and API communication audit
- [`testing/test_pause.html`](testing/test_pause.html) — manual pause/resume flow test

**Phase archives** (in docs/phases/archive/):
- Phase-specific Docker and Liquidsoap artifacts from early PoC phases

## Documentation Update Rules

These rules are enforced by the per-task workflow in `.claude/commands/continue.md`:

- New API endpoint added → update `api-reference.md`
- Setup or run instructions changed → update `development-setup.md`
- New architectural pattern or decision → update `architecture.md`
- New test added or test approach changed → update `testing.md`
- Branching strategy changes → update `git-workflow.md`
- Phase completed → add `phases/phase-NN-name.md`

## Source of Truth Hierarchy

1. The running code (what it actually does)
2. `CLAUDE.md` (decisions, constraints, deferred features)
3. `Jukebox_Architecture_v2.md` (original architecture spec)
4. This `docs/` folder (derived from the above)
