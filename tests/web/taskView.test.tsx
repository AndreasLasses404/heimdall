// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { TaskDetail } from '../../web/src/api.ts';

const api = vi.hoisted(() => ({
  task: vi.fn(), stream: vi.fn(), stop: vi.fn(), decide: vi.fn(),
}));
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', async (orig) => ({
  ...(await orig<typeof import('../../web/src/ws.ts')>()),
  useEventStream: () => {},
}));
const { TaskView } = await import('../../web/src/views/TaskView.tsx');

const detail = (extra: Partial<TaskDetail>): TaskDetail => ({
  id: 't1', repo: 'o/r', state: 'queued', source: { kind: 'prompt' }, fixRound: 0, sessions: {}, handoffCount: 1,
  conversation: [], createdAt: 'now', updatedAt: 'now', spend: 0, transitions: [], ...extra,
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

  it('disables Thor in the decision panel when the task was never refined', async () => {
    api.task.mockResolvedValue(detail({ state: 'awaiting_decision', decisionReason: 'error', decisionDetail: 'boom' }));
    render(<TaskView id="t1" />);
    const thor = await screen.findByRole('button', { name: 'Thor' });
    expect((thor as HTMLButtonElement).disabled).toBe(true);
  });
});
