// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import type { Task } from '../../web/src/api.ts';
import { mkTask } from './helpers.ts';

const api = vi.hoisted(() => ({ repos: vi.fn(), issues: vi.fn(), createTask: vi.fn(), taskPage: vi.fn() }));
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', async (orig) => ({
  ...(await orig<typeof import('../../web/src/ws.ts')>()),
  useEventStream: () => {},
}));
const { NewTask } = await import('../../web/src/views/NewTask.tsx');

const repoSelect = async () => {
  const repo = await screen.findByLabelText(/^Repository/) as HTMLSelectElement;
  await waitFor(() => expect(repo.options).toHaveLength(3));
  return repo;
};
const startButton = () => screen.getByRole('button', { name: 'Start with Mímir' }) as HTMLButtonElement;
const panel = (name: string) => screen.getByRole('heading', { level: 2, name }).closest('section')!;
const refined = (title: string) => ({ title, goal: '', context: '', acceptanceCriteria: [], outOfScope: [], notesForEitri: '' }) as unknown as Task['refined'];

describe('NewTask', () => {
  beforeEach(() => {
    api.repos.mockResolvedValue(['o/r', 'o/s']);
    api.createTask.mockResolvedValue({ id: 't1' });
    api.taskPage.mockResolvedValue({ items: [] });
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('never picks a repo for you: Send waits until you choose one', async () => {
    render(<NewTask />);
    const repo = await repoSelect();
    expect(repo.value).toBe('');
    expect(repo.options[0]!.textContent).toBe('Choose a repo…');
    fireEvent.change(screen.getByLabelText('What should be built?'), { target: { value: 'Do the thing' } });
    const send = startButton();
    expect(send.classList.contains('primary')).toBe(true);
    expect(send.disabled).toBe(true);
    fireEvent.change(repo, { target: { value: 'o/s' } });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await waitFor(() => expect(api.createTask).toHaveBeenCalledWith({ repo: 'o/s', prompt: 'Do the thing' }));
  });

  it('has an h1 next to a decorative rune tile, and a labelled tablist', async () => {
    const { container } = render(<NewTask />);
    await repoSelect();
    expect(screen.getByRole('heading', { level: 1, name: 'Mímir' })).toBeTruthy();
    expect(container.querySelector('.mimir-tile')!.getAttribute('aria-hidden')).toBe('true');
    const tabs = screen.getByRole('tablist', { name: 'Task source' });
    const [prompt, issue] = within(tabs).getAllByRole('tab');
    expect(prompt!.getAttribute('aria-selected')).toBe('true');
    fireEvent.click(issue!);
    expect(issue!.getAttribute('aria-selected')).toBe('true');
    expect(prompt!.getAttribute('aria-selected')).toBe('false');
  });

  it('marks the repo picker as missing and switches the hint once a repo is chosen', async () => {
    render(<NewTask />);
    const repo = await repoSelect();
    expect(repo.hasAttribute('data-missing')).toBe(true);
    expect(screen.getByText('Choose a repo to begin.')).toBeTruthy();
    fireEvent.change(repo, { target: { value: 'o/r' } });
    expect(repo.hasAttribute('data-missing')).toBe(false);
    expect(screen.getByText('Starts a Mímir run on your Pro usage.')).toBeTruthy();
    expect(screen.queryByText(/confirm/i)).toBeNull();
  });

  it('lists issues as labelled radios in a fieldset whose legend names the repo', async () => {
    api.issues.mockResolvedValue([
      { number: 7, title: 'Fix the bridge', body: '', url: 'u', labels: ['bug'] },
      { number: 9, title: 'Polish the horn', body: '', url: 'u', labels: [] },
    ]);
    render(<NewTask />);
    fireEvent.change(await repoSelect(), { target: { value: 'o/s' } });
    fireEvent.click(screen.getByRole('tab', { name: 'From issue' }));
    const group = await screen.findByRole('group', { name: 'Open issues in o/s' });
    expect(await within(group).findAllByRole('radio')).toHaveLength(2);
    expect(within(group).getByText('#7')).toBeTruthy();
    expect(within(group).getByText(/bug/)).toBeTruthy();
    expect(startButton().disabled).toBe(true);
    fireEvent.click(within(group).getByRole('radio', { name: /Polish the horn/ }));
    expect(startButton().disabled).toBe(false);
    fireEvent.click(startButton());
    await waitFor(() => expect(api.createTask).toHaveBeenCalledWith({ repo: 'o/s', issueNumber: 9 }));
  });

  it('lists only the tasks Mímir is refining, as links, in "Mímir is pondering"', async () => {
    api.taskPage.mockResolvedValue({ items: [
      mkTask('a', { state: 'refining', repo: 'o/r', spend: 0.31, refined: refined('Paginate the log') }),
      mkTask('b', { state: 'building', repo: 'o/s' }),
    ] });
    render(<NewTask />);
    const weaving = panel('Mímir is pondering');
    const link = await within(weaving).findByRole('link', { name: /Paginate the log/ });
    expect(link.getAttribute('href')).toBe('#/task/a');
    expect(link.textContent).toContain('o/r');
    expect(link.textContent).toContain('$0.31');
    expect(within(weaving).getAllByRole('link')).toHaveLength(1);
  });

  it('says so when Mímir is pondering nothing, and says what Mímir gives back', async () => {
    render(<NewTask />);
    await repoSelect();
    expect(within(panel('Mímir is pondering')).getByText('Mímir is not refining anything right now.')).toBeTruthy();
    expect(within(panel('What Mímir gives back')).getByText('You review it before anything is built.')).toBeTruthy();
  });
});
