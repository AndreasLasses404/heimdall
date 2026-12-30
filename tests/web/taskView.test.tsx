// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import type { TaskDetail } from '../../web/src/api.ts';

const api = vi.hoisted(() => ({
  mergePreview: vi.fn(), merge: vi.fn(), task: vi.fn(), stream: vi.fn(), stop: vi.fn(), decide: vi.fn(), spend: vi.fn(), message: vi.fn(), handoff: vi.fn(),
}));
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', async (orig) => ({
  ...(await orig<typeof import('../../web/src/ws.ts')>()),
  useEventStream: () => {},
}));
const { TaskView } = await import('../../web/src/views/TaskView.tsx');

const detail = (extra: Partial<TaskDetail>): TaskDetail => ({
  id: 't1', repo: 'o/r', state: 'queued', source: { kind: 'prompt' }, fixRound: 0, sessions: {}, handoffCount: 1,
  conversation: [], createdAt: 'now', updatedAt: 'now', spend: 0, transitions: [], auth: 'apiKey', ...extra,
});

/** The state word in the header's badge, once the task has loaded. Scoped, so the Yggdrasil track's own state labels never collide with it. */
const headerBadgeWord = async (): Promise<HTMLElement> => {
  await screen.findByRole('heading', { level: 1 });
  return document.querySelector('.task-head .task-state-badge > span') as HTMLElement;
};

describe('TaskView', () => {
  beforeEach(() => {
    api.stream.mockResolvedValue([]);
    api.stop.mockResolvedValue({});
    api.decide.mockResolvedValue({});
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('shows Stop for a queued task and calls the stop API only after Confirm stop', async () => {
    api.task.mockResolvedValue(detail({ state: 'queued' }));
    render(<TaskView id="t1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(api.stop).not.toHaveBeenCalled();
    expect(screen.getByText('Stop this task?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm stop' }));
    await waitFor(() => expect(api.stop).toHaveBeenCalledWith('t1'));
  });

  it.each([['refining', "Stop Mímir's run?"], ['building', "Stop Eitri's run?"], ['reviewing', "Stop Forseti's run?"], ['queued', 'Stop this task?']] as const)(
    'Stop in %s asks "%s"', async (state, prompt) => {
      api.task.mockResolvedValue(detail({ state }));
      render(<TaskView id="t1" />);
      fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
      expect(screen.getByText(prompt)).toBeTruthy();
    });

  it('Cancel on the Stop confirm does not stop the task', async () => {
    api.task.mockResolvedValue(detail({ state: 'building' }));
    render(<TaskView id="t1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.stop).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm stop' })).toBeNull();
  });

  it('the usage-paused Stop has the same confirm step', async () => {
    api.task.mockResolvedValue(detail({ state: 'paused_budget', spend: 5 }));
    render(<TaskView id="t1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(api.stop).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm stop' }));
    await waitFor(() => expect(api.stop).toHaveBeenCalledWith('t1'));
  });

  describe('header', () => {
    it('shows the breadcrumb, the title and the links that exist', async () => {
      api.task.mockResolvedValue(detail({ state: 'building', issueNumber: 3, prNumber: 4, branch: 'heimdall/3-x', refined: { title: 'Add widget', goal: 'g', context: 'c', acceptanceCriteria: [], outOfScope: [], notesForEitri: '' } }));
      render(<TaskView id="t1" />);
      expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Add widget');
      expect(screen.getByRole('link', { name: "Urd's Well" }).getAttribute('href')).toBe('#/well');
      expect(screen.getByRole('link', { name: 'o/r' }).getAttribute('href')).toBe('https://github.com/o/r');
      expect(screen.getByRole('link', { name: 'issue #3' }).getAttribute('href')).toBe('https://github.com/o/r/issues/3');
      expect(screen.getByRole('link', { name: 'PR #4' }).getAttribute('href')).toBe('https://github.com/o/r/pull/4');
      const branch = screen.getByRole('link', { name: 'heimdall/3-x' });
      expect(branch.getAttribute('href')).toBe('https://github.com/o/r/tree/heimdall/3-x');
      expect(branch.className).toContain('mono');
    });

    it('falls back to the repo as the title and omits missing links', async () => {
      api.task.mockResolvedValue(detail({ state: 'queued' }));
      render(<TaskView id="t1" />);
      expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('o/r');
      expect(screen.queryByRole('link', { name: /issue #|PR #/ })).toBeNull();
    });

    it.each(['refinement_review', 'awaiting_decision'] as const)('%s gets the filled needs-you badge', async (state) => {
      api.task.mockResolvedValue(detail({ state }));
      render(<TaskView id="t1" />);
      const word = await headerBadgeWord();
      expect(word.textContent).toBe(state);
      expect(word.parentElement!.textContent).toBe(`${state} · needs you`);
      expect(word.parentElement!.className).toContain('needs-fill');
    });

    it('other states get an outlined badge with just the state', async () => {
      api.task.mockResolvedValue(detail({ state: 'building' }));
      render(<TaskView id="t1" />);
      const word = await headerBadgeWord();
      expect(word.textContent).toBe('building');
      expect(word.parentElement!.textContent).toBe('building');
      expect(word.parentElement!.className).not.toContain('needs-fill');
    });
  });

  describe('approved message', () => {
    it('appears for an approved task, with the PR number and no second Merge button', async () => {
      api.task.mockResolvedValue(detail({ state: 'approved', prNumber: 12 }));
      render(<TaskView id="t1" />);
      const note = await screen.findByLabelText('Forseti approves');
      expect(note.textContent).toContain('Forseti approves');
      expect(note.textContent).toContain('PR #12 is ready. Nothing is merged until you press Merge and confirm.');
      expect(note.querySelector('button')).toBeNull();
      expect(screen.getAllByRole('button', { name: 'Merge' })).toHaveLength(1);
    });

    it('says "The PR" without a PR number', async () => {
      api.task.mockResolvedValue(detail({ state: 'approved' }));
      render(<TaskView id="t1" />);
      expect((await screen.findByLabelText('Forseti approves')).textContent).toContain('The PR is ready. Nothing is merged until you press Merge and confirm.');
    });

    it.each(['queued', 'building', 'reviewing', 'awaiting_decision', 'merged'] as const)('is absent in %s', async (state) => {
      api.task.mockResolvedValue(detail({ state, prNumber: 4 }));
      render(<TaskView id="t1" />);
      await headerBadgeWord();
      expect(screen.queryByText('Forseti approves')).toBeNull();
    });
  });

  describe('layout', () => {
    it('has a Timeline aside and a Live stream section, and the verdict only when there is one', async () => {
      api.task.mockResolvedValue(detail({
        state: 'building', fixRound: 1, prNumber: 7,
        transitions: [{ ts: '2026-01-01T10:00:00Z', event: 'mimir_done', fromState: 'refining', toState: 'refinement_review' }, { ts: '2026-01-01T11:00:00Z', event: 'handoff', fromState: 'refinement_review', toState: 'building' }],
        lastVerdict: { verdict: 'fix', summary: 'Needs work', findings: [{ severity: 'major', file: 'a.ts', line: 3, explanation: 'Bad key', suggestion: 'Use the header' }] },
      }));
      render(<TaskView id="t1" />);
      const aside = await screen.findByRole('complementary', { name: 'Timeline' });
      expect(within(aside).getByRole('heading', { name: 'Timeline' })).toBeTruthy();
      expect(within(aside).getByRole('heading', { name: 'Latest verdict' })).toBeTruthy();
      expect(within(aside).getByText('fix round 1/2', { exact: false })).toBeTruthy();
      expect(within(aside).getByText('Suggestion: Use the header')).toBeTruthy();
      expect(within(aside).getByText('a.ts:3')).toBeTruthy();
      // newest first
      const states = Array.from(aside.querySelectorAll('.timeline-state')).map((e) => e.textContent);
      expect(states).toEqual(['building', 'refinement_review']);
      const live = screen.getByRole('region', { name: 'Live stream' });
      expect(within(live).getByRole('heading', { name: 'Live stream' })).toBeTruthy();
    });

    it('shows no Latest verdict panel without a verdict', async () => {
      api.task.mockResolvedValue(detail({ state: 'building' }));
      render(<TaskView id="t1" />);
      const aside = await screen.findByRole('complementary', { name: 'Timeline' });
      expect(within(aside).queryByRole('heading', { name: 'Latest verdict' })).toBeNull();
    });

    it('labels the reply box and shows the Yggdrasil lifecycle panel', async () => {
      api.task.mockResolvedValue(detail({ state: 'refinement_review' }));
      render(<TaskView id="t1" />);
      expect(await screen.findByLabelText('Your reply to Mímir')).toBeTruthy();
      const panel = screen.getByRole('region', { name: 'Task lifecycle' });
      expect(within(panel).getByRole('heading', { name: 'Yggdrasil' })).toBeTruthy();
    });
  });

  describe('Yggdrasil panel', () => {
    const panel = async () => within(await screen.findByRole('region', { name: 'Task lifecycle' }));

    it('has a native toggle that starts folded, can be focused, and switches between the track and the whole tree', async () => {
      api.task.mockResolvedValue(detail({ state: 'building' }));
      render(<TaskView id="t1" />);
      const p = await panel();
      const toggle = p.getByRole('button', { name: 'Show the whole tree' });
      expect(toggle.tagName).toBe('BUTTON');
      expect(toggle.getAttribute('type')).toBe('button');
      toggle.focus();
      expect(document.activeElement).toBe(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toBeTruthy();
      // folded: the track's labels, no side node, no tree
      expect(p.getByText('building')).toBeTruthy();
      expect(p.queryByText('paused_budget')).toBeNull();
      expect(p.queryByText('TERMINAL')).toBeNull();

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(toggle.textContent).toContain('Fold the tree');
      expect(p.getByText('paused_budget')).toBeTruthy();
      expect(p.getByText('until reset')).toBeTruthy();
      expect(p.getByText('TERMINAL')).toBeTruthy();
      expect(p.getByText('◆ this task is here')).toBeTruthy();
      expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toBeTruthy();

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.textContent).toContain('Show the whole tree');
      expect(p.queryByText('paused_budget')).toBeNull();
    });

    it.each([['building', 'folded'], ['building', 'tree']] as const)('marks exactly one node as the current step in the %2$s view', async (state, view) => {
      api.task.mockResolvedValue(detail({ state }));
      render(<TaskView id="t1" />);
      const region = await screen.findByRole('region', { name: 'Task lifecycle' });
      if (view === 'tree') fireEvent.click(within(region).getByRole('button', { name: 'Show the whole tree' }));
      const current = region.querySelectorAll('[aria-current="step"]');
      expect(current).toHaveLength(1);
      expect(current[0]!.textContent).toContain('building');
    });

    it('draws the track for a paused task, naming the paused node and marking it as the step', async () => {
      api.task.mockResolvedValue(detail({ state: 'paused_budget', pausedFrom: 'building', fixRound: 1 }));
      render(<TaskView id="t1" />);
      const region = await screen.findByRole('region', { name: 'Task lifecycle' });
      const current = region.querySelectorAll('[aria-current="step"]');
      expect(current).toHaveLength(1);
      expect(current[0]!.textContent).toContain('building · paused');
      expect(within(region).getByText('fix loop · round 1 of 2').closest('.ygg-fix')!.className).toContain('ygg-fix-active');
    });

    it('marks the awaiting_decision chip as the step, gold, with the origin node halted', async () => {
      api.task.mockResolvedValue(detail({
        state: 'awaiting_decision', decisionReason: 'fix_cap_reached', fixRound: 2,
        transitions: [{ ts: 't', event: 'fix_cap_reached', fromState: 'reviewing', toState: 'awaiting_decision' }],
      }));
      render(<TaskView id="t1" />);
      const region = await screen.findByRole('region', { name: 'Task lifecycle' });
      const current = region.querySelectorAll('[aria-current="step"]');
      expect(current).toHaveLength(1);
      expect(current[0]!.className).toContain('ygg-chip-gold');
      expect(region.querySelector('.ygg-status-halted')!.textContent).toContain('reviewing');
      fireEvent.click(within(region).getByRole('button', { name: 'Show the whole tree' }));
      expect(region.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
      expect(region.querySelector('[aria-current="step"]')!.textContent).toContain('this task is here');
    });

    it('shows a muted chip for closed and discarded tasks', async () => {
      api.task.mockResolvedValue(detail({ state: 'closed', transitions: [{ ts: 't', event: 'pr_closed', fromState: 'reviewing', toState: 'closed' }] }));
      render(<TaskView id="t1" />);
      const p = await panel();
      expect(p.getByText('closed · PR closed on GitHub')).toBeTruthy();
    });

    it('sits before the decision panel in document order for an awaiting_decision task', async () => {
      api.task.mockResolvedValue(detail({ state: 'awaiting_decision', decisionReason: 'error', decisionDetail: 'boom' }));
      render(<TaskView id="t1" />);
      const region = await screen.findByRole('region', { name: 'Task lifecycle' });
      const decision = (await screen.findByRole('button', { name: 'Send to Eitri' })).closest('section')!;
      expect(decision).not.toBe(region);
      expect(region.compareDocumentPosition(decision) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(document.querySelector('.task-head')!.nextElementSibling).toBe(region);
    });

    it.each(['refining', 'merged', 'closed', 'discarded'] as const)('renders for a %s task', async (state) => {
      api.task.mockResolvedValue(detail({ state }));
      render(<TaskView id="t1" />);
      expect(await screen.findByRole('region', { name: 'Task lifecycle' })).toBeTruthy();
    });
  });

  describe('refinement review (F6)', () => {
    const refined = { title: 'Add widget', goal: 'g', context: 'c', acceptanceCriteria: ['works'], outOfScope: [], notesForEitri: '' };

    it('Ask Mímir to revise sends the feedback to Mímir', async () => {
      api.message.mockResolvedValue({});
      api.task.mockResolvedValue(detail({ state: 'refinement_review', refined }));
      render(<TaskView id="t1" />);
      fireEvent.change(await screen.findByPlaceholderText(/What should Mímir change/), { target: { value: 'narrow it' } });
      fireEvent.click(screen.getByRole('button', { name: 'Ask Mímir to revise' }));
      await waitFor(() => expect(api.message).toHaveBeenCalledWith('t1', 'narrow it'));
    });

    it('Hand to Eitri is disabled while Mímir has proposed no refined task', async () => {
      api.task.mockResolvedValue(detail({ state: 'refinement_review' }));
      render(<TaskView id="t1" />);
      expect((await screen.findByRole('button', { name: 'Hand to Eitri' }) as HTMLButtonElement).disabled).toBe(true);
    });

    const mimirSaid = (questions: string[], refinedTask?: typeof refined) =>
      ({ role: 'mimir' as const, reply: { findings: 'f', questions, refinedTask }, ts: 'now' });

    it("Hand to Eitri says it accepts Mímir's defaults while his latest reply has questions", async () => {
      api.task.mockResolvedValue(detail({ state: 'refinement_review', refined, conversation: [mimirSaid(['Which db?'], refined)] }));
      render(<TaskView id="t1" />);
      const btn = await screen.findByRole('button', { name: "Hand to Eitri (accept Mímir's defaults)" }) as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });

    it('Hand to Eitri keeps its plain label when only an earlier reply had questions', async () => {
      const conversation = [mimirSaid(['Q?'], refined), { role: 'owner' as const, text: 'A', ts: 'now' }, mimirSaid([], refined)];
      api.task.mockResolvedValue(detail({ state: 'refinement_review', refined, conversation }));
      render(<TaskView id="t1" />);
      expect(await screen.findByRole('button', { name: 'Hand to Eitri' })).toBeTruthy();
    });

    it('questions without a refined task keep the plain, disabled button', async () => {
      api.task.mockResolvedValue(detail({ state: 'refinement_review', conversation: [mimirSaid(['Q?'])] }));
      render(<TaskView id="t1" />);
      expect((await screen.findByRole('button', { name: 'Hand to Eitri' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('Hand to Eitri is enabled with a refined task', async () => {
      api.task.mockResolvedValue(detail({ state: 'refinement_review', refined }));
      render(<TaskView id="t1" />);
      expect((await screen.findByRole('button', { name: 'Hand to Eitri' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it('puts the reply box in the Mímir panel above the conversation, newest message first', async () => {
      const conversation = [
        { role: 'owner' as const, text: 'first ask', ts: 'now' }, mimirSaid(['Q?'], refined),
        { role: 'owner' as const, text: 'my answer', ts: 'now' }, mimirSaid([], refined),
      ];
      api.task.mockResolvedValue(detail({ state: 'refinement_review', refined, conversation }));
      render(<TaskView id="t1" />);
      const label = await screen.findByText('Your reply to Mímir');
      const heading = screen.getByText('Conversation');
      const panel = heading.closest('.mimir-panel')!;
      const box = label.closest('.reply-box')!;
      expect(panel.contains(box)).toBe(true);
      const msgs = panel.querySelectorAll('[data-testid="mimir-msg"], [data-testid="owner-msg"]');
      expect(msgs).toHaveLength(4);
      expect(heading.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(box.compareDocumentPosition(msgs[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(msgs[0]!.getAttribute('data-testid')).toBe('mimir-msg');
      expect(msgs[1]!.textContent).toBe('my answer');
    });

    it('renders no reply box outside refinement_review', async () => {
      api.task.mockResolvedValue(detail({ state: 'building', refined }));
      render(<TaskView id="t1" />);
      await headerBadgeWord();
      expect(screen.queryByText('Your reply to Mímir')).toBeNull();
    });

    it('Discard asks for confirmation, then discards the task', async () => {
      api.task.mockResolvedValue(detail({ state: 'refinement_review', refined }));
      render(<TaskView id="t1" />);
      fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
      expect(api.decide).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Confirm discard' }));
      await waitFor(() => expect(api.decide).toHaveBeenCalledWith('t1', 'discard'));
    });
  });

  describe('Merge button', () => {
    it('shows only for an approved task, and a confirmed merge refreshes the task', async () => {
      api.task.mockResolvedValueOnce(detail({ state: 'approved', prNumber: 4 }));
      api.task.mockResolvedValue(detail({ state: 'merged', prNumber: 4 }));
      api.mergePreview.mockResolvedValue({ ok: true, prNumber: 4, url: 'u', title: 'T', base: 'main', method: 'merge', mergeableState: 'clean' });
      api.merge.mockResolvedValue({});
      render(<TaskView id="t1" />);
      fireEvent.click(await screen.findByRole('button', { name: 'Merge' }));
      expect(api.merge).not.toHaveBeenCalled();
      fireEvent.click(await screen.findByRole('button', { name: 'Confirm merge' }));
      await waitFor(() => expect(api.merge).toHaveBeenCalledWith('t1'));
      await waitFor(() => expect(document.querySelector('.task-head .task-state-badge')!.textContent).toBe('merged'));
      expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
    });

    it.each(['queued', 'building', 'reviewing', 'awaiting_decision', 'merged', 'closed'] as const)('is absent in %s', async (state) => {
      api.task.mockResolvedValue(detail({ state, prNumber: 4 }));
      render(<TaskView id="t1" />);
      await headerBadgeWord();
      expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
    });
  });

  describe('agent reports', () => {
    const refined = { title: 'Add widget', goal: 'g', context: 'c', acceptanceCriteria: ['works'], outOfScope: [], notesForEitri: '' };
    const report = {
      from: 'forseti' as const, reason: 'fix_cap_reached' as const, happened: 'Findings remain after the fixes.', tried: ['2 fix rounds'],
      blocking: 'One blocker is open.', recommendation: 'mimir' as const, recommendationReason: 'The task needs a rethink',
    };

    it('shows the latest report in the decision panel and in the conversation, with the recommended button marked', async () => {
      api.task.mockResolvedValue(detail({
        state: 'awaiting_decision', decisionReason: 'fix_cap_reached', refined,
        conversation: [{ role: 'owner', text: 'first ask', ts: 'now' }, { role: 'report', report, ts: 'now' }],
      }));
      render(<TaskView id="t1" />);
      const box = await screen.findByTestId('decision-report');
      expect(box.textContent).toContain('Forseti reports:');
      expect(box.textContent).toContain('Findings remain after the fixes.');
      expect(screen.getByRole('button', { name: 'Back to Mímir' }).textContent).toContain('Recommended');
      expect(screen.getByRole('button', { name: 'Send to Eitri' }).textContent).not.toContain('Recommended');
      expect(screen.getByTestId('report-msg')).toBeTruthy();
      expect(screen.getByText('Conversation')).toBeTruthy();
    });

    it('a task that waited before reports existed keeps today\'s heading and detail and no Recommended label', async () => {
      api.task.mockResolvedValue(detail({ state: 'awaiting_decision', decisionReason: 'error', decisionDetail: 'boom', refined }));
      render(<TaskView id="t1" />);
      expect((await screen.findByTestId('decision-reason')).textContent).toBe('The run failed - boom');
      expect(screen.queryByTestId('decision-report')).toBeNull();
      expect(screen.queryByText('Recommended')).toBeNull();
    });

    it('ignores a report from an earlier decision', async () => {
      api.task.mockResolvedValue(detail({
        state: 'awaiting_decision', decisionReason: 'error', decisionDetail: 'boom', refined,
        conversation: [{ role: 'report', report, ts: 'now' }],
      }));
      render(<TaskView id="t1" />);
      await screen.findByTestId('decision-reason');
      expect(screen.queryByTestId('decision-report')).toBeNull();
    });
  });

  it('disables Eitri in the decision panel when the task was never refined', async () => {
    api.task.mockResolvedValue(detail({ state: 'awaiting_decision', decisionReason: 'error', decisionDetail: 'boom' }));
    render(<TaskView id="t1" />);
    const eitri = await screen.findByRole('button', { name: 'Send to Eitri' });
    expect((eitri as HTMLButtonElement).disabled).toBe(true);
  });
  it('a task paused by the usage window says when it resumes by itself, with no raise control and no needs-you badge', async () => {
    const resumeAt = '2026-12-07T15:00:00.000Z';
    api.task.mockResolvedValue(detail({ state: 'paused_budget', spend: 5, resumeAt }));
    render(<TaskView id="t1" />);
    expect(await screen.findByRole('heading', { name: 'Paused for your usage limit' })).toBeTruthy();
    expect(screen.getByText((text) => text.includes(`resumes by itself when it resets, at ${new Date(resumeAt).toLocaleString()}`))).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Raise' })).toBeNull();
    expect((await headerBadgeWord()).parentElement!.className).not.toContain('needs-fill');
  });

  it('does not call api.spend: the auth mode comes with the task', async () => {
    api.task.mockResolvedValue(detail({ state: 'queued', auth: 'subscription' }));
    render(<TaskView id="t1" />);
    await headerBadgeWord();
    expect(api.spend).not.toHaveBeenCalled();
  });

  it('shows plain dollars in API-key mode', async () => {
    api.task.mockResolvedValue(detail({ state: 'paused_budget', spend: 5 }));
    render(<TaskView id="t1" />);
    expect(await screen.findByText('$5.00')).toBeTruthy();
    expect(screen.queryByText(/API-equivalent/)).toBeNull();
  });
});
