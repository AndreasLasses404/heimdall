# Heimdall to-do

Work we have agreed to do later. Newest decisions first within each section.

## Next up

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
