# Heimdall to-do

Work we have agreed to do later. Newest decisions first within each section.

## Next up

- [ ] **PRIORITY 1: Urd's Well (task board).** A Jira-style board in the Heimdall dashboard, not a new agent. Every item on this to-do list becomes a card that can be passed to Saga for refinement.
  - Naming: the tab is "Urd's Well" (Urðarbrunnr, where the Norns tend fate). The Norns aren't agents, which keeps god names for agents only. Three column groups, each with its Norn as a small subtitle over plain column names:
    - **Skuld** ("what shall be"): Backlog.
    - **Verdandi** ("what is becoming"): Saga (refining / your review) → Queued → Thor → Forseti → Awaiting your merge.
    - **Urd** ("what was"): Done (merged, approved), with discarded and closed collapsed.
  - Backlog cards are a new pre-Saga state, stored in Heimdall's database per repo: title, notes and an order you set by dragging. Nothing reaches GitHub until handoff, as with prompt tasks today.
  - "Send to Saga" on a card starts refinement with the card's text as the prompt. The card keeps the same identity through the columns, so the board is the task list.
  - The board has no agent of its own: moving cards costs nothing, and only Saga, Thor and Forseti spend usage.
  - Seed it from this file: import the items below as Backlog cards for the Heimdall repo. That needs the Heimdall repo in `repos`, and Thor then works on Heimdall's own code in a clone, as with any repo. You still merge.
  - Covers the "Awaiting your merge" list below, and is where the Merge button lives.

- [ ] **Decide: label issues "abandoned" on discard?** Discarding a task that has an issue (one that came from an issue, or one handed off once) labels it `heimdall:abandoned`. That now also happens when you discard during refinement.

## Features

- [ ] **Forseti reviews my PRs.** The Forseti tab lists open PRs in the configured repos, including PRs Heimdall did not open (e.g. PRs you raise in TemplateProject). You pick one and Forseti reviews it read-only in a sandboxed worktree. The verdict and findings stay in Heimdall. Nothing is posted to GitHub in the first version.
  - Heimdall fetches the PR head (`refs/pull/N/head`, so fork PRs work) into its trusted clone and never pushes to a branch it didn't create.
  - The token needs read access to Contents and Pull requests on each such repo.
  - Later: a "Post to PR" button (it posts under your GitHub account).
- [ ] **Dial down automation (decide what first).** Candidates:
  - Forseti's review is posted to the PR automatically. Make it manual: review in Heimdall, then a "Post to PR" button.
  - Forseti starts automatically when Thor finishes. Make it manual: a "Send to Forseti" button.
  - The autonomous fix loop (up to 2 rounds of Forseti → Thor). Turn it off: every non-approve verdict comes to you.

  Each could be a per-repo or global setting so automation can be turned back on later.
- [ ] **Paginate the task list and split finished tasks into a history view.** `/api/tasks` returns every task ever created, and Home's "All tasks" list grows forever. Page the API, and show finished tasks (approved, merged, closed, discarded) in a history view, filterable by repo and state. The task board's Done column builds on this.
- [ ] **"Awaiting your merge" list.** Heimdall PRs that Forseti approved and that are still open.
- [ ] **Merge on my say-so.** A "Merge" button on a Heimdall PR that Forseti approved: Thor merges it only when you press it, never automatically. Nothing in Heimdall merges on its own, not after approval and not in the fix loop.
  - Heimdall's trusted side does the merge through the GitHub API, not the Thor agent: the agents never hold the token. The UI credits it to Thor.
  - Confirm before merging (like Discard). Show the PR, the base branch and the merge method.
  - Refuse if the PR isn't approved, isn't mergeable (conflicts, failing required checks) or its head moved since Forseti's review. Never force or bypass branch protection.
  - The token needs write access to Pull requests and Contents on each repo.
  - Fits with the "Awaiting your merge" list: the button lives there and on the task view.

## Known limitations (accepted for v1, revisit)

- [ ] The denylist's `dynamic-command` rule blocks a plain heredoc write such as `cat > src/x.js <<'EOF' … EOF` (seen in the smoke test). Thor falls back to the Write tool, so it costs a turn, not the task.
- [ ] Workspaces created before ad4ea64 lack the `.git/info/exclude` entries for the sandbox's placeholder dotfiles.
- [ ] Not exercised live: Ctrl-C during a push, the OS-layer home-read deny on its own, the git alternates probe (R12) and the Write/Edit TOCTOU probe.

- [ ] Concurrent runs can overshoot the daily cap. The reservation is not atomic across runs (final review I5).
- [ ] A highly compressed blob in Thor's commit could fill the disk when Forseti's review worktree is checked out. Consider capping uncompressed blob size in the quarantine.
- [ ] A git process Heimdall started outlives a hard exit of Heimdall (crash, kill -9), and Ctrl-C doesn't reach an in-flight push. Track git process groups and kill them in `stop()`.
- [ ] The Settings repo checklist also lists repos the token can only read (public repos). Mark or hide repos without push access.
- [ ] The stream pane's per-run cost line is not labelled "≈ API-equivalent" in subscription mode.
- [ ] The task view makes an extra `/api/spend` request just to learn the auth mode.
- [ ] Heimdall's git doesn't inherit proxy or CA env vars (`HTTPS_PROXY`, `SSL_CERT_FILE`). Add a config option if a network needs them.
