// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { Conversation } from '../../web/src/components/Conversation.tsx';
import type { ConversationEntry, RefinedTask, SagaReply } from '../../src/tasks/types.ts';

const refinedTask: RefinedTask = { title: 'Add widget', goal: 'g', context: 'c', acceptanceCriteria: ['works'], outOfScope: [], notesForThor: '' };
const saga = (reply: SagaReply): ConversationEntry => ({ role: 'saga', ts: 't', reply });
const owner = (text: string): ConversationEntry => ({ role: 'owner', text, ts: 't' });

describe('Conversation', () => {
  afterEach(cleanup);

  it('renders owner messages and Mímir summary, questions and refined task', () => {
    const entries = [owner('add a widget'), saga({ findings: 'The repo has no widget module', questions: ['Which framework?', 'Need tests?'], refinedTask })];
    render(<Conversation entries={entries} awaitingOwner={false} />);
    expect(screen.getByTestId('owner-msg').textContent).toBe('add a widget');
    expect(screen.getByText('The repo has no widget module')).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(expect.arrayContaining(['Which framework?', 'Need tests?']));
    expect(screen.getByText(/Refined task: Add widget/)).toBeTruthy();
  });

  it('renders the newest message first', () => {
    const entries = [owner('A'), saga({ findings: 'B', questions: [] }), owner('C'), saga({ findings: 'D', questions: [] })];
    render(<Conversation entries={entries} awaitingOwner={false} />);
    const bubbles = document.querySelectorAll('[data-testid="saga-msg"], [data-testid="owner-msg"]');
    expect([...bubbles].map((b) => b.querySelector('.saga-summary, pre')!.textContent)).toEqual(['D', 'C', 'B', 'A']);
  });

  it('puts a "You · time" and "Mímir · time" meta line outside the message elements', () => {
    const ts = new Date(Date.now() - 5 * 60_000).toISOString();
    render(<Conversation entries={[{ role: 'owner', text: 'hi', ts }, { role: 'saga', ts, reply: { findings: 'f', questions: [] } }]} awaitingOwner={false} />);
    const owner = screen.getByTestId('owner-msg');
    expect(owner.textContent).toBe('hi');
    expect(owner.parentElement!.textContent).toContain('You · 5 min ago');
    const saga = screen.getByTestId('saga-msg');
    expect(saga.textContent).not.toContain('Mímir · ');
    expect(saga.parentElement!.textContent).toContain('Mímir · 5 min ago');
  });

  it('a Mímir reply without a refined task says so instead of showing a draft (F2/F6)', () => {
    render(<Conversation entries={[saga({ findings: 'This duplicates #3.', questions: [] })]} awaitingOwner />);
    expect(screen.getByText('This duplicates #3.')).toBeTruthy();
    expect(screen.queryByText(/Refined task:/)).toBeNull();
    expect(screen.getByText('No refined task in this reply.')).toBeTruthy();
    expect(screen.queryByTestId('saga-ready')).toBeNull();
    expect(screen.queryByTestId('saga-questions')).toBeNull();
  });

  it('shows the explicit summary first and the full findings in a closed details', () => {
    const findings = 'Detailed findings paragraph one.\n\nDetailed paragraph two.';
    render(<Conversation entries={[saga({ findings, summary: 'The short version.', questions: [] })]} awaitingOwner={false} />);
    const msg = screen.getByTestId('saga-msg');
    const summary = within(msg).getByText('The short version.');
    const details = msg.querySelector('details.saga-findings') as HTMLDetailsElement;
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')!.textContent).toBe('Full findings');
    expect(details.textContent).toContain('Detailed findings paragraph one.');
    expect(details.textContent).toContain('Detailed paragraph two.');
    expect(details.contains(summary)).toBe(false);
    // The summary comes before the details in document order.
    expect(summary.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('falls back to the first paragraph of the findings when there is no summary', () => {
    render(<Conversation entries={[saga({ findings: 'First paragraph.\n\nSecond paragraph.', questions: [] })]} awaitingOwner={false} />);
    const msg = screen.getByTestId('saga-msg');
    expect(msg.querySelector('.saga-summary')!.textContent).toBe('First paragraph.');
    const details = msg.querySelector('details.saga-findings') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('Second paragraph.');
  });

  it('renders no Full findings details for single-paragraph findings', () => {
    render(<Conversation entries={[saga({ findings: 'Just one paragraph.', questions: [] })]} awaitingOwner={false} />);
    expect(screen.getByTestId('saga-msg').querySelector('details.saga-findings')).toBeNull();
    expect(screen.queryByText('Full findings')).toBeNull();
  });

  it('highlights open questions in a "Needs your answer" callout with a numbered list', () => {
    render(<Conversation entries={[owner('hi'), saga({ findings: 'f', questions: ['Which framework?', 'Need tests?'] })]} awaitingOwner />);
    const callout = screen.getByTestId('saga-questions');
    expect(within(callout).getByText('Needs your answer')).toBeTruthy();
    const list = callout.querySelector('ol')!;
    expect(Array.from(list.querySelectorAll('li')).map((li) => li.textContent)).toEqual(['Which framework?', 'Need tests?']);
    expect(screen.queryByTestId('saga-ready')).toBeNull();
    // The callout sits above the summary.
    const summary = screen.getByTestId('saga-msg').querySelector('.saga-summary')!;
    expect(callout.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("titles open questions with a draft as optional: Hand to Eitri accepts Mímir's defaults", () => {
    render(<Conversation entries={[saga({ findings: 'f', questions: ['Which db?'], refinedTask })]} awaitingOwner />);
    const callout = screen.getByTestId('saga-questions');
    expect(within(callout).getByText("Open questions: answer them, or Hand to Eitri to accept Mímir's defaults")).toBeTruthy();
    expect(screen.queryByText('Needs your answer')).toBeNull();
  });

  it('keeps "Needs your answer" when Mímir has questions but no draft', () => {
    render(<Conversation entries={[saga({ findings: 'f', questions: ['Which db?'] })]} awaitingOwner />);
    expect(within(screen.getByTestId('saga-questions')).getByText('Needs your answer')).toBeTruthy();
  });

  it('shows the "Ready to hand to Eitri" banner when nothing is left to answer', () => {
    render(<Conversation entries={[owner('hi'), saga({ findings: 'All settled.', questions: [], refinedTask })]} awaitingOwner />);
    expect(within(screen.getByTestId('saga-ready')).getByText('Ready to hand to Eitri')).toBeTruthy();
    expect(screen.queryByTestId('saga-questions')).toBeNull();
    expect(screen.queryByText('Needs your answer')).toBeNull();
  });

  it('labels the questions of an earlier, answered reply as answered', () => {
    const entries = [
      owner('hi'),
      saga({ findings: 'Earlier.', questions: ['Old question?'] }),
      owner('the answer'),
      saga({ findings: 'Later.', questions: ['New question?'] }),
    ];
    render(<Conversation entries={entries} awaitingOwner />);
    const [later, earlier] = screen.getAllByTestId('saga-msg');
    expect(within(earlier!).getByText(/answered/i)).toBeTruthy();
    expect(earlier!.querySelector('ol')!.textContent).toBe('Old question?');
    expect(within(earlier!).queryByText('Needs your answer')).toBeNull();
    expect(within(later!).getByText('Needs your answer')).toBeTruthy();
    expect(screen.getAllByText('Needs your answer')).toHaveLength(1);
  });

  it('shows no callout or banner when the task is not awaiting the owner', () => {
    const { unmount } = render(<Conversation entries={[saga({ findings: 'f', questions: ['Q?'], refinedTask })]} awaitingOwner={false} />);
    expect(screen.queryByTestId('saga-questions')).toBeNull();
    expect(screen.queryByText('Needs your answer')).toBeNull();
    const msg = screen.getByTestId('saga-msg');
    expect(within(msg).getByText('Questions')).toBeTruthy();
    expect(msg.querySelector('ol')!.textContent).toBe('Q?');
    unmount();
    render(<Conversation entries={[saga({ findings: 'f', questions: [], refinedTask })]} awaitingOwner={false} />);
    expect(screen.queryByTestId('saga-ready')).toBeNull();
    expect(screen.queryByText('Ready to hand to Eitri')).toBeNull();
  });

  it('renders no questions heading or list when a reply has none', () => {
    render(<Conversation entries={[saga({ findings: 'f', questions: [] })]} awaitingOwner />);
    const msg = screen.getByTestId('saga-msg');
    expect(msg.querySelector('ol')).toBeNull();
    expect(within(msg).queryByText(/Questions/)).toBeNull();
  });
});
