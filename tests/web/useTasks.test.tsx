// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderHook, waitFor, cleanup } from '@testing-library/react';

const api = vi.hoisted(() => ({ tasks: vi.fn() }));
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', () => ({ useEventStream: () => {} }));
const { useTasks } = await import('../../web/src/useTasks.ts');

describe('useTasks', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });
  it('useTasks fetches limit 200', async () => {
    api.tasks.mockResolvedValue([{ id: 't1' }]);
    const { result } = renderHook(() => useTasks());
    await waitFor(() => expect(result.current.tasks).toEqual([{ id: 't1' }]));
    expect(api.tasks).toHaveBeenCalledWith({ limit: 200 });
  });
});
