# Prototype changes to Urd's Well cards: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Claude Code skill, `prototype-cards`, that diffs a prototype artifact against its last snapshot in the repo and files one Urd's Well card per visible change, with paired backend cards.

**Architecture:** No Heimdall code. The skill is a markdown file kept in the repo (`docs/prototype-cards-skill.md`) and installed to `~/.claude/skills/prototype-cards/SKILL.md`, like `urds-well`. It uses the claude-artifacts connector (`get_artifact`, `read_artifact`) and the `heimdall well list|add` CLI.

**Tech Stack:** Claude Code skill (markdown with YAML front matter), claude-artifacts MCP, `heimdall` CLI, git, `gh`.

**Spec:** `docs/superpowers/specs/2026-12-09-prototype-to-cards-design.md`

## Global Constraints

- Runs in Claude Code in WSL only; never files cards from a session without a shell.
- Never guesses a repo; asks when the slug maps to no snapshot or to more than one.
- First run on an artifact records the baseline and files no cards.
- Shows proposed cards and files only the ones the owner approves.
- Skips changes an open card on that repo already covers (`heimdall well list --repo <repo>`).
- Card titles describe behaviour, imperative, at most 200 characters; notes give the prototype path and, for a pair, name the other card.
- Commits only the snapshot file, on a branch; never pushes to `main`; returns to the branch the owner was on.
- No new `CardOrigin`; cards are `cli`.
- The agents are named Mímir (refines) and Eitri (builds) in all copy.

## Review Focus

1. **Artifact unchanged since the snapshot** (live version id equals the header's `version`): say so and stop; no cards, no commit.
2. **Owner approves none of the proposed cards:** still update and commit the snapshot, so the same changes aren't proposed again.
3. **Slug found in two snapshot files**, or in none while a first run is not intended: ask which file/repo; never pick.
4. **Checkout's `origin` is not a Heimdall repo** (`heimdall well add` exits 2): stop and ask, as in `urds-well`.
5. **Markup-only change** (reformatting, class renames, reordered attributes with the same rendered result): propose no card for it.

Each is a scenario in Task 2's live check.

---

### Task 1: Write and install the skill

**Files:**
- Create: `docs/prototype-cards-skill.md`
- Install: `~/.claude/skills/prototype-cards/SKILL.md` (copy of the above)

**Interfaces:**
- Consumes: `heimdall well list [--repo owner/name]`, `heimdall well add --title <t> --repo <owner/name> --notes-file <path>` (prints `Added <id>: <title> (<repo>)`; exit 2 on unknown repo or bad field); artifacts connector `get_artifact(slug)` → `{version, title, …}`, `read_artifact(slug)` → live `index.html` (read in parts past ~1 MiB).
- Produces: the snapshot header format below, which later runs parse.

**Snapshot header (first line of `docs/design/<kebab-title>.html`):**

```html
<!-- prototype-cards: {"slug":"<uuid>","version":"<version id>","frontend":"owner/name","backend":"owner/name"} -->
```

`backend` is omitted when the prototype has none. The rest of the file is the artifact's `index.html` exactly as served.

- [ ] **Step 1: Write `docs/prototype-cards-skill.md`**

Front matter `name: prototype-cards`; description triggers on the owner asking to file, turn into cards, or "pick up" changes from a prototype or artifact. Body, in the voice of `docs/urds-well-skill.md`, covers in order:

1. **Find the snapshot:** grep `docs/design/` in the current checkout for `"slug":"<slug>"`. One match → use it. None → first run (step 2). Several → ask.
2. **First run:** confirm the frontend repo (default: the checkout's `origin`), ask for the backend repo (or none), write the snapshot with the header, commit it (step 7), tell the owner the baseline is recorded and nothing was filed.
3. **Diff:** `get_artifact`; if `version` equals the header's, say it's unchanged and stop. Otherwise `read_artifact` and compare with the snapshot body. List visible changes only; ignore markup noise.
4. **Dedupe:** `heimdall well list --repo` for the frontend and backend repos; drop changes an open card covers.
5. **Preview:** show each proposed card (repo, title, notes; pairs shown together) and ask which to file.
6. **File:** for each approved card, write notes to a temp file and run `heimdall well add --repo <repo> --title … --notes-file …`. File the frontend card first (its notes name the backend card by repo and title, since there is no id yet), then the backend card (its notes name the frontend card's id). Report every `Added …` line.
7. **Save the snapshot**, even if none were approved: overwrite the file with the new header (`version` updated) and body; `git switch -c prototype/<kebab-title>-<YYYY-MM-DD>`; `git add` that one file; commit; `git push -u origin`; `gh pr create --base main`; `git switch -` back to the owner's branch. Report the PR link.

Card notes template: what changed, why it matters as far as the prototype shows, `Prototype: docs/design/<file>.html (artifact <slug>, version <id>)`, and for a pair `Paired with <repo>: <title>` (frontend card) or `Paired with <id> on <repo>: <title>` (backend card). Notes must stand alone as Mímir's prompt.

"When it fails" section: reuse `urds-well`'s three cases (exit 2 repo, exit 2 field, command not found) by pointing to that skill, not copying it.

- [ ] **Step 2: Install**

Run: `mkdir -p ~/.claude/skills/prototype-cards && cp docs/prototype-cards-skill.md ~/.claude/skills/prototype-cards/SKILL.md && diff -q docs/prototype-cards-skill.md ~/.claude/skills/prototype-cards/SKILL.md`
Expected: no output from `diff`.

- [ ] **Step 3: Commit**

```bash
git add docs/prototype-cards-skill.md docs/superpowers/specs/2026-12-09-prototype-to-cards-design.md docs/superpowers/plans/2026-12-09-prototype-to-cards.md
git commit -m "Add the prototype-cards skill: file Urd's Well cards from prototype changes"
```

### Task 2: Live check against a throwaway artifact

Uses the owner's `AndreasLasses404/throwaway` repo (already on the token) as both frontend and backend. Ask the owner before starting: it files real cards there, which they discard afterwards in the UI.

- [ ] **Step 1: Baseline.** Publish a private test artifact (a small page with a list and a button). Run the skill from a throwaway checkout with frontend and backend both `AndreasLasses404/throwaway`.
Expected: snapshot written with the header; PR opened on throwaway; "nothing filed"; back on the original branch.

- [ ] **Step 2: Unchanged** (Review Focus 1). Run again without changing the artifact.
Expected: "unchanged", no cards, no branch.

- [ ] **Step 3: Real change plus noise** (Review Focus 5). Republish with one visible change that needs data ("show a count next to each item") and a reformatting-only change. Merge step 1's PR, pull, run.
Expected: preview proposes exactly one frontend card and one paired backend card, nothing for the reformatting.

- [ ] **Step 4: Approve none** (Review Focus 2). Decline all.
Expected: no cards; snapshot PR still opened with the new version.

- [ ] **Step 5: Approve.** Revert to step 3's snapshot locally (don't merge step 4's PR), run, approve both.
Expected: two `Added …` lines; the frontend card names the backend card by title, the backend card names the frontend card's id; `heimdall well list --repo AndreasLasses404/throwaway` shows both.

- [ ] **Step 6: Dedupe.** Run the same again.
Expected: nothing proposed (open cards cover it).

- [ ] **Step 7: Ambiguity and unknown repo** (Review Focus 3, 4). Copy the snapshot to a second file and run: expect a question, not a pick. Run from a checkout of a repo not on the token: expect a stop-and-ask on exit 2.

- [ ] **Step 8: Fix and clean up.** Fix any skill wording the checks exposed, re-copy (Task 1 Step 2), commit. Close the throwaway PRs, delete the test artifact (owner confirms), and ask the owner to discard the test cards.
