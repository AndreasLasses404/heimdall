# Urd's Well — design

Status: approved by the owner (2026-11-29). Priority 1 in the backlog.

## Intent

Heimdall gets one place for all planned work across the repos it manages: a Jira-style board called **Urd's Well**. It replaces `docs/TODO.md` as the to-do list. Each item is a card you can send to Saga for refinement. From there the card follows its task through the agents to done.

You add cards in two ways:
- by hand in the Urd's Well view;
- from a Claude session, such as a Claude Code session in any repo. When we agree on later work, Claude adds a card instead of editing a markdown file.

Adding from a Claude session must work **whether or not Heimdall is running**. You only run Heimdall while supervising it.

Heimdall isn't only for improving Heimdall, so every card names the repository it's for.

## Goals

- A card model stored as a proper table in Heimdall's database: title, notes, repo, order, origin, and the task it became.
- A board tab, **Urd's Well**, with three column groups, each with its Norn as a small subtitle over plain column names:
  - **Skuld** ("what shall be"): Backlog.
  - **Verdandi** ("what is becoming"): Saga (refining / your review) → Queued → Thor → Forseti → Awaiting your merge.
  - **Urd** ("what was"): Done (merged), with discarded and closed collapsed. Approved-but-unmerged tasks sit in Verdandi's "Awaiting your merge".
- Adding, editing and deleting cards by hand, and reordering Skuld by dragging.
- A "Send to Saga" action on a Skuld card that creates the task with the card's text as Saga's prompt.
- A `heimdall well` command that adds and lists cards with the server running or not.
- A personal Claude skill that tells any Claude session how to add a card.
- A one-time import of `docs/TODO.md` into Skuld cards for the Heimdall repo. Afterwards the file is reduced to a pointer.
- Paged, bounded lists for the board's API and for Urd. This absorbs the to-do item "Paginate the task list and split finished tasks into a history view".

## Non-goals

- No new agent and no god name: the board spends no usage. God names stay reserved for agents.
- Dragging a card in Verdandi or Urd does nothing. Those columns are moved by the agents and your existing buttons only.
- No sync with GitHub issues or Projects. A card reaches GitHub only through the existing flow: Saga, then handoff creates or comments on the issue.
- No keeping `docs/TODO.md` and the board in sync. The import is one-way and runs once.
- Home stays as it is for now. Replacing its "All tasks" list with the board is a later decision.
- No assignees, labels, story points or due dates.

## Kept open for later: an agent that improves new cards

You may later want an agent, possibly Saga, that takes a card as typed (by hand or from a Claude session) and rewrites it into a better task before it sits in Skuld. That is **not** part of this work. The design keeps the door open without building for it:

- Every card is created and changed through one path, `CardStore.add` and `CardStore.update`. A later "improve this card" step plugs in there and doesn't need a second way in.
- Skuld cards stay editable until they're sent to Saga, so an agent's rewrite is just an update to title and notes.
- `origin` is an open set (`ui`, `cli`, `import` today), so a later value such as `agent` needs no schema change.
- Spending usage on a card would be an explicit action, like "Send to Saga" today. It never happens automatically on creation unless you later decide otherwise.

Nothing speculative is added now: no extra columns, no draft fields, no agent hooks.

## Anti-goals (a failure even if it works)

- A card action that starts an agent run you didn't ask for. Only "Send to Saga" starts one, explicitly.
- Two lists of truth: cards and tasks drifting apart, or `docs/TODO.md` still being edited.
- The CLI corrupting or locking the database while the server runs.
- Cards created by a Claude session for repos Heimdall doesn't manage, silently going nowhere.

## Constraints (from the project)

- Clean Architecture as in the repo: domain types in `src/tasks/`, persistence in a store class over `node:sqlite`, HTTP in `src/server/app.ts` with zod validation, effects in the orchestrator. The CLI is a second entry point beside `src/main.ts` and reuses the same store; it does not duplicate SQL.
- Migrations are the append-only list in `src/db/migrations.ts`. The DB already runs in WAL mode.
- REST follows the existing `/api/...` (unversioned) convention, with plural nouns and no verbs in paths. Errors keep the existing handler (409 for `InvalidTransition`, 400 for validation).
- The web UI follows the existing hand-rolled hooks (`useTasks` and the websocket `state` events). There's no TanStack Query and no drag-and-drop library: use native HTML5 drag and drop plus keyboard reordering. No new npm packages.
- Node 26 + TypeScript strict, Vitest + Testing Library, `npx tsc --noEmit -p .`, `npm run build:web`.

## Approaches considered (for adding cards with Heimdall off)

1. **CLI writing through the shared store into SQLite (chosen by the owner).** One code path for validation and storage. It works with the server up or down, and returns the card ID right away. Cost: two processes write to one DB, so the connection needs a busy timeout.
2. An inbox folder (`~/.heimdall/inbox/`) imported at startup or by a watcher. Fewest moving parts, but validation errors surface late and no ID comes back.
3. The API when the server is up, otherwise the inbox. The board updates instantly, but there are two ways in to build and test.

## Design

### Card model (owner: a database model)

New migration with a `cards` table:

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | UUID |
| `repo` | TEXT NOT NULL | `owner/name`, must be in `cfg.repos` |
| `title` | TEXT NOT NULL | 1–200 chars |
| `notes` | TEXT NOT NULL DEFAULT '' | markdown, ≤ 20 000 chars |
| `position` | REAL NOT NULL | order within the repo's Skuld; fractional so a move rewrites one row |
| `origin` | TEXT NOT NULL | `ui`, `cli` or `import` |
| `task_id` | TEXT NULL UNIQUE | set by "Send to Saga"; references `tasks.id` |
| `created_at`, `updated_at` | TEXT NOT NULL | ISO timestamps |

Indexes on `(repo, position)` and `task_id`.

- *My call:* a card's column is **derived, never stored**. No `task_id` means Skuld. With a task, the column comes from the task's state (mapping below). This keeps one source of truth.
- *My call:* tasks created outside the board (the Saga tab, or from an issue) also show in Verdandi and Urd as task-only cards, so the board shows all work. They have no row in `cards`.
- *My call:* a card with a task can't be edited or deleted. The task owns it from then on. A Skuld card can be edited and deleted (with confirmation).

Column mapping from `TaskState`:
- `refining`, `refinement_review` → Saga
- `queued` → Queued
- `building` → Thor
- `reviewing` → Forseti
- `paused_budget` → the column of `pausedFrom` (`refining` → Saga, `building` → Thor, `reviewing` → Forseti), flagged "Needs you"
- `awaiting_decision` → Forseti if the task has a `lastVerdict`, else Thor if it has a `lastReport`, else Saga, flagged "Needs you"
- `approved` → Awaiting your merge
- `merged` → Done
- `closed`, `discarded` → the collapsed part of Urd

### Domain and store

- `src/well/types.ts`: the `Card` type, `NewCard` (repo, title, notes, origin) and `CardPatch`. Plus pure functions `columnOf(task)` and `positionBetween(before?, after?)`.
- `src/well/cardStore.ts`: `CardStore` over the same `DatabaseSync`, with `add`, `get`, `list` (filtered by repo, paged with a cursor), `update`, `move`, `remove` and `linkTask`. Validation lives here (zod schemas shared with the HTTP layer), so the CLI and the API validate identically.
- `openDb` sets `PRAGMA busy_timeout = 5000` so the CLI and the server wait for each other instead of failing with `SQLITE_BUSY`.

### Send to Saga

`POST /api/tasks` accepts `{ cardId }` as a third source, beside `prompt` and `issueNumber`. The orchestrator builds Saga's prompt from the card (title, a blank line, notes), creates an ordinary prompt task (source `{ kind: 'prompt' }`) and sets `cards.task_id`, all in the same serialized step. A card already linked gives 409.

- *My call:* the task keeps source `prompt` and the link lives only on the card, so handoff (which creates the GitHub issue for prompt tasks in `recordHandoff`) and every other task path work unchanged.

- *My call:* this reuses the task-creation endpoint rather than adding a verb path. "Create a task from this card" is a create.

### REST API

| Method and path | Purpose | Status codes |
|---|---|---|
| `GET /api/cards?repo=&limit=&cursor=` | Skuld cards, ordered by position | 200 |
| `POST /api/cards` | add (`origin` forced to `ui`) | 201 + `Location` |
| `PATCH /api/cards/:id` | edit title/notes, or move with `{ before?, after? }` card IDs | 200, 404, 409 if linked |
| `DELETE /api/cards/:id` | delete a Skuld card | 204, 404, 409 if linked |
| `GET /api/board?repo=&doneLimit=&doneCursor=` | the whole board: Skuld cards plus Verdandi tasks (bounded by the queue and running work) plus a page of Urd | 200 |

Paging: `limit` defaults to 50, max 200, with an opaque cursor. Urd is always paged; Skuld and Verdandi are paged at the same limits. `GET /api/tasks` gets the same `limit`/`cursor` parameters (default 50), for the pagination to-do item.

### CLI: `heimdall well`

- Entry point `src/cli/heimdall.ts`, with `package.json` `"bin": { "heimdall": "src/cli/heimdall.ts" }` (runs on Node 26 type stripping, like `src/main.ts`).
- `heimdall well add --repo owner/name --title "…" [--notes "…" | --notes-file path]`: validates through `CardStore`, appends to the end of the repo's Skuld, and prints the card ID and title.
- `heimdall well list [--repo owner/name]`: Skuld cards in order.
- Reads `loadConfig()` for `HEIMDALL_HOME` and `repos`, and opens the DB through `openDb` (migrations included).
- Exit codes: 0 ok, 2 invalid input (with the zod message), 1 any other error. Never prints secrets.
- *My call:* `--repo` may be omitted inside a git checkout whose `origin` points to a configured repo. A repo that isn't configured is an error that lists the configured repos (anti-goal: no silent cards).

### Live board updates

- The view refetches `/api/board` after each of its own card actions, and on websocket `state` events (task changes).
- For CLI writes the server never sees, the Urd's Well view also refetches `/api/board` every 5 s while it's visible (`document.visibilityState`).

### Board UI

- A new tab, **Urd's Well**, between Home and Saga (route `#/well`), with a repo filter that defaults to all repos.
- Skuld: an "Add card" form (repo, title, notes), cards ordered by position, drag to reorder plus keyboard reordering (Alt+↑/↓ on a focused card). Each card has Edit, Delete (confirm) and **Send to Saga**, which opens the task view.
- Verdandi and Urd: read-only cards showing the task title (the refined title once Saga has one, otherwise the card title, otherwise the repo), repo, state badge and cost. A "Needs you" flag shows for `awaiting_decision`, `paused_budget` and `refinement_review`. Clicking opens the task view.
- Urd: a "Show more" button pages back through history. Discarded and closed are collapsed behind a count.
- Accessibility: columns are lists with headings, and cards are focusable with labelled buttons.

### Claude skill

A personal skill `~/.claude/skills/urds-well/SKILL.md`. Its trigger is: when you and Claude agree on work for later, or you ask to "add to the list", "put it in Urd's Well" or "add a to-do". It tells Claude to:
- run `heimdall well add` with the repo (defaulting to the current checkout), a short imperative title and notes that carry the agreed details;
- report the card ID;
- never edit `docs/TODO.md` for this.

The skill lives outside the repo (it's personal), so the plan writes it and states its path. *My call:* also keep a copy at `docs/urds-well-skill.md` in the repo, so it's versioned with the CLI it describes.

### Import of `docs/TODO.md` (one time)

- `heimdall well import-todo docs/TODO.md --repo AndreasLasses404/heimdall` turns each top-level `- [ ]` item into a card. The bold lead becomes the title (or the first sentence). The rest of the item, including nested bullets, becomes the notes. The section name becomes a first notes line ("From: Known limitations"). The file order is kept.
- It refuses to run twice for the same repo, and refuses if it finds any `origin = 'import'` card for that repo.
- Afterwards `docs/TODO.md` is replaced with a short pointer to Urd's Well and the `heimdall well` command. That's a committed change, made by the plan's last task.
- Prerequisite: `AndreasLasses404/heimdall` must be in `repos` in `~/.heimdall/config.json`. The plan adds it, with your approval, before the import. Sending those cards to Saga later also needs a GitHub token with access to the Heimdall repo: the fine-grained token that replaces the revoked ones.

## Testing

- Store: add, list order, move between neighbours (fractional positions, plus renumbering when positions get too close), the edit/delete refusal once linked, validation errors, and paging cursors.
- Two-process safety: a test opens two `openDb` connections on one file and interleaves writes without `SQLITE_BUSY`.
- API: each route's success and error statuses, `Location` on 201, `POST /api/tasks {cardId}` linking and its 409 on reuse, and `/api/board` column mapping for every `TaskState`.
- CLI: run as a child process against a temp `HEIMDALL_HOME`. Covers add (with the server off), list, repo inference, an unconfigured repo, exit codes, and import parsing against a fixture of today's `docs/TODO.md`.
- UI (Testing Library): columns and Norn subtitles render, add/edit/delete, Send to Saga calls the API, keyboard reordering, Show more in Urd, and the "Needs you" flag.

## Left to the builder

CSS details within the existing Norse theme, exact empty-state copy, the renumbering threshold for fractional positions, and how the API's opaque cursor is encoded.
