# Git Workflow

## Overview

The project reached MVP and was published to a private GitHub repository. All new work is developed on named branches and merged to `main` via pull request. Nothing is committed directly to `main`.

---

## Branch Naming Convention

```
{category}/{short-description}/{version}
```

### Categories

| Category | When to use |
|---|---|
| `feature` | Expanding functionality, adding new tools or logic |
| `ticket` | Issues arriving as formal tickets — include the ticket number at the start of `short-description` (e.g. `ticket/42-fix-queue-order/base`) |
| `bugfix` | Issues that do not come from a ticket |
| `release` | An increment of the project that is ready for production deployment |
| `maintenance` | Upgrading packages, cleaning the repo, creating or updating documentation |

### Short Description

Summarize the branch highlight in **6 words or fewer**. Fewer is better. Use hyphens, no spaces.

### Version

| Value | When to use |
|---|---|
| `base` | First iteration of this branch |
| `v2` | Second iteration (rework after `base` is stale or closed) |
| `v3`, `v4`, ... | Further iterations |

### Examples

```
feature/smart-playlist-shuffle/base
ticket/42-queue-reorder-crash/base
bugfix/hls-segment-gap/base
release/v1.1/base
maintenance/upgrade-fastapi/base
feature/smart-playlist-shuffle/v2   ← rework of a previous branch
```

---

## Claude Code Branch Rules

Claude Code may create local working branches in any format it needs (e.g. `claude/...`). These are **never pushed to the remote repository**.

When Claude Code produces changes that are ready to go upstream:

1. Create a new branch following the naming convention above.
2. Commit the changes to that branch.
3. Push the named branch to the remote.

The Claude Code local branch can then be discarded.

---

## Merge Strategy

- All branches merge to `main` via **pull request**.
- No direct pushes to `main`.
- PRs should be kept focused on a single branch's purpose — resist combining unrelated changes.
- `release` branches are cut from `main` after all feature/bugfix PRs for that increment have merged.

---

## Documentation Update Rule

When the branching strategy itself changes, update this file (`docs/git-workflow.md`) and the summary in `CLAUDE.md`.
