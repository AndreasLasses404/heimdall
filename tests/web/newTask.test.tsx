// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ repos: vi.fn(), issues: vi.fn(), createTask: vi.fn() }));
vi.mock('../../web/src/api.ts', () => ({ api }));
const { NewTask } = await import('../../web/src/views/NewTask.tsx');

describe('NewTask', () => {
  beforeEach(() => {
    api.repos.mockResolvedValue(['o/r', 'o/s']);
    api.createTask.mockResolvedValue({ id: 't1' });
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('never picks a repo for you: Send waits until you choose one', async () => {
    render(<NewTask />);
    const repo = await screen.findByLabelText('Repo') as HTMLSelectElement;
    await waitFor(() => expect(repo.options).toHaveLength(3));
    expect(repo.value).toBe('');
    expect(repo.options[0]!.textContent).toBe('Choose a repo…');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Do the thing' } });
    const send = screen.getAllByRole('button').find((b) => b.classList.contains('primary')) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(repo, { target: { value: 'o/s' } });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await waitFor(() => expect(api.createTask).toHaveBeenCalledWith({ repo: 'o/s', prompt: 'Do the thing' }));
  });
});
