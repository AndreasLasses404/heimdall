# Heimdall — Design

*Date: 2026-11-26 · Status: draft for approval*

## 1. Intent

Heimdall is a personal, locally-run **agent factory and orchestrator** for the owner's own GitHub repositories. It is two things at once:

- a **dashboard** (local web UI) where the owner starts, watches and steers work, and
- an **orchestrator** that hands work between a small pantheon of specialised agents and reports back.

The owner turns a rough idea or an existing GitHub issue into a well-defined task together with **Saga**, hands it to **Thor** who implements it on a branch and opens a PR, and **Forseti** reviews Thor's work, looping with Thor until it is good enough or escalating to the owner. The owner always merges.

Why: to get real implementation work done in personal projects by agents, while the owner stays in control of *what* gets built (refinement with Saga, final merge) and can watch *how* it gets built (live streaming).

All agent names stay within the Æsir pantheon.

## 2. Goals, non-goals, anti-goals

**Goals**
- Refine tasks interactively with Saga, from either a direct prompt or an existing GitHub issue, for as many rounds as the owner wants.
- Hand refined tasks to Thor, who implements them on a branch and opens a PR.
- Automatic review by Forseti with a bounded autonomous fix loop.
- Live, streamed visibility into what every agent is doing.
- GitHub as the durable record (issues, branches, PRs, reviews).

**Non-goals**
- Multi-user, teams, auth, hosting. One user, one machine.
- Unattended / scheduled / background operation. Heimdall only works while the owner is at the computer.
- Parallel Thors. One Thor, one task at a time.
- Auto-merge. Nobody merges except the owner.

**Anti-goals** (failure even if everything "works")
- **Thor doing destructive things in repos.** Force-pushing, touching `main`, deleting branches/repos, wiping files outside his workspace, leaking credentials.
- **Runaway costs.** Any agent run, loop or sub-agent fan-out spending more than the owner expected without the owner noticing and agreeing.

## 3. Constraints

- Runs locally **inside WSL2 (Linux)**: Linux Node, Linux `git`, Linux paths. Workspaces and state live under `~/.heimdall/` on the Linux filesystem, never under `/mnt/c` (slow). Dashboard served on `localhost` only, reachable from the Windows browser. *(Builder's call, accepted)*
- GitHub access with the owner's personal credentials (see §7 for scope).
- Agents run on the **Claude Agent SDK** (`@anthropic-ai/claude-agent-sdk`), billed per token via the owner's Anthropic API key. No runtime fees.
- Supervised only: Heimdall never starts agent work on its own; a human action starts every run.
- At most one Thor run active; Thor may spawn **at most 3 sub-agents**.
- Thor ⇄ Forseti autonomous loop capped at **2 fix rounds**.

## 4. Approaches considered

| | Approach | Trade-off | Outcome |
|---|---|---|---|
| A | **Managed Agents** — Anthropic hosts agent loop + per-session cloud sandbox; Heimdall orchestrates locally | Strongest isolation; platform-enforced hard $ budgets that hold even if Heimdall crashes. Beta; +$0.08/h session runtime; code is cloned into a cloud container | Rejected |
| B | **Claude Agent SDK, local** — each agent is a local SDK run; Thor works in a throwaway clone; guardrails are hooks and Heimdall-enforced caps | Pay only for tokens; everything on the owner's machine; full control. Safety depends on our hooks and on Heimdall staying up | **Chosen** |
| C | **Claude Code CLI headless** (`claude -p --output-format stream-json`) as subprocesses | Could run on a flat subscription. Most fragile (parsing CLI output), weakest programmatic guardrails, usage limits instead of $ caps | Rejected |

**Why B:** the owner chose it. Cost is tokens only, and because Heimdall only ever runs while supervised, A's main advantage (caps that hold if Heimdall dies unattended) largely disappears. B's guardrails must therefore be first-class parts of the design, not afterthoughts (§8).

## 5. The pantheon

| Agent | Role | Repo access | Tools (intent) |
|---|---|---|---|
| **Heimdall** | Orchestrator + dashboard. Owns task state, GitHub API, workspaces, budgets, streaming | Full (via owner's token) | n/a — deterministic code (see §5.1) |
| **Saga** | Refines a prompt/issue into a well-defined task through dialogue with the owner | Read-only clone of the repo + read-only GitHub (issues, README) | Read, Grep, Glob; no Write/Edit/Bash |
| **Thor** | Implements the refined task on a branch | Read/write **inside his task workspace only**; **no GitHub token** | Read, Write, Edit, Bash (guarded), Glob, Grep, sub-agents (≤3) |
| **Forseti** | Reviews Thor's PR against the refined task; returns a verdict | Read-only checkout of the PR branch + the diff | Read, Grep, Glob, guarded Bash for running tests only |

### 5.1 Heimdall is deterministic orchestration (call made in design)
The owner described Heimdall as "an orchestrating agent". The workflow between agents is fully defined (who hands to whom, caps, escalation), so Heimdall's orchestration is implemented as a **deterministic state machine**, not an LLM. This makes the caps, guardrails and loop limits reliable and free. Heimdall's "voice" on the dashboard is the reports it relays. An LLM layer for Heimdall (e.g. summarising or answering questions about task history) can be added later without changing the flow.

### 5.2 Models
All agents default to `claude-opus-5-5` with adaptive thinking. Model and effort are configurable per agent in Heimdall's config so the owner can trade cost against quality later (e.g. a cheaper model for Thor's sub-agents).

## 6. The workflow

```
 you ⇄ Saga ──handoff──▶ [queue] ──▶ Thor (+≤3 sub-agents) ──push/PR──▶ Forseti
        ▲                              ▲                                   │
        │                              └──── FIX (≤2 rounds, auto) ────────┤
        └──── RE-REFINE (always asks you) ─────────────────────────────────┤
                                                                           │
                                         APPROVE ──▶ you review & merge on GitHub
                                         cap reached ──▶ you decide: Saga / Thor / discard
```

### 6.1 Task lifecycle (state machine)

```
draft ─▶ refining ⇄ (owner reviews Saga's reply) ─▶ ready ─▶ queued ─▶ building
building ─▶ reviewing(round n) ─▶ approved ─▶ merged | closed
reviewing ─FIX, n<2─▶ building
reviewing ─FIX, n=2─▶ awaiting_decision
reviewing ─RE-REFINE─▶ awaiting_decision
awaiting_decision ─owner: back to Saga─▶ refining
awaiting_decision ─owner: back to Thor─▶ building (fresh 2-round budget, optional owner notes)
awaiting_decision ─owner: discard─▶ discarded
any running state ─budget cap hit─▶ paused_budget ─owner: raise cap / stop─▶ …
any running state ─owner: stop─▶ stopped
```

### 6.2 Saga — refinement
- **Entry points:** (a) owner picks a repo and an existing issue from a list Saga/Heimdall fetches; (b) owner prompts Saga directly in the dashboard, choosing the target repo.
- Saga has read access to the repo (code, README, existing issues) so her questions are grounded.
- Each round Saga replies with **findings and clarifications**: what she found in the code, ambiguities, suggestions, and her current draft of the refined task.
- After every reply the owner chooses: **another round** (reply to Saga) or **hand to Thor**.
- The refined task is a structured document: title, goal, context, acceptance criteria, constraints/out-of-scope, notes for Thor.
- **On handoff:** if the task started from an issue, Heimdall posts the refined task as a comment on that issue; if it started from a prompt, Heimdall creates a new issue containing it. Heimdall stores the issue number.

### 6.3 Thor — implementation
- On handoff the task enters a FIFO queue. Owner can reorder or remove queued tasks.
- **Thor's slot is held for the whole build → review → fix loop** of a task, until it reaches `approved`, `awaiting_decision`, `discarded` or `stopped`. Only then does Thor pick up the next queued task, automatically (safe because Heimdall only runs while the owner is present; the handoff is the owner action that authorises the run). A task returning from `awaiting_decision` to Thor goes to the **front** of the queue. *(Design call)*
- Heimdall prepares a **fresh workspace**: a clone of the repo under `~/.heimdall/workspaces/<owner>-<repo>/<task-id>/`, on a new branch `heimdall/<issue-number>-<slug>` from the default branch.
- Thor implements the task however he judges best, committing locally. He may spawn up to 3 sub-agents (SDK sub-agents) who share his workspace and report to him.
- When Thor finishes, **Heimdall** (not Thor) pushes the branch and opens or updates the PR, linking the issue (`Closes #n` style reference).
- Thor ends each run with a structured report: what he did, files changed, tests run and results, open concerns.

### 6.4 Forseti — review
- Runs automatically after each Thor run that produced a PR update.
- Reviews the PR diff against the refined task's acceptance criteria; may run the project's tests.
- Returns a structured verdict (structured output): `approve` | `fix` | `re_refine`, with findings (each: severity, file/line where relevant, explanation, suggested change).
- Heimdall posts Forseti's review **to the PR as a review comment**. *Note:* GitHub does not let an account approve or request changes on its own PR, and Forseti posts with the owner's token, so the review is posted as a `COMMENT`-type review whose body states the verdict.
- Verdict handling:
  - `fix` and round < 2 → findings go back to Thor; Thor continues on the same branch/workspace.
  - `fix` and round = 2 → `awaiting_decision`: Forseti's findings on why it isn't good enough are shown to the owner with three actions: **back to Saga**, **back to Thor** (fresh 2-round budget, owner may add notes), **discard**.
  - `re_refine` → always `awaiting_decision` immediately, without waiting for the cap.
  - `approve` → `approved`; dashboard notifies the owner the PR is ready for review/merge.
- **Back to Saga after a PR exists** (owner's decision): the branch, PR and workspace are **kept**. Saga resumes her conversation with the owner, seeded with Forseti's findings. On re-handoff, the new refined task is posted as a **new comment** on the issue (and noted on the PR), Thor continues on the same branch/PR with the revised task — reusing or reverting earlier commits as he judges — and the fix-round counter **resets to 0**.
- **Discard** closes the PR, deletes the remote branch and the local workspace, and — only if the task was handed off to Thor at least once — labels the issue (e.g. `heimdall:abandoned`) instead of closing it, so history is kept. Discarding during the first refinement leaves the issue untouched. The label is never removed.

## 7. GitHub integration

- **Credential:** a **fine-grained personal access token** scoped to repositories the owner explicitly selects. Permissions: Contents read/write, Pull requests read/write, Issues read/write, Metadata read. **No** Administration, no repo deletion, no workflow-file write.
- Stored outside the repo in `~/.heimdall/config` with `0600` permissions (OS keychains are awkward under WSL); never placed in agent environments.
- Heimdall talks to GitHub via the REST API (Octokit). Git push uses the token via a credential helper scoped to Heimdall's own process.
- Repos are registered in Heimdall's settings (picked from the token's accessible repos).
- Recommended (documented in setup, not enforced by Heimdall): branch protection on each repo's default branch requiring a PR.

## 8. Guardrails (anti-goal: destructive actions)

Layered, so no single failure is enough:

1. **Thor never holds credentials.** No GitHub token in Thor's environment; Heimdall does all pushes and API calls. Thor can only change his local clone.
2. **Real OS-level sandbox** (owner's decision). Every Bash command run by Thor, his sub-agents and Forseti executes inside a Linux sandbox (bubblewrap under WSL; use the Agent SDK's built-in sandbox support if it provides this, otherwise wrap commands ourselves):
   - **Filesystem:** read/write only to the task workspace (plus a private temp dir); read-only access to system toolchains; **no access** to the owner's home directory, `~/.heimdall`, `~/.ssh`, `~/.config`, or other workspaces.
   - **Environment:** scrubbed. No `ANTHROPIC_API_KEY`, no GitHub token, no inherited secrets. The API key lives only in the Heimdall/SDK process, outside the sandbox.
   - **Network:** deny by default, with an allowlist (package registries such as npm/PyPI by default; per-repo additions in settings). Blocked network attempts are surfaced on the dashboard so the owner can allow a host.
   - The sandbox must **fail closed**: if it cannot be set up (e.g. bubblewrap missing), Thor does not run, and the dashboard says why.
   - SDK file tools (Read/Write/Edit/Glob/Grep) are restricted to the workspace by a `PreToolUse` path check, since they don't run through Bash.
3. **Command denylist hook** on Bash, as a second layer for all agents: `git push` (any), `git remote` changes, `git reset --hard`/`git clean` outside workspace, branch deletion, `rm -rf` on paths outside the workspace, `sudo`, credential-file access (`~/.ssh`, `~/.config/gh`, `~/.heimdall`), `curl | sh`-style installs. Blocked calls return an explanation to the agent and are shown on the dashboard.
4. **Heimdall-side push rules.** Heimdall only ever pushes `heimdall/*` branches, never force-pushes, never pushes the default branch.
5. **Token scope** (§7) caps the blast radius at the GitHub level.
6. **Saga and Forseti** get read-only tool sets.

Exact allow/deny patterns are left to the builder, but the sandbox and hook layers must be covered by tests, including escape attempts (`node -e`/`python -c` reading `~/.ssh`, symlinks out of the workspace, `cd ..`, reading env for keys).

## 8a. Sessions, pausing and resuming *(design call)*

- Heimdall stores each agent's **SDK session ID** per task.
- **Saga:** each refinement round **resumes** the same session, so context carries over without replaying history.
- **Budget pause → raise cap:** the interrupted session is **resumed** with context intact. If resume fails, fall back to a fresh run on the same workspace seeded with a Heimdall-built summary (task, last report, git log/diff).
- **Thor fix rounds:** resume Thor's session with Forseti's findings appended.
- Interrupting a run must leave the workspace and session ID intact.

## 9. Cost control (anti-goal: runaway costs)

- **Per-run cost tracking:** Heimdall records each agent run's cost (SDK result messages report cost/usage) and streams a live running total per task to the dashboard.
- **Per-task budget** (default configurable, e.g. $5): covers all of Saga, Thor (incl. sub-agents) and Forseti for the task. When reached, the running agent is interrupted and the task goes to `paused_budget`; the owner can raise the cap and continue, or stop.
- **Per-run guard:** each agent run also has a max-turns limit and its own spend ceiling as a second line.
- **Daily spend cap** across all tasks (configurable), with the same pause behaviour.
- **Structural caps:** ≤3 Thor sub-agents per Thor run, ≤2 autonomous fix rounds, one Thor at a time, nothing runs without an owner action.
- Costs are shown everywhere a run is shown; a monthly total is shown on the dashboard home.

## 10. Live streaming & dashboard

- Each agent run's SDK message stream (assistant text, thinking summaries, tool calls + results, sub-agent activity, cost updates) is forwarded to the dashboard over a WebSocket (or SSE) and persisted for replay.
- **Dashboard views (initial):**
  - **Home:** current Thor task with live status, queue, tasks awaiting the owner's decision, spend today/this month.
  - **New task:** choose repo → pick an issue or write a prompt → Saga conversation view.
  - **Task view:** timeline of the whole task (Saga rounds, Thor runs, Forseti verdicts, owner decisions), live stream pane for the active agent, links to issue/branch/PR, cost so far, controls (stop, decide, raise budget).
  - **Settings:** GitHub token, repos, per-agent model/effort, budgets.
- Owner can **stop** any running agent from the dashboard at any time. Owner can inject a note to Thor between runs (via "back to Thor"); live mid-run steering is not in scope for v1.

## 11. Tech stack (calls made in design)

- **Language:** TypeScript throughout (Node.js ≥ 20).
- **Server:** Node + Fastify (HTTP + WebSocket), single process, binds to `127.0.0.1`.
- **Agents:** `@anthropic-ai/claude-agent-sdk` — `query()` per agent run, system prompts per agent, tool allowlists, `PreToolUse` hooks for guardrails, SDK sub-agents for Thor's helpers.
- **GitHub:** Octokit REST client; `git` CLI for clone/branch/push in workspaces.
- **Persistence:** SQLite (tasks, state transitions, runs, stream events, costs). Single file under `~/.heimdall/`.
- **Frontend:** React + Vite, served by the same Node process.
- **Tests:** Vitest. Agents and GitHub mocked behind interfaces so the state machine, guardrail hooks and budget logic are testable without network or tokens.

Builder should verify exact Agent SDK option names (hooks, sub-agent definitions, cost fields, abort/interrupt) against current SDK docs before relying on them.

## 12. Left to the builder

- Exact prompts for Saga, Thor and Forseti (must reflect roles above; Forseti's verdict via structured output).
- Exact hook patterns and their test suite.
- Dashboard visual design and component structure.
- Schema details for SQLite.
- Default budget values.
- Workspace cleanup policy for approved/merged tasks.
