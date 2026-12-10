# Prototype changes to Urd's Well cards: design

Date: 2026-12-09. Size: small change (one skill, no Heimdall code).

## Intent

The owner iterates on UI prototypes as Claude artifacts. After changing one, they want the changes turned into cards in Urd's Well, which they then send to Mímir for refinement. This replaces reading the prototype by hand and writing the to-dos themselves.

## Goals

- One command in a Claude Code session ("file cards from my prototype changes" plus the artifact link) produces one card per visible change since the last run.
- Each card stands on its own as a prompt for Mímir: behaviour, not implementation, plus the path to the prototype.
- Changes that need backend work produce a paired card on the backend repo.

## Non-goals

- No new Heimdall agent, UI button, endpoint or watcher.
- No automatic runs on new artifact versions.
- No refinement: that is Mímir's job.

## Anti-goals

- Cards the owner did not want (noise on the board).
- Guessing the repo.
- Any change to Heimdall's agent sandbox or auth (agents keep no connectors and no claude.ai login).

## Approaches

1. **Skill in Claude Code (picked).** Claude already has the artifacts connector and the `heimdall` CLI in WSL; `heimdall well add` writes the database without the server. No new plumbing.
2. Heimdall agent with a UI button. Rejected: Heimdall would need a way to fetch artifact versions, and agents have no connectors or claude.ai login.
3. Automatic on every new version. Rejected: same plumbing plus a watcher, and it files cards the owner did not ask for.

## Decisions

- **Runs in Claude Code in WSL.** Claude Desktop on Windows has no shell for `heimdall well add`.
- **Change detection by snapshot in the repo.** The connector serves only the live version, so the skill saves the version it filed from to `docs/design/<name>.html` in the frontend repo and diffs the live artifact against it next time. Git keeps the history; Mímir and Eitri can read the prototype.
- **First run on an artifact** records the baseline only and files no cards.
- **Repo mapping lives in the snapshot.** A header comment in the snapshot holds the artifact slug, the frontend repo and the backend repo (if any). On the first run the owner confirms the frontend repo (default: the repo of the current checkout) and names the backend repo, if there is one. Later runs find the snapshot by slug in the current checkout; if none matches, the skill asks. It never guesses.
- **One card per visible change**, titled as behaviour ("Move the reply box above the history on the task page"); notes say what changed and why it matters as far as the prototype shows, and give the prototype path.
- **Paired cards.** When a change clearly needs backend work, the skill files a second card on the backend repo; each card's notes name the other.

## Calls made by Claude (check these)

- **Preview before filing.** The skill shows the proposed cards and files only the ones the owner approves (guards the "unwanted cards" anti-goal).
- **No duplicates.** Before proposing, it reads `heimdall well list --repo <repo>` and skips changes an open card already covers.
- **Snapshot update.** The snapshot is overwritten after the cards are filed, and the skill commits it on a branch for the owner to merge (never pushes to `main`).
- **Card origin stays `cli`.** No new `CardOrigin` value until something needs to tell these cards apart (YAGNI).
- **Where the skill lives.** Source in `docs/prototype-cards-skill.md`, installed at `~/.claude/skills/prototype-cards/SKILL.md`, the same way as `urds-well`.

## Left to the builder

- The exact header-comment format in the snapshot.
- How the skill words its diff summary and the card notes.
- How the skill tells a visible change from markup noise (reformatting, renamed classes).
