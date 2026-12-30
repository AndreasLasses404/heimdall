// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { Conversation } from '../../web/src/components/Conversation.tsx';
import type { AgentReport, ConversationEntry, RefinedTask, MimirReply } from '../../src/tasks/types.ts';

const refinedTask: RefinedTask = { title: 'Add widget', goal: 'g', context: 'c', acceptanceCriteria: ['works'], outOfScope: [], notesForEitri: '' };
const mimir = (reply: MimirReply): ConversationEntry => ({ role: 'mimir', ts: 't', reply });
const owner = (text: string): ConversationEntry => ({ role: 'owner', text, ts: 't' });

describe('Conversation', () => {
  afterEach(cleanup);

  it('renders owner messages and Mímir summary, questions and refined task', () => {
    const entries = [owner('add a widget'), mimir({ findings: 'The repo has no widget module', questions: ['Which framework?', 'Need tests?'], refinedTask })];
    render(<Conversation entries={entries} awaitingOwner={false} />);
    expect(screen.getByTestId('owner-msg').textContent).toBe('add a widget');
    expect(screen.getByText('The repo has no widget module')).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(expect.arrayContaining(['Which framework?', 'Need tests?']));
    expect(screen.getByText(/Refined task: Add widget/)).toBeTruthy();
  });

  it('renders the newest message first', () => {
    const entries = [owner('A'), mimir({ findings: 'B', questions: [] }), owner('C'), mimir({ findings: 'D', questions: [] })];
    render(<Conversation entries={entries} awaitingOwner={false} />);
    const bubbles = document.querySelectorAll('[data-testid="mimir-msg"], [data-testid="owner-msg"]');
    expect([...bubbles].map((b) => b.querySelector('.mimir-summary, pre')!.textContent)).toEqual(['D', 'C', 'B', 'A']);
  });

  it('puts a "You · time" and "Mímir · time" meta line outside the message elements', () => {
    const ts = new Date(Date.now() - 5 * 60_000).toISOString();
    render(<Conversation entries={[{ role: 'owner', text: 'hi', ts }, { role: 'mimir', ts, reply: { findings: 'f', questions: [] } }]} awaitingOwner={false} />);
    const owner = screen.getByTestId('owner-msg');
    expect(owner.textContent).toBe('hi');
    expect(owner.parentElement!.textContent).toContain('You · 5 min ago');
    const mimir = screen.getByTestId('mimir-msg');
    expect(mimir.textContent).not.toContain('Mímir · ');
    expect(mimir.parentElement!.textContent).toContain('Mímir · 5 min ago');
  });

  it('a Mímir reply without a refined task says so instead of showing a draft (F2/F6)', () => {
    render(<Conversation entries={[mimir({ findings: 'This duplicates #3.', questions: [] })]} awaitingOwner />);
    expect(screen.getByText('This duplicates #3.')).toBeTruthy();
    expect(screen.queryByText(/Refined task:/)).toBeNull();
    expect(screen.getByText('No refined task in this reply.')).toBeTruthy();
    expect(screen.queryByTestId('mimir-ready')).toBeNull();
    expect(screen.queryByTestId('mimir-questions')).toBeNull();
  });

  it('shows the explicit summary first and the full findings in a closed details', () => {
    const findings = 'Detailed findings paragraph one.\n\nDetailed paragraph two.';
    render(<Conversation entries={[mimir({ findings, summary: 'The short version.', questions: [] })]} awaitingOwner={false} />);
    const msg = screen.getByTestId('mimir-msg');
    const summary = within(msg).getByText('The short version.');
    const details = msg.querySelector('details.mimir-findings') as HTMLDetailsElement;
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
    render(<Conversation entries={[mimir({ findings: 'First paragraph.\n\nSecond paragraph.', questions: [] })]} awaitingOwner={false} />);
    const msg = screen.getByTestId('mimir-msg');
    expect(msg.querySelector('.mimir-summary')!.textContent).toBe('First paragraph.');
    const details = msg.querySelector('details.mimir-findings') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('Second paragraph.');
  });

  it('renders no Full findings details for single-paragraph findings', () => {
    render(<Conversation entries={[mimir({ findings: 'Just one paragraph.', questions: [] })]} awaitingOwner={false} />);
    expect(screen.getByTestId('mimir-msg').querySelector('details.mimir-findings')).toBeNull();
    expect(screen.queryByText('Full findings')).toBeNull();
  });

  it('highlights open questions in a "Needs your answer" callout with a numbered list', () => {
    render(<Conversation entries={[owner('hi'), mimir({ findings: 'f', questions: ['Which framework?', 'Need tests?'] })]} awaitingOwner />);
    const callout = screen.getByTestId('mimir-questions');
    expect(within(callout).getByText('Needs your answer')).toBeTruthy();
    const list = callout.querySelector('ol')!;
    expect(Array.from(list.querySelectorAll('li')).map((li) => li.textContent)).toEqual(['Which framework?', 'Need tests?']);
    expect(screen.queryByTestId('mimir-ready')).toBeNull();
    // The callout sits above the summary.
    const summary = screen.getByTestId('mimir-msg').querySelector('.mimir-summary')!;
    expect(callout.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("titles open questions with a draft as optional: Hand to Eitri accepts Mímir's defaults", () => {
    render(<Conversation entries={[mimir({ findings: 'f', questions: ['Which db?'], refinedTask })]} awaitingOwner />);
    const callout = screen.getByTestId('mimir-questions');
    expect(within(callout).getByText("Open questions: answer them, or Hand to Eitri to accept Mímir's defaults")).toBeTruthy();
    expect(screen.queryByText('Needs your answer')).toBeNull();
  });

  it('keeps "Needs your answer" when Mímir has questions but no draft', () => {
    render(<Conversation entries={[mimir({ findings: 'f', questions: ['Which db?'] })]} awaitingOwner />);
    expect(within(screen.getByTestId('mimir-questions')).getByText('Needs your answer')).toBeTruthy();
  });

  it('shows the "Ready to hand to Eitri" banner when nothing is left to answer', () => {
    render(<Conversation entries={[owner('hi'), mimir({ findings: 'All settled.', questions: [], refinedTask })]} awaitingOwner />);
    expect(within(screen.getByTestId('mimir-ready')).getByText('Ready to hand to Eitri')).toBeTruthy();
    expect(screen.queryByTestId('mimir-questions')).toBeNull();
    expect(screen.queryByText('Needs your answer')).toBeNull();
  });

  it('labels the questions of an earlier, answered reply as answered', () => {
    const entries = [
      owner('hi'),
      mimir({ findings: 'Earlier.', questions: ['Old question?'] }),
      owner('the answer'),
      mimir({ findings: 'Later.', questions: ['New question?'] }),
    ];
    render(<Conversation entries={entries} awaitingOwner />);
    const [later, earlier] = screen.getAllByTestId('mimir-msg');
    expect(within(earlier!).getByText(/answered/i)).toBeTruthy();
    expect(earlier!.querySelector('ol')!.textContent).toBe('Old question?');
    expect(within(earlier!).queryByText('Needs your answer')).toBeNull();
    expect(within(later!).getByText('Needs your answer')).toBeTruthy();
    expect(screen.getAllByText('Needs your answer')).toHaveLength(1);
  });

  it('shows no callout or banner when the task is not awaiting the owner', () => {
    const { unmount } = render(<Conversation entries={[mimir({ findings: 'f', questions: ['Q?'], refinedTask })]} awaitingOwner={false} />);
    expect(screen.queryByTestId('mimir-questions')).toBeNull();
    expect(screen.queryByText('Needs your answer')).toBeNull();
    const msg = screen.getByTestId('mimir-msg');
    expect(within(msg).getByText('Questions')).toBeTruthy();
    expect(msg.querySelector('ol')!.textContent).toBe('Q?');
    unmount();
    render(<Conversation entries={[mimir({ findings: 'f', questions: [], refinedTask })]} awaitingOwner={false} />);
    expect(screen.queryByTestId('mimir-ready')).toBeNull();
    expect(screen.queryByText('Ready to hand to Eitri')).toBeNull();
  });

  it('renders no questions heading or list when a reply has none', () => {
    render(<Conversation entries={[mimir({ findings: 'f', questions: [] })]} awaitingOwner />);
    const msg = screen.getByTestId('mimir-msg');
    expect(msg.querySelector('ol')).toBeNull();
    expect(within(msg).queryByText(/Questions/)).toBeNull();
  });

  describe('agent reports', () => {
    const report = (over: Partial<AgentReport> = {}): AgentReport => ({
      from: 'forseti', reason: 'fix_cap_reached', happened: 'Forseti still finds problems after the fixes.',
      tried: ['Eitri made 2 fix rounds on the findings'], blocking: '2 findings remain open.',
      recommendation: 'mimir', recommendationReason: 'The task itself looks too big',
      openFindings: [
        { severity: 'blocker', file: 'src/a.ts', line: 12, explanation: 'null is not handled' },
        { severity: 'minor', explanation: 'naming is off' },
      ],
      ...over,
    });
    const entry = (r: AgentReport, ts = 't'): ConversationEntry => ({ role: 'report', report: r, ts });

    it('renders a bubble like Mímir\'s: agent and time in the meta line, a summary, closed details', () => {
      const ts = new Date(Date.now() - 5 * 60_000).toISOString();
      render(<Conversation entries={[entry(report(), ts)]} awaitingOwner={false} />);
      const msg = screen.getByTestId('report-msg');
      expect(msg.parentElement!.textContent).toContain('Forseti · 5 min ago');
      expect(msg.textContent).not.toContain('Forseti · ');
      expect(msg.querySelector('.mimir-summary')!.textContent).toBe('Forseti still finds problems after the fixes.');
      const details = msg.querySelector('details') as HTMLDetailsElement;
      expect(details.open).toBe(false);
      expect(details.contains(msg.querySelector('.mimir-summary'))).toBe(false);
    });

    it('shows what was tried, what blocks it, the open findings and the recommendation', () => {
      render(<Conversation entries={[entry(report())]} awaitingOwner={false} />);
      const msg = screen.getByTestId('report-msg');
      expect(within(msg).getByText('Eitri made 2 fix rounds on the findings')).toBeTruthy();
      expect(within(msg).getByText('2 findings remain open.')).toBeTruthy();
      expect(within(msg).getByText('blocker')).toBeTruthy();
      expect(within(msg).getByText('src/a.ts:12')).toBeTruthy();
      expect(within(msg).getByText('null is not handled')).toBeTruthy();
      expect(within(msg).getByText('minor')).toBeTruthy();
      expect(within(msg).getByText('naming is off')).toBeTruthy();
      expect(within(msg).getByTestId('report-recommendation').textContent).toBe('Recommends: Back to Mímir - The task itself looks too big');
      expect(within(msg).queryByText('Fixable')).toBeNull();
    });

    it('shows fixability only when Forseti judged it', () => {
      const { unmount } = render(<Conversation entries={[entry(report({ fixable: true }))]} awaitingOwner={false} />);
      expect(screen.getByText('Fixable')).toBeTruthy();
      expect(screen.getByText(/Eitri can still fix these findings/)).toBeTruthy();
      unmount();
      render(<Conversation entries={[entry(report({ fixable: false }))]} awaitingOwner={false} />);
      expect(screen.getByText(/another fix round is unlikely to succeed/)).toBeTruthy();
    });

    it.each([['eitri', 'Send to Eitri'], ['mimir', 'Back to Mímir'], ['discard', 'Discard']] as const)('labels a %s recommendation "%s"', (recommendation, label) => {
      render(<Conversation entries={[entry(report({ recommendation }))]} awaitingOwner={false} />);
      expect(screen.getByTestId('report-recommendation').textContent).toContain(`Recommends: ${label}`);
    });

    it.each([['mimir', 'Mímir'], ['eitri', 'Eitri'], ['forseti', 'Forseti'], ['heimdall', 'Heimdall']] as const)('names %s as %s', (from, name) => {
      const ts = new Date(Date.now() - 5 * 60_000).toISOString();
      render(<Conversation entries={[entry(report({ from, openFindings: undefined, tried: [] }), ts)]} awaitingOwner={false} />);
      expect(screen.getByTestId('report-msg').parentElement!.textContent).toContain(`${name} · `);
    });

    it('a report after Mímir\'s reply does not close its open questions or hide its banner', () => {
      const entries = [owner('hi'), mimir({ findings: 'f', questions: ['Which db?'] }), entry(report())];
      render(<Conversation entries={entries} awaitingOwner />);
      expect(within(screen.getByTestId('mimir-questions')).getByText('Needs your answer')).toBeTruthy();
      expect(screen.getAllByTestId('report-msg')).toHaveLength(1);
    });

    it('lists the report in time order with the newest first, and leaves old conversations unchanged', () => {
      render(<Conversation entries={[owner('A'), mimir({ findings: 'B', questions: [] }), entry(report({ happened: 'C' }))]} awaitingOwner={false} />);
      const bubbles = document.querySelectorAll('[data-testid="mimir-msg"], [data-testid="owner-msg"], [data-testid="report-msg"]');
      expect([...bubbles].map((b) => b.getAttribute('data-testid'))).toEqual(['report-msg', 'mimir-msg', 'owner-msg']);
    });
  });
});
