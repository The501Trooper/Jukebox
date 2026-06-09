# /continue — Pick Up the Next Roadmap Task

You are working on the Jukebox-v2 project. Your job is to implement the next unchecked task in ROADMAP.md, then follow the per-task completion workflow.

## Step 0 — Verify your branch

Before writing any code, confirm you are **not on `main`**. Run `git branch --show-current`. If you are on `main`, create a properly named branch first:

```
{category}/{short-description}/{version}
```

Categories: `feature`, `ticket`, `bugfix`, `release`, `maintenance`. Version starts at `base`. See `docs/git-workflow.md` for the full convention.

Claude Code working branches (e.g. `claude/...`) are allowed locally but must **never be pushed to remote**. Promote work to a correctly named branch before pushing.

## Step 1 — Find the next task

Read `ROADMAP.md`. Find the first phase that has unchecked `[ ]` items (outside the Post-v1 Backlog section). That is the active phase. The first unchecked `[ ]` item in that phase is your target task.

Show the user what you found:
- Which phase you're in
- The exact task text
- Any relevant notes from that phase's Notes section

Then begin implementation immediately.

## Step 2 — Implement the task

Follow the architecture and decisions in `CLAUDE.md`. Implement only what the task requires — no extra features, no scope creep into future tasks.

Reference `docs/` for existing documentation before writing new code. Check if relevant utilities, patterns, or files already exist before creating new ones.

## Step 3 — Test the implementation (per-task workflow)

Every completed task must be verified. Use the appropriate test method for the current phase:

| Phase | Test method |
|---|---|
| 1–2 (streaming PoC) | `ffplay` or VLC opens `stream.m3u8` and plays without error |
| 3 (browser playback) | Open `index.html` in Chrome; test from a second device on LAN using the machine's IP |
| 4 (FastAPI) | `curl` the new endpoint; verify Liquidsoap responds |
| 5 (scanner) | Run `python -m app.services.scanner`; verify DB rows created |
| 6–8 (REST/WS) | Run `pytest`; hit endpoints with curl |
| 9 (React UI) | Run `npx playwright test` (Playwright must be configured before Phase 9 starts — see `docs/testing.md`) |
| 10 (Docker) | `docker compose up --build` in Docker Desktop; verify stream and UI from a second machine |
| 11 (polish) | Full end-to-end check per the Phase 11 checklist in ROADMAP.md |

If a test fails, fix the issue before proceeding. Do not mark the task done until the test passes.

**Docker Desktop note:** For phases that involve the full container (Phase 10+, or any time you want to test in the container), use Docker Desktop on Windows. Run `docker compose up --build` and watch the Containers panel. Logs are available in the Docker Desktop UI or via `docker compose logs -f`. See `docs/docker.md` for details.

## Step 4 — Mark the task done

In `ROADMAP.md`, change `[ ]` to `[x]` for the completed task.

If all tasks in a phase are now checked, add a completion note beneath the phase header:
```
**Completed:** YYYY-MM-DD
```

## Step 5 — Update documentation

After marking the task done, update `docs/` as follows:

- If the task added a new API endpoint → update `docs/api-reference.md`
- If the task changed how to run or set up the project → update `docs/development-setup.md`
- If the task introduced a new architectural pattern or decision → update `docs/architecture.md`
- If the task involved new test patterns → update `docs/testing.md`
- If the phase is now complete → create or update `docs/phases/phase-NN-name.md` with a brief summary of what was built and any discoveries

## Step 6 — Update CLAUDE.md Current Status

At the bottom of `CLAUDE.md`, update the Current Status section:

```
**Active step:** Phase N — [name of the next unchecked task]
**Completed:** Phases X, Y (and any individual tasks completed within the current phase)
**Blocker:** None. (or describe the blocker)
```

## Done

Report to the user: what was implemented, what test confirmed it works, and what the next task will be (so they know what `/continue` will do next time).
