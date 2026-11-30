# Hand to Thor Accepts Saga's Defaults: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Handing to Thor while Saga has open questions means accepting her proposed defaults. Saga writes those defaults into the refined task, and the button says so.

**Architecture:** This is a prompt rule in `saga.md` plus a label change in `TaskView`. No changes to the schema, the state machine or the orchestrator.

**Tech Stack:** TypeScript, React, Vitest with Testing Library.

**Spec:** `docs/superpowers/specs/2026-11-30-saga-defaults-on-handoff-design.md`

## Global Constraints
- The button label must be exactly `Hand to Thor (accept Saga's defaults)` when the button is in that mode. Otherwise it stays `Hand to Thor`.
- Each default in notesForThor uses the format `Assumed (Qn): <default>`.

## Review Focus
- An earlier Saga reply has questions, but the latest one has none: show the plain label. Only the **latest** Saga entry counts.
- The latest reply has questions but no refined task: show the plain label, keep the button disabled, and keep the existing "no refined task" tooltip.
- After the owner's latest message (Saga is revising), the state isn't `refinement_review`, so the button isn't shown at all. No test needed.

---

### Task 1: Saga writes her proposed defaults into the draft

**Files:**
- Modify: `src/agents/prompts/saga.md`. Add to "How to work each round" step 4, and to the ownership paragraph that starts "The owner reads your reply".
- Test: `tests/agents/definitions.test.ts`, next to the existing `buildSagaRun` tests.

- [ ] **Step 1: Write the failing test** `it('saga prompt makes Hand to Thor accept her proposed defaults')`:
  ```ts
  const sys = buildSagaRun({ ...ctx, issueContext: 'Issue #7', openIssueTitles: [] }).options.systemPrompt as string;
  expect(sys).toMatch(/Assumed \(Q\d*n?\)/);
  expect(sys).toMatch(/accepts? (your|the) proposed defaults/i);
  ```
- [ ] **Step 2:** Run `npx vitest run tests/agents/definitions.test.ts`. Expected: the new test FAILS.
- [ ] **Step 3: Edit `saga.md`.**
  - Every question must carry a proposed default.
  - When a reply includes both a refined task and open questions, write the draft as if every default were accepted, with the acceptance criteria reflecting them where they matter.
  - List each default in notesForThor as `Assumed (Qn): <default>`, where n is the question's number.
  - Handing to Thor without replying means the owner accepts the proposed defaults.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Commit:** `feat: Saga writes her proposed defaults into the refined task`.

### Task 2: The Hand to Thor label shows that it accepts Saga's defaults

**Files:**
- Modify: `web/src/views/TaskView.tsx` (the Hand to Thor button, about line 75)
- Test: `tests/web/taskView.test.tsx`, in the `refinement review (F6)` describe block

**Interfaces:** consumes `ConversationEntry` from `src/tasks/types.ts` through `task.conversation`.

- [ ] **Step 1: Write the failing tests.** Build the conversation as `{ role: 'saga', reply: { findings: 'f', questions, refinedTask: refined }, ts: 'now' }`.
  - `'Hand to Thor says it accepts Saga's defaults while her latest reply has questions'`: conversation = [saga reply with `['Which db?']`], with `refined`. Expect a button named `Hand to Thor (accept Saga's defaults)` that is enabled.
  - `'Hand to Thor keeps its plain label when only an earlier reply had questions'`: conversation = [saga with `['Q?']`, owner `'A'`, saga with `[]`], with `refined`. Expect a button named `Hand to Thor`.
  - `'questions without a refined task keep the plain, disabled button'`: conversation = [saga with `['Q?']` and no refinedTask], no `refined`. Expect `Hand to Thor` to be disabled.
- [ ] **Step 2:** Run `npx vitest run tests/web/taskView.test.tsx`. Expected: the first test FAILS.
- [ ] **Step 3: Implement.** In `TaskView`, derive `acceptsDefaults: boolean` as: `task.refined` is set, **and** the last `conversation` entry with `role === 'saga'` has `reply.questions.length > 0`.
  - When it's true, the label is `Hand to Thor (accept Saga's defaults)`, with the title `Saga's proposed answers to her open questions become the choices Thor builds with. Reply to Saga instead to change any of them.`
  - Keep the existing disabled title.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Verify everything.** Run `npx vitest run && npx tsc`. Expected: all tests pass and there are no type errors.
- [ ] **Step 6: Commit:** `feat: Hand to Thor says it accepts Saga's defaults while questions are open`. Include the spec and the plan in this commit.
