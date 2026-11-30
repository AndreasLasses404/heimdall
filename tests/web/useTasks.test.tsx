// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderHook, waitFor, cleanup } from '@testing-library/react';

const api = vi.hoisted(() => ({ taskPage: vi.fn() }));
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', () => ({ useEventStream: () => {} }));
const { useTasks } = await import('../../web/src/useTasks.ts');

type Q = { limit?: number; cursor?: string; active?: boolean };

describe('useTasks', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('fetches the newest 200 tasks and the active tasks', async () => {
    api.taskPage.mockResolvedValue({ items: [{ id: 't1' }] });
    const { result } = renderHook(() => useTasks());
    await waitFor(() => expect(result.current.tasks).toEqual([{ id: 't1' }]));
    expect(api.taskPage).toHaveBeenCalledWith({ limit: 200 });
    expect(api.taskPage).toHaveBeenCalledWith({ limit: 200, active: true });
  });

  it('follows nextCursor through every active page and merges the newest page without duplicates', async () => {
    api.taskPage.mockImplementation(async (q: Q) => {
      if (!q.active) return { items: [{ id: 'new1' }, { id: 'shared' }] };
      if (q.cursor === 'c1') return { items: [{ id: 'act2' }, { id: 'shared' }] };
      return { items: [{ id: 'act1' }], nextCursor: 'c1' };
    });
    const { result } = renderHook(() => useTasks());
    await waitFor(() => expect(result.current.tasks).toHaveLength(4));
    expect(result.current.tasks.map((t) => t.id).sort()).toEqual(['act1', 'act2', 'new1', 'shared']);
    expect(api.taskPage).toHaveBeenCalledWith({ limit: 200, active: true, cursor: 'c1' });
  });

  it('sets the error when any request fails', async () => {
    api.taskPage.mockImplementation(async (q: Q) => {
      if (q.active && q.cursor) throw new Error('page two failed');
      return q.active ? { items: [{ id: 'a' }], nextCursor: 'c1' } : { items: [] };
    });
    const { result } = renderHook(() => useTasks());
    await waitFor(() => expect(result.current.error).toBe('page two failed'));
  });
});
