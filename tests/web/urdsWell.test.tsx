// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react';
import type { Board, BoardItem, Card } from '../../web/src/api.ts';

const api = vi.hoisted(() => ({
  board: vi.fn(), repos: vi.fn(), addCard: vi.fn(), updateCard: vi.fn(), deleteCard: vi.fn(), createTask: vi.fn(),
}));
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', async (orig) => ({
  ...(await orig<typeof import('../../web/src/ws.ts')>()),
  useEventStream: () => {},
}));
const { UrdsWell } = await import('../../web/src/views/UrdsWell.tsx');

const NOW = '2026-11-29T00:00:00.000Z';
const card = (id: string, title: string, position: number): Card => ({
  id, repo: 'o/r', title, notes: '', position, origin: 'ui', createdAt: NOW, updatedAt: NOW,
});
const item = (taskId: string, column: BoardItem['column'], extra: Partial<BoardItem> = {}): BoardItem => ({
  taskId, repo: 'o/r', title: `Task ${taskId}`, state: 'building', column, needsYou: false, spend: 0, ...extra,
});
const board = (over: Partial<Board> = {}): Board => ({
  skuld: { items: [card('A', 'Alpha', 1024), card('B', 'Beta', 2048), card('C', 'Gamma', 3072)] },
  verdandi: { items: [item('t1', 'thor'), item('t2', 'saga', { needsYou: true, state: 'refinement_review' })] },
  urd: { items: [item('t3', 'done', { state: 'merged' })], nextCursor: 'u2', collapsed: { discarded: 2, closed: 1 } },
  ...over,
});
const skuldCard = (title: string) => screen.getByText(title).closest('li') as HTMLElement;

describe('UrdsWell', () => {
  beforeEach(() => {
    api.board.mockResolvedValue(board());
    api.repos.mockResolvedValue(['o/r', 'o/s']);
    api.addCard.mockResolvedValue(card('N', 'New', 4096));
    api.updateCard.mockResolvedValue(card('A', 'Alpha', 1024));
    api.deleteCard.mockResolvedValue(undefined);
    api.createTask.mockResolvedValue({ id: 'task-9' });
    location.hash = '#/well';
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });

  it('renders the three Norns with their subtitles and columns', async () => {
    render(<UrdsWell />);
    await screen.findByText('Alpha');
    const norns = ['Skuld (To Do)', 'Verdandi (In Progress)', 'Urd (Done)'];
    for (const n of norns) expect(screen.getByRole('heading', { name: n })).toBeTruthy();
    // All three sit side by side in one row.
    const row = screen.getByTestId('norns');
    expect(norns.map((n) => within(row).getByRole('heading', { name: n }).closest('.norn')?.parentElement)).toEqual([row, row, row]);
    for (const s of ['what shall be', 'what is becoming', 'what was']) expect(screen.getByText(s)).toBeTruthy();
    for (const c of ['Backlog', 'Saga', 'Queued', 'Thor', 'Forseti', 'Awaiting your merge', 'Done']) {
      expect(screen.getByRole('heading', { name: c })).toBeTruthy();
    }
    const thor = screen.getByRole('region', { name: 'Thor' });
    expect(within(thor).getByText('Task t1')).toBeTruthy();
  });

  it('add card calls addCard with the form values and refreshes', async () => {
    render(<UrdsWell />);
    await screen.findByText('Alpha');
    fireEvent.change(screen.getByLabelText('Repo for the new card'), { target: { value: 'o/s' } });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Write docs' } });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'the details' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }));
    await waitFor(() => expect(api.addCard).toHaveBeenCalledWith({ repo: 'o/s', title: 'Write docs', notes: 'the details' }));
    await waitFor(() => expect(api.board).toHaveBeenCalledTimes(2));
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('');
  });

  it('edit and delete (with confirm) call the API', async () => {
    render(<UrdsWell />);
    await screen.findByText('Alpha');
    const alpha = skuldCard('Alpha');
    fireEvent.click(within(alpha).getByRole('button', { name: 'Edit' }));
    fireEvent.change(within(alpha).getByLabelText('Card title'), { target: { value: 'Alpha 2' } });
    fireEvent.change(within(alpha).getByLabelText('Card notes'), { target: { value: 'more' } });
    fireEvent.click(within(alpha).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateCard).toHaveBeenCalledWith('A', { title: 'Alpha 2', notes: 'more' }));

    const beta = skuldCard('Beta');
    fireEvent.click(within(beta).getByRole('button', { name: 'Delete' }));
    expect(api.deleteCard).not.toHaveBeenCalled();
    fireEvent.click(within(beta).getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() => expect(api.deleteCard).toHaveBeenCalledWith('B'));
  });

  it('Send to Saga creates the task and opens its view', async () => {
    render(<UrdsWell />);
    await screen.findByText('Alpha');
    fireEvent.click(within(skuldCard('Alpha')).getByRole('button', { name: 'Send to Saga' }));
    await waitFor(() => expect(api.createTask).toHaveBeenCalledWith({ cardId: 'A' }));
    await waitFor(() => expect(location.hash).toBe('#/task/task-9'));
  });

  it('Alt+ArrowUp and Alt+ArrowDown move a card one place', async () => {
    render(<UrdsWell />);
    await screen.findByText('Alpha');
    fireEvent.keyDown(skuldCard('Gamma'), { key: 'ArrowUp', altKey: true });
    await waitFor(() => expect(api.updateCard).toHaveBeenLastCalledWith('C', { before: 'A', after: 'B' }));
    fireEvent.keyDown(skuldCard('Beta'), { key: 'ArrowUp', altKey: true });
    await waitFor(() => expect(api.updateCard).toHaveBeenLastCalledWith('B', { after: 'A' }));
    fireEvent.keyDown(skuldCard('Alpha'), { key: 'ArrowDown', altKey: true });
    await waitFor(() => expect(api.updateCard).toHaveBeenLastCalledWith('A', { before: 'B', after: 'C' }));
    api.updateCard.mockClear();
    fireEvent.keyDown(skuldCard('Alpha'), { key: 'ArrowUp', altKey: true });
    fireEvent.keyDown(skuldCard('Gamma'), { key: 'ArrowDown', altKey: true });
    fireEvent.keyDown(skuldCard('Beta'), { key: 'ArrowUp' });
    expect(api.updateCard).not.toHaveBeenCalled();
  });

  it('dropping a card between two others moves it there', async () => {
    render(<UrdsWell />);
    await screen.findByText('Alpha');
    const data = new Map<string, string>();
    const dataTransfer = { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? '', effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(skuldCard('Alpha'), { dataTransfer });
    fireEvent.dragOver(skuldCard('Gamma'), { dataTransfer });
    fireEvent.drop(skuldCard('Gamma'), { dataTransfer });
    await waitFor(() => expect(api.updateCard).toHaveBeenCalledWith('A', { before: 'B', after: 'C' }));
  });

  it('Verdandi and Urd cards are not draggable and link to the task', async () => {
    render(<UrdsWell />);
    const t1 = await screen.findByRole('link', { name: 'Task t1' });
    expect(t1.getAttribute('href')).toBe('#/task/t1');
    expect(t1.closest('li')!.getAttribute('draggable')).not.toBe('true');
    expect(screen.getByRole('link', { name: 'Task t3' }).closest('li')!.getAttribute('draggable')).not.toBe('true');
    expect(skuldCard('Alpha').getAttribute('draggable')).toBe('true');
  });

  it('Needs you flag shows for needsYou items', async () => {
    render(<UrdsWell />);
    const t2 = (await screen.findByRole('link', { name: 'Task t2' })).closest('li')!;
    expect(within(t2).getByText('Needs you')).toBeTruthy();
    expect(within(screen.getByRole('link', { name: 'Task t1' }).closest('li')!).queryByText('Needs you')).toBeNull();
  });

  it('Urd collapses Discarded and Closed behind counts; Show more calls more for urd', async () => {
    render(<UrdsWell />);
    await screen.findByText('Alpha');
    expect(screen.getByText('Discarded: 2 · Closed: 1')).toBeTruthy();
    api.board.mockResolvedValueOnce(board({ urd: { items: [item('t4', 'done', { state: 'merged' })], collapsed: { discarded: 2, closed: 1 } } }));
    fireEvent.click(screen.getByRole('button', { name: 'Show more done' }));
    await waitFor(() => expect(api.board).toHaveBeenLastCalledWith({ urdCursor: 'u2' }));
    expect(await screen.findByText('Task t4')).toBeTruthy();
    expect(screen.getByText('Task t3')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show more done' })).toBeNull();
  });

  it('polls every 5 s only while visible', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<UrdsWell />);
    await waitFor(() => expect(api.board).toHaveBeenCalledTimes(1));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(api.board).toHaveBeenCalledTimes(2);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(api.board).toHaveBeenCalledTimes(2);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(api.board).toHaveBeenCalledTimes(3);
  });

  it('repo filter passes repo to api.board', async () => {
    render(<UrdsWell />);
    await screen.findByText('Alpha');
    fireEvent.change(screen.getByLabelText('Show repo'), { target: { value: 'o/s' } });
    await waitFor(() => expect(api.board).toHaveBeenLastCalledWith({ repo: 'o/s' }));
  });

  it('shows API errors', async () => {
    api.board.mockRejectedValueOnce(new Error('board down'));
    render(<UrdsWell />);
    expect(await screen.findByText('board down')).toBeTruthy();
  });
});
