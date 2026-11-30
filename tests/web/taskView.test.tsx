// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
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

describe('TaskView', () => {
  beforeEach(() => {
    api.stream.mockResolvedValue([]);
    api.stop.mockResolvedValue({});
    api.decide.mockResolvedValue({});
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('shows Stop for a queued task and calls the stop API', async () => {
    api.task.mockResolvedValue(detail({ state: 'queued' }));
    render(<TaskView id="t1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(api.stop).toHaveBeenCalledWith('t1'));
  });

  describe('refinement review (F6)', () => {
    const refined = { title: 'Add widget', goal: 'g', context: 'c', acceptanceCriteria: ['works'], outOfScope: [], notesForThor: '' };

    it('Ask Saga to revise sends the feedback to Saga', async () => {
      api.message.mockResolvedValue({});
      api.task.mockResolvedValue(detail({ state: 'refinement_review', refined }));
      render(<TaskView id="t1" />);
      fireEvent.change(await screen.findByPlaceholderText(/What should Saga change/), { target: { value: 'narrow it' } });
      fireEvent.click(screen.getByRole('button', { name: 'Ask Saga to revise' }));
      await waitFor(() => expect(api.message).toHaveBeenCalledWith('t1', 'narrow it'));
    });

    it('Hand to Thor is disabled while Saga has proposed no refined task', async () => {
      api.task.mockResolvedValue(detail({ state: 'refinement_review' }));
      render(<TaskView id="t1" />);
      expect((await screen.findByRole('button', { name: 'Hand to Thor' }) as HTMLButtonElement).disabled).toBe(true);
    });

    const sagaSaid = (questions: string[], refinedTask?: typeof refined) =>
      ({ role: 'saga' as const, reply: { findings: 'f', questions, refinedTask }, ts: 'now' });

    it("Hand to Thor says it accepts Saga's defaults while her latest reply has questions", async () => {
      api.task.mockResolvedValue(detail({ state: 'refinement_review', refined, conversation: [sagaSaid(['Which db?'], refined)] }));
      render(<TaskView id="t1" />);
      const btn = await screen.findByRole('button', { name: "Hand to Thor (accept Saga's defaults)" }) as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });

    it('Hand to Thor keeps its plain label when only an earlier reply had questions', async () => {
      const conversation = [sagaSaid(['Q?'], refined), { role: 'owner' as const, text: 'A', ts: 'now' }, sagaSaid([], refined)];
      api.task.mockResolvedValue(detail({ state: 'refinement_review', refined, conversation }));
      render(<TaskView id="t1" />);
      expect(await screen.findByRole('button', { name: 'Hand to Thor' })).toBeTruthy();
    });

    it('questions without a refined task keep the plain, disabled button', async () => {
      api.task.mockResolvedValue(detail({ state: 'refinement_review', conversation: [sagaSaid(['Q?'])] }));
      render(<TaskView id="t1" />);
      expect((await screen.findByRole('button', { name: 'Hand to Thor' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('Hand to Thor is enabled with a refined task', async () => {
      api.task.mockResolvedValue(detail({ state: 'refinement_review', refined }));
      render(<TaskView id="t1" />);
      expect((await screen.findByRole('button', { name: 'Hand to Thor' }) as HTMLButtonElement).disabled).toBe(false);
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
      fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
      await waitFor(() => expect(api.merge).toHaveBeenCalledWith('t1'));
      await waitFor(() => expect(screen.getByText('merged')).toBeTruthy());
      expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
    });

    it.each(['queued', 'building', 'reviewing', 'awaiting_decision', 'merged', 'closed'] as const)('is absent in %s', async (state) => {
      api.task.mockResolvedValue(detail({ state, prNumber: 4 }));
      render(<TaskView id="t1" />);
      await screen.findByText(state);
      expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
    });
  });

  it('disables Thor in the decision panel when the task was never refined', async () => {
    api.task.mockResolvedValue(detail({ state: 'awaiting_decision', decisionReason: 'error', decisionDetail: 'boom' }));
    render(<TaskView id="t1" />);
    const thor = await screen.findByRole('button', { name: 'Thor' });
    expect((thor as HTMLButtonElement).disabled).toBe(true);
  });
  it('labels spend and the budget panel as API-equivalent in subscription mode', async () => {
    api.task.mockResolvedValue(detail({ state: 'paused_budget', spend: 5, auth: 'subscription' }));
    render(<TaskView id="t1" />);
    expect(await screen.findByText('≈$5.00 API-equivalent')).toBeTruthy();
    expect(screen.getByText(/caps count ≈ API-equivalent dollars/)).toBeTruthy();
  });

  it('does not call api.spend: the auth mode comes with the task', async () => {
    api.task.mockResolvedValue(detail({ state: 'queued', auth: 'subscription' }));
    render(<TaskView id="t1" />);
    await screen.findByText('queued');
    expect(api.spend).not.toHaveBeenCalled();
  });

  it('shows plain dollars in API-key mode', async () => {
    api.task.mockResolvedValue(detail({ state: 'paused_budget', spend: 5 }));
    render(<TaskView id="t1" />);
    expect(await screen.findByText('$5.00')).toBeTruthy();
    expect(screen.queryByText(/API-equivalent/)).toBeNull();
  });
});
