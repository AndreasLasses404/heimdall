// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { mkTask } from './helpers.ts';

const api = vi.hoisted(() => ({ reorder: vi.fn() }));
vi.mock('../../web/src/api.ts', () => ({ api }));
const { QueueList } = await import('../../web/src/components/QueueList.tsx');

const queue = [mkTask('a', { refined: { title: 'Alpha', goal: '', context: '', acceptanceCriteria: [], outOfScope: [], notesForEitri: '' } }), mkTask('b'), mkTask('c')];

describe('QueueList', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('says so when the queue is empty', () => {
    render(<QueueList queue={[]} onChanged={() => {}} onError={() => {}} />);
    expect(screen.getByText('Queue is empty.')).toBeTruthy();
  });

  it('lists tasks in order with links and disables the end buttons', () => {
    render(<QueueList queue={queue} onChanged={() => {}} onError={() => {}} />);
    expect(screen.getByRole('link', { name: 'Alpha' }).getAttribute('href')).toBe('#/task/a');
    const up = screen.getAllByRole('button', { name: 'Move up' }) as HTMLButtonElement[];
    const down = screen.getAllByRole('button', { name: 'Move down' }) as HTMLButtonElement[];
    expect(up[0]!.disabled).toBe(true);
    expect(down[2]!.disabled).toBe(true);
    expect(up[1]!.disabled).toBe(false);
  });

  it('is an ordered list of numbered items showing the repo beside the linked label', () => {
    render(<QueueList queue={queue} onChanged={() => {}} onError={() => {}} />);
    const items = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(screen.getByRole('list').tagName).toBe('OL');
    expect(items.map((li) => li.querySelector('.queue-n')!.textContent)).toEqual(['1', '2', '3']);
    expect(within(items[0]!).getByText('o/r')).toBeTruthy();
    expect(within(items[1]!).getByRole('link', { name: 'o/r' }).getAttribute('href')).toBe('#/task/b');
  });

  it('Move down reorders through the api and then reports the change', async () => {
    api.reorder.mockResolvedValue([]);
    const onChanged = vi.fn();
    render(<QueueList queue={queue} onChanged={onChanged} onError={() => {}} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Move down' })[0]!);
    expect(api.reorder).toHaveBeenCalledWith(['b', 'a', 'c']);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('reports an api failure', async () => {
    api.reorder.mockRejectedValue(new Error('nope'));
    const onError = vi.fn();
    render(<QueueList queue={queue} onChanged={() => {}} onError={onError} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Move up' })[1]!);
    await waitFor(() => expect(onError).toHaveBeenCalledWith('nope'));
  });
});
