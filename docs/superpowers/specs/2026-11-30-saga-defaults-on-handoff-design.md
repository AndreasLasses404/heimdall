# Hand to Thor accepts Saga's proposed defaults

## Intent
When Saga's reply has a refined task **and** open questions, and the owner agrees with her proposals, the owner should be able to click Hand to Thor directly. There should be no extra Saga round just to say "yes, go with your defaults". Thor builds with her proposals as the chosen answers.

## Why a prompt change and not a code change
Only the refined task carries forward. It is Thor's prompt (`eitri_dispatched` in `src/tasks/stateMachine.ts`), the criteria Forseti reviews against, and the body of the issue and the PR. Saga's `questions` stay in the conversation. So a choice only counts if it is written into the draft.

## Approaches
- **Saga writes her defaults into the draft (chosen).** The draft becomes the single contract, Forseti checks the defaults through the acceptance criteria, and the issue and PR show them. No schema or state machine changes.
- **Append the open questions to Thor's prompt in code.** Rejected: Forseti, the issue and the PR would never see the choices.
- **A structured `{question, proposedDefault}` schema.** Rejected for now (YAGNI). It changes the schema, the UI and the tests, and gains nothing over the prompt rule.

## Design
1. `src/agents/prompts/saga.md`: when a reply includes a refined task and open questions:
   - every question carries a proposed default;
   - the draft is written as if each default were accepted, with the acceptance criteria reflecting them where they matter;
   - notesForThor lists each one as `Assumed (Qn): <default>`.

   Clicking Hand to Thor means the owner accepts those defaults. Replying to Saga still overrides them.
2. `web/src/views/TaskView.tsx`: while the latest Saga reply has open questions and a refined task, the button reads **Hand to Thor (accept Saga's defaults)**, with a tooltip explaining what that means. Otherwise it reads "Hand to Thor" as before.

## Non-goals
- No changes to the schema, the state machine or the orchestrator.
- Questions are not forwarded to Thor separately.

## Tests
- A web test: the label changes when the latest Saga reply has questions, and stays plain when it has none.
- A test that `saga.md` contains the defaults rule (in the same style as the existing prompt or definitions tests).
