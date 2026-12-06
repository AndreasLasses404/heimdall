# Heimdall: functional description for a design prototype

## What it is
Heimdall is a **local, single-user web dashboard** (`localhost:4321`) that runs three AI agents against your GitHub repos. Heimdall itself is plain code, not an AI. It moves each task through a fixed pipeline and stops to ask you at every decision that matters. The theme is Norse.

| Agent | Job | Output |
|---|---|---|
| **Saga** | Refines tasks | A conversation that produces a *refined task*: title, goal, context, acceptance criteria, out of scope, notes for Thor |
| **Thor** | Writes the code | A branch, a PR and a *work report*: summary, files changed, tests run, whether tests passed, concerns. Can run up to 3 helper sub-agents |
| **Forseti** | Reviews PRs | A *verdict* (`approve` / `fix` / `re_refine`) with a summary and findings rated `blocker` / `major` / `minor`, each with an optional file:line and suggestion |

**Core promise to show in the design:** nothing is merged until you press Merge and confirm. You are always the gatekeeper.

## Task lifecycle (the most important thing to visualise)

```
refining ─► refinement_review ─► queued ─► building ─► reviewing ─► approved ─► merged
 (Saga)      (YOUR TURN)        (waits    (Thor)      (PR +         (YOUR
                                 for Thor)             Forseti)      MERGE)
```

- **Fix loop:** a `fix` verdict sends the task back to Thor automatically, up to **2 rounds**. After that, or on a `re_refine` verdict, it goes to `awaiting_decision`.
- **"Needs you" states:** `refinement_review`, `awaiting_decision`, `paused_budget`.
- **Ways a task ends up in `awaiting_decision`:** fix cap reached, re-refine requested, stopped by you, run failed, interrupted by a restart.
- **Terminal states:** `merged`, `closed` (PR closed on GitHub), `discarded`.
- **Stop:** available while a task is running or queued.

## App shell
- **Left sidebar:** the brand (ᚺ rune + "Heimdall"), then Home, Urd's Well, Saga ("Refines tasks"), Thor ("Writes the code"), Forseti ("Reviews PRs"). Settings sits at the bottom.
- **Usage header on every page:** two thin bars, **5h** and **Week**, showing Claude plan usage. Each has a percentage, a "resets in 2h 14m" note and a status (allowed / warning / rejected). With no data yet, it shows "no data yet".
- **Council drawer:** a toggle opens a right-side drawer showing the agents' exchanges for one task as a chat-style feed, newest first. Entries look like *You → Saga: "Asked Saga"*, *Saga → You: "Saga replied"*, *Thor: "Work report (tests passed)"*, *Forseti: "Verdict: fix"*, *Heimdall: "Opened PR #12"*. Each entry has a tone (ok / warn / bad) and a relative time. On a task page the drawer follows that task; elsewhere it has a task picker.

## Screens

### 1. Home (overview)
- **Usage panel:** today's spend against the daily cap, plus month to date. On a subscription it is labelled "≈ API-equivalent, not billed".
- **Pro usage panel:** rate-limit windows, most severe first.
- **Running:** tasks currently refining, building or reviewing, each with a state badge, a cost badge and a live "last line" of agent output.
- **Needs you:** tasks waiting for you, with a highlighted "needs you" badge. Empty state: "All clear."
- **Queue:** Thor's queue in order, with Up/Down reordering.
- **All tasks:** every task with its state and cost.

### 2. Urd's Well (kanban to-do board)
The board has three sections, one per Norn:
- **Skuld — To Do ("what shall be"):** the backlog. Cards have a title, notes and a repo badge, with actions **Send to Saga**, **Edit** and **Delete** (two-step confirm). Cards can be reordered by drag or Alt+↑/↓.
- **Verdandi — In Progress ("what is becoming"):** columns **Saga → Queued → Thor → Forseti → Awaiting your merge**. Task cards show the title, a repo badge and a "Needs you" highlight. Cards in "Awaiting your merge" have a Merge button. Queued cards can be reordered.
- **Urd — Done ("what was"):** merged tasks, plus collapsed counts ("Discarded: 3 · Closed: 1").
- **Toolbar:** an **Add card** dialog (repo, title, notes) and an **All repos** filter.
- **Drag and drop starts actions.** A backlog card dropped on Saga starts a Saga run. A refined task dropped on Queued/Thor hands it to Thor. A task awaiting a decision can be dropped back on Saga or forward to Thor. **Every drop shows a confirm dialog**, for example: *"Hand 'X' to Thor? This queues a Thor run on your Pro usage."* Valid drop columns highlight while you drag, a drop indicator shows the position, and the board auto-scrolls near the edges. Alt+←/→ does the same as a drag.
- Cards can also come from the CLI (`heimdall well add`) and appear within a few seconds.

### 3. Saga (new task)
- A repo picker with no default; you must choose.
- Tabs: **Prompt** (free-text textarea) or **From issue** (radio list of open GitHub issues).
- Primary button: **Start with Saga**.

### 4. Task detail (the main working screen)
- **Header:** the refined title, a repo link, a state badge, a cost badge, and links to the issue, PR and branch. **Stop** (danger) while running; **Merge** when approved.
- **Saga conversation:** your messages and Saga's replies. Each reply has a summary, collapsible full findings, numbered questions and a collapsible refined task.
  - Callouts: **"Needs your answer"** (questions but no task yet), **"Open questions: answer them, or hand to Thor to accept Saga's defaults"**, or **"Ready to hand to Thor"**.
  - When it's your turn: a reply textarea, **Ask Saga to revise**, **Hand to Thor** (labelled "accept Saga's defaults" when questions are still open) and **Discard**.
- **Your decision panel** (when awaiting a decision): a heading with the reason, e.g. "Forseti escalated: findings remain after 2 fix rounds". An optional notes field for the next run, and buttons **Saga** / **Thor** / **Discard**.
- **Budget paused panel:** "Raise by $ [5]" with **Raise** and **Stop**.
- **Live stream:** the agent output, grouped by run (agent name + run id). It contains streaming text, collapsible "thinking", tool calls (`Bash(npm test…)`) with expandable input and result, red **blocked** rows for sandbox denials, errors, and an end-of-run line ("done – 42 turns, ≈$1.23"). Sub-agent output is tagged "helper". It auto-scrolls unless you scroll up.
- **Timeline:** state transitions with timestamps, plus the latest Forseti verdict with severity-badged findings.

### 5. Merge confirm (dialog)
Shows the PR number and title, base ← head branch, and the merge method (squash / merge / rebase). It warns when non-required checks are failing. If the PR can't be merged, it shows the reason and only offers Cancel. Otherwise the buttons are **Confirm** / **Cancel**.

### 6. Thor
- **At the forge:** live runs of building tasks. Empty state: "Thor is idle."
- **Queue:** reorderable.
- **Recent work:** work reports with a tests passed/failed badge, the number of files changed and a summary.

### 7. Forseti
- **Pull requests:** a repo picker, then every open PR in that repo, whoever opened it. Each shows author, draft and fork badges, and a review badge with a "head moved" warning when the PR changed after review. Actions are **Review** for PRs Heimdall didn't open, or a link to the Heimdall task. These standalone reviews are read-only and post nothing to GitHub. A running review shows a live stream and a Stop button.
- **In review:** live Forseti runs.
- **Recent verdicts:** a verdict badge, "fix round 1/2", a PR link, a summary and severity counts ("2 major, 1 minor").
- **Recent PR reviews:** the standalone reviews.

### 8. Review detail
The PR title, repo#number, state, verdict and cost badges, the reviewed commit SHA, findings grouped by severity, and the live stream.

### 9. Settings
- **Agent authentication:** Claude subscription or API key.
- **GitHub token:** password field, "leave blank to keep current".
- **Repos:** a read-only list (the repos come from the token's access), with a **Refresh** button.
- **Agents:** per agent, Model, Effort (low → max) and Max turns.
- **Budgets:** per task (default $5) and per day (default $20).
- **Network allowlist:** default domains, plus a list per repo.
- Each setting has inline help. The page has a single **Save settings** button, with a "restart required" message after a token change.

## Visual vocabulary
- **Badges:** task state, "needs you" (the main accent), verdicts (approve / fix / re_refine), severities (blocker / major / minor), tests passed/failed, draft, fork, head moved.
- **Costs** always appear with an "≈ API-equivalent" qualifier on a subscription. They act as a usage brake, not a bill.
- **Tones:** ok, warn and bad for timeline and council entries.
- **Danger actions** (Stop, Discard, Delete) always need a confirm step. So do all agent-starting moves and Merge.
- **Live data:** everything updates over a WebSocket stream, so design for streaming text, pulsing "running" indicators and empty states for every list.
