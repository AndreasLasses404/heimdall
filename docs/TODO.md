# Heimdall to-do

Work we have agreed to do later. Newest decisions first within each section.

## Next up

- [ ] **Live smoke test** (plan Task 14 step 6) on `AndreasLasses404/throwaway`, issue #1. Run when the Pro 5-hour window has room. Use Sonnet for Thor and Forseti and set Thor's maxTurns to about 40 for the test. Checklists: `.superpowers/sdd/2026-11-26-heimdall/final-fix-report.md` and `rereview-fix-r1-report.md`.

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

## Known limitations (accepted for v1, revisit)

- [ ] Concurrent runs can overshoot the daily cap. The reservation is not atomic across runs (final review I5).
- [ ] A highly compressed blob in Thor's commit could fill the disk when Forseti's review worktree is checked out. Consider capping uncompressed blob size in the quarantine.
- [ ] A git process Heimdall started outlives a hard exit of Heimdall (crash, kill -9), and Ctrl-C doesn't reach an in-flight push. Track git process groups and kill them in `stop()`.
- [ ] The Settings repo checklist also lists repos the token can only read (public repos). Mark or hide repos without push access.
- [ ] The stream pane's per-run cost line is not labelled "≈ API-equivalent" in subscription mode.
- [ ] The task view makes an extra `/api/spend` request just to learn the auth mode.
- [ ] Heimdall's git doesn't inherit proxy or CA env vars (`HTTPS_PROXY`, `SSL_CERT_FILE`). Add a config option if a network needs them.
