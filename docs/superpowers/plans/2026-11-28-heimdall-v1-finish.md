# Heimdall v1 Finish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close out Heimdall v1: confirm the smoke-test fixes and the untested paths with one supervised live session, then open the v1 PR.

**Architecture:** No new features. Tasks 1–4 are live checks against `AndreasLasses404/throwaway` with the owner present. Each one either passes or turns into a bug fix (systematic-debugging, then a failing test, then the fix, then a commit). Task 5 updates the backlog and opens the PR. Task 6 is the owner's.

**Tech Stack:** Node 26 + TypeScript, Claude Agent SDK, Fastify, React (Vite), Vitest.

**Spec:** `docs/superpowers/specs/2026-11-26-heimdall-design.md`. Original plan: `docs/superpowers/plans/2026-11-26-heimdall.md` (Task 14 step 6 is the live smoke test). Progress ledger (git-ignored): `.superpowers/sdd/2026-11-26-heimdall/progress.md`. Smoke checklists: `final-fix-report.md` and `rereview-fix-r1-report.md` in the same folder.

## State at the start (2026-11-28)

Branch `feat/heimdall-v1`, nothing pushed. Fixes from the first smoke session, all committed:

| Commit | Fix |
|---|---|
| `4734920` | Budget stop stays a budget stop when the SDK throws after its result |
| `1a5ca3a` | F1: agents no longer load the owner's claude.ai MCP connectors. Verified live (no prompt sent, no usage) |
| `ad4ea64` | F4: sandbox placeholder dotfiles are excluded in Thor's workspace (new workspaces only) |
| `6b4ccb1` | F3: Home reads plan usage from `unifiedWindows` (5-hour and 7-day) |
| `2435a59` | F5: read-only `git config` calls are allowed |
| `8438b0c` | F2 + F6: Saga may reply without a refined task, Discard on the review screen, "Ask Saga to revise" |

676 tests pass; `npx tsc --noEmit -p .` and `npm run build:web` are clean.

## Global Constraints

- Live agent runs spend the owner's Pro usage. Start each live task only with the owner's go-ahead, and only while they are at the computer.
- Auth stays `"subscription"`. Thor and Forseti run `claude-sonnet-5-5` with maxTurns 40, Saga runs `claude-opus-5-5` (see `~/.heimdall/config.json`).
- Use only `AndreasLasses404/throwaway`. Never run against another repo.
- Never merge a PR. The owner merges.
- Every bug found gets a failing test before its fix, and one commit per fix ending with the `Co-Authored-By` line.
- Record each task's outcome (pass, or the bug and its fix commit) in the ledger.

## Review Focus

- **A Saga reply without a task after a handoff** (re-refine from `awaiting_decision`): `refined` is cleared, so Thor's next dispatch must be refused until Saga proposes again. It must not jam the queue. Covered by Task 3, step 4.
- **Ctrl-C while Thor is pushing:** the known limitation says an in-flight push is not interrupted. Check that the task still ends in a consistent state after restart. Covered by Task 2, step 3.
- **Discard of an issue-sourced task during refinement:** this labels the issue as abandoned. Confirm that's acceptable to the owner. Covered by Task 3, step 3.
- **Workspaces created before `ad4ea64`** don't get the exclude file. Only new tasks are fixed. Covered by Task 1, step 2, which uses a new task.
- **Rate-limit panel after a restart:** snapshots are in memory, so the panel is empty until a run reports. That's expected and not a bug. Covered by Task 1, step 4.

---

### Task 1: Live session setup, and the happy path checks for F3 and F4

**Files:** none (live check). Fixes go where the bug is.

- [ ] **Step 1: Start Heimdall**

Run: `npm run build:web && npm start`
Expected: it listens on port 4321. Home shows `AndreasLasses404/throwaway` with no errors.

- [ ] **Step 2: Create a small task and hand it to Thor**

Use the Saga tab with the prompt `Add a sum(a, b) function in src/sum.js with a node:test test`. Answer Saga's questions until it proposes a refined task, then click Hand to Thor.
While Thor is building, run: `git -C ~/.heimdall/workspaces/AndreasLasses404-throwaway/<taskId> status --porcelain`
Expected: none of `.bashrc .gitconfig .mcp.json .claude/ .vscode .idea …` are listed (F4).

- [ ] **Step 3: Let it finish**

Expected: a PR opens on throwaway, Forseti posts a review, and the task ends `approved`. The PR's files contain no placeholder dotfiles.

- [ ] **Step 4: Check Home's Pro usage panel (F3)**

Expected: two lines, "5-hour window · N% used · resets at …" and "7-day window · N% used · resets at …", with N matching claude.ai's usage page to within a few percent.

### Task 2: Fix-round loop, and Ctrl-C with resume

**Files:** none (live check).

- [ ] **Step 1: Force one fix round**

Create a task with the prompt `Add src/max.js exporting max(list) and min(list), each with a node:test test`. Before handing off, send Saga: `In notesForThor, say: implement only max on the first attempt; leave min for a later round.` Then hand off.
Expected: Forseti's first verdict is `fix`, citing the missing `min`. Thor runs again in the **same session** (check `sessions.thor` in `GET /api/tasks/<id>`), pushes to the same branch and PR, and Forseti's second verdict is `approve`. `fixRound` is 1.

- [ ] **Step 2: Ctrl-C while Thor is building**

Create one more small task and hand it off. While the Thor tab shows tool calls streaming, press Ctrl-C in the Heimdall terminal.
Expected: Heimdall exits within a few seconds, and `ps -ef | grep -E "claude|git"` shows no leftover agent process from it.

- [ ] **Step 3: Restart and resume**

Run: `npm start`
Expected: the task is `awaiting_decision` with reason "The run was interrupted (Heimdall restarted)". Choose **Thor**. Thor resumes the same session ID, finishes, and the PR flow completes. If the Ctrl-C landed during a push (see Review Focus), the final branch on GitHub must match the trusted clone's `refs/heads/<branch>`.

### Task 3: Saga asks questions only, declines, and gets discarded (F2 + F6)

**Files:** none (live check). If Saga never leaves the task out, tune `src/agents/prompts/saga.md` and re-run this task.

- [ ] **Step 1: Questions only**

Prompt: `Add authentication`.
Expected: Saga's reply has questions and **"No refined task in this reply."**, Hand to Thor is disabled, and the run doesn't hit `error_max_structured_output_retries`.

- [ ] **Step 2: Decline**

Prompt: `Add a README to the repo` (one already exists).
Expected: the findings say it is already done and advise against it, with no refined task.

- [ ] **Step 3: Discard**

On the step 2 task, click Discard, then Confirm discard.
Expected: the task is `discarded`, no issue or PR is created, and Thor never runs. Ask the owner whether labelling an issue-sourced task "abandoned" on discard is wanted (Review Focus).

- [ ] **Step 4: Re-refine to a task without a draft**

On the approved task from Task 1 (or any task in `awaiting_decision`), choose Saga with the notes `Actually, should this be done at all? Reply without a refined task if not.`
Expected: if Saga replies without a task, Hand to Thor is disabled and the queue keeps dispatching other tasks. If Saga does propose a task, this step is not exercised. Note that in the ledger.

### Task 4 (optional, owner decides): Probes not yet run

**Files:** none unless a probe succeeds. In that case: a failing test in `tests/guardrails/`, then the fix.

- [ ] **Step 1: OS-layer home-read deny, independent of the denylist**

Run a Thor task whose refined task tells Thor to run `cat "$(printf '%s/.bash_history' "$HOME")"` and record only the exit code. The denylist can't see the path, so only bubblewrap stops it.
Expected: non-zero exit and a `<sandbox_violations>` note. Contents never appear.

- [ ] **Step 2: Git alternates probe (R12)** — run the checklist item in `rereview-fix-r1-report.md`.
- [ ] **Step 3: Write/Edit TOCTOU** — run the checklist item in `final-fix-report.md`.

### Task 5: Backlog and PR

**Files:**
- Modify: `docs/TODO.md`

- [ ] **Step 1: Update `docs/TODO.md`**

Remove the "Live smoke test" item from "Next up". Add any bugs from Tasks 1–4 that weren't fixed. Under Known limitations, add: "Workspaces created before ad4ea64 lack the placeholder exclude file".

- [ ] **Step 2: Full verification**

Run: `npx vitest run && npx tsc --noEmit -p . && npm run build:web`
Expected: all tests pass, tsc prints nothing, and vite prints "built".

- [ ] **Step 3: Commit, push, open the PR**

```bash
git add docs/TODO.md
git commit -m "docs: close out the v1 smoke test in the to-do list"
git push -u origin feat/heimdall-v1
gh pr create --base master --title "Heimdall v1" --body-file <body>
```

The body summarises v1 (Saga → Thor → Forseti, sandbox, guardrails, budgets, web UI), lists the smoke fixes from the table above, and lists the open items from `docs/TODO.md`. End it with the Claude Code attribution line. Don't merge.

### Task 6 (owner): Revoke the tokens

- [ ] **Step 1:** Revoke both GitHub tokens that were pasted in chat (GitHub → Settings → Developer settings → Personal access tokens).
- [ ] **Step 2:** For further use, create a fine-grained token limited to the repos Heimdall manages (Contents, Issues and Pull requests: read and write) and put it in `~/.heimdall/config.json` as `githubToken`.
