// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react';
import type { Board, BoardItem, Card } from '../../web/src/api.ts';

const api = vi.hoisted(() => ({
  board: vi.fn(), repos: vi.fn(), addCard: vi.fn(), updateCard: vi.fn(), deleteCard: vi.fn(), createTask: vi.fn(),
  handoff: vi.fn(), decide: vi.fn(), queue: vi.fn(), reorder: vi.fn(), mergePreview: vi.fn(), merge: vi.fn(),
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
  taskId, repo: 'o/r', title: `Task ${taskId}`, state: 'building', column, needsYou: false, spend: 0, hasRefined: false, ...extra,
});
const board = (over: Partial<Board> = {}): Board => ({
  skuld: { items: [card('A', 'Alpha', 1024), card('B', 'Beta', 2048), card('C', 'Gamma', 3072)] },
  verdandi: { items: [item('t1', 'eitri'), item('t2', 'mimir', { needsYou: true, state: 'refinement_review', hasRefined: true })] },
  urd: { items: [item('t3', 'done', { state: 'merged' })], nextCursor: 'u2', collapsed: { discarded: 2, closed: 1 } },
  ...over,
});
const skuldCard = (title: string) => screen.getByText(title).closest('li') as HTMLElement;
const taskCard = (id: string) => screen.getByRole('link', { name: `Task ${id}` }).closest('li') as HTMLElement;

// jsdom has no DragEvent, so testing-library would fire a plain Event and drop clientY and relatedTarget.
if (!('DragEvent' in window)) Object.defineProperty(window, 'DragEvent', { value: class DragEvent extends MouseEvent {}, configurable: true });

/** jsdom lays nothing out: give an element a box 40px tall at y=100, so clientY 105 is its upper half and 130 its lower. */
const stubRect = (el: HTMLElement) => {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    top: 100, height: 40, bottom: 140, left: 0, right: 200, width: 200, x: 0, y: 100, toJSON: () => ({}),
  } as DOMRect);
};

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

  it('renders the three Norns stacked, each a section labelled by its heading, with rune, quote and columns', async () => {
    render(<UrdsWell />);
    await screen.findByText('Alpha');
    const norns = [['Skuld · To Do', 'ᛊ', 'what shall be'], ['Verdandi · In Progress', 'ᛇ', 'what is becoming'], ['Urd · Done', 'ᚢ', 'what was']] as const;
    const row = screen.getByTestId('norns');
    const sections = norns.map(([n, rune, quote]) => {
      const heading = screen.getByRole('heading', { level: 2, name: n });
      const section = screen.getByRole('region', { name: n });
      expect(heading.closest('section')).toBe(section);
      expect(section.parentElement).toBe(row);
      const rn = within(section).getByText(rune);
      expect(rn.getAttribute('aria-hidden')).toBe('true');
      expect(within(section).getByText(quote)).toBeTruthy();
      return section;
    });
    // Stacked in reading order, one below the other.
    expect(Array.from(row.children)).toEqual(sections);
    expect(within(sections[0]!).getByText('Reorder by drag or Alt+↑/↓')).toBeTruthy();
    expect(within(sections[2]!).getByText('Discarded: 2 · Closed: 1')).toBeTruthy();
    for (const c of ['Backlog', 'Mímir', 'Queued', 'Eitri', 'Forseti', 'Awaiting your merge', 'Done']) {
      expect(screen.getByRole('heading', { name: c })).toBeTruthy();
    }
    const eitri = screen.getByRole('region', { name: 'Eitri' });
    expect(within(eitri).getByText('Task t1')).toBeTruthy();
  });

  it('shows each Verdandi column with its rune and the number of cards in it', async () => {
    render(<UrdsWell />);
    await screen.findByText('Alpha');
    const expected = [['Mímir', 'ᚨ', '1'], ['Queued', 'ᛁ', '0'], ['Eitri', 'ᚲ', '1'], ['Forseti', 'ᛏ', '0'], ['Awaiting your merge', 'ᛉ', '0']] as const;
    for (const [name, rune, count] of expected) {
      const column = within(screen.getByRole('region', { name }));
      expect(column.getByText(rune).getAttribute('aria-hidden')).toBe('true');
      expect(column.getByText(count, { selector: '.column-count' })).toBeTruthy();
    }
  });

  it('shows the task state, with a pulsing dot only while an agent runs', async () => {
    api.board.mockResolvedValue(board({ verdandi: { items: [
      item('b1', 'eitri', { state: 'building' }), item('r1', 'mimir', { state: 'refining' }), item('v1', 'forseti', { state: 'reviewing' }),
      item('p1', 'mimir', { state: 'refinement_review', needsYou: true }), item('q1', 'queued', { state: 'queued' }),
    ] } }));
    render(<UrdsWell />);
    await screen.findByText('Task b1');
    for (const id of ['b1', 'r1', 'v1']) expect(taskCard(id).querySelector('.running-dot')?.getAttribute('aria-hidden')).toBe('true');
    for (const id of ['p1', 'q1']) expect(taskCard(id).querySelector('.running-dot')).toBeNull();
    expect(within(taskCard('b1')).getByText('building').getAttribute('data-state')).toBe('building');
    expect(taskCard('p1').classList.contains('needs-you')).toBe(true);
  });

  it('lays the backlog out as a grid of cards with a grip, repo, and a CLI tag only for cards from the CLI', async () => {
    api.board.mockResolvedValue(board({ skuld: { items: [
      { ...card('A', 'Alpha', 1024), notes: 'some notes' }, { ...card('B', 'Beta', 2048), origin: 'cli' },
    ] } }));
    render(<UrdsWell />);
    await screen.findByText('Alpha');
    const alpha = within(skuldCard('Alpha'));
    expect(skuldCard('Alpha').parentElement!.classList.contains('skuld-grid')).toBe(true);
    expect(alpha.getByText('⠿').getAttribute('aria-hidden')).toBe('true');
    expect(alpha.getByText('some notes')).toBeTruthy();
    expect(alpha.getByText('o/r')).toBeTruthy();
    expect(alpha.queryByText('from CLI')).toBeNull();
    expect(within(skuldCard('Beta')).getByText('from CLI')).toBeTruthy();
    expect(alpha.getByText('ᚨ').getAttribute('aria-hidden')).toBe('true');
    for (const name of ['Send to Mímir', 'Edit', 'Delete']) expect(alpha.getByRole('button', { name })).toBeTruthy();
  });

  it("starts with a header: rune, h1, subtitle, the repo filter, then Add card", async () => {
    render(<UrdsWell />);
    await screen.findByText('Alpha');
    const h1 = screen.getByRole('heading', { level: 1, name: "Urd's Well" });
    const header = h1.closest('header')!;
    expect(within(header).getByText('ᛚ').getAttribute('aria-hidden')).toBe('true');
    expect(within(header).getByText("Where the three Norns weave every task. Drag a card to start an agent; every drop asks first.")).toBeTruthy();
    const filter = screen.getByLabelText('Show repo');
    const button = screen.getByRole('button', { name: 'Add card' });
    expect(header.contains(filter) && header.contains(button)).toBe(true);
    expect(button.querySelector('[aria-hidden=true]')?.textContent).toBe('+');
    const follows = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(h1, filter) && follows(filter, button) && follows(button, screen.getByTestId('norns'))).toBe(true);
  });

  describe('Merge button', () => {
    const withApproved = () => api.board.mockResolvedValue(board({
      verdandi: {
        items: [
          item('t1', 'eitri'), item('t4', 'forseti', { state: 'reviewing' }),
          item('a1', 'awaiting_merge', { state: 'approved' }), item('a2', 'awaiting_merge', { state: 'approved' }),
        ],
      },
    }));

    it('sits on every Awaiting-your-merge card and nowhere else', async () => {
      withApproved();
      render(<UrdsWell />);
      await screen.findByText('Task a1');
      const column = screen.getByRole('region', { name: 'Awaiting your merge' });
      expect(within(column).getAllByRole('button', { name: 'Merge' })).toHaveLength(2);
      expect(screen.getAllByRole('button', { name: 'Merge' })).toHaveLength(2);
    });

    it('a confirmed merge calls the API and refreshes the board; Cancel does not merge', async () => {
      withApproved();
      api.mergePreview.mockResolvedValue({ ok: true, prNumber: 5, url: 'u', title: 'T', base: 'main', method: 'squash', mergeableState: 'clean' });
      api.merge.mockResolvedValue({});
      render(<UrdsWell />);
      await screen.findByText('Task a1');
      fireEvent.click(within(taskCard('a1')).getByRole('button', { name: 'Merge' }));
      expect(api.mergePreview).toHaveBeenCalledWith('a1');
      fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
      expect(api.merge).not.toHaveBeenCalled();
      fireEvent.click(within(taskCard('a2')).getByRole('button', { name: 'Merge' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Confirm merge' }));
      await waitFor(() => expect(api.merge).toHaveBeenCalledWith('a2'));
      await waitFor(() => expect(api.board).toHaveBeenCalledTimes(2));
    });
  });

  describe('Add card dialog', () => {
    const openDialog = async () => {
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      await waitFor(() => expect(within(screen.getByLabelText('Show repo')).getAllByRole('option')).toHaveLength(3));
      return openAgain();
    };
    const openAgain = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add card' }));
      return within(screen.getByRole('dialog', { name: 'Carve a new card into Skuld' }));
    };
    const noDialog = () => expect(screen.queryByRole('dialog')).toBeNull();

    it('is a modal dialog; focus starts on Title, stays inside, and returns to the toolbar button', async () => {
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      const toolbar = screen.getByRole('button', { name: 'Add card' });
      toolbar.focus();
      const dialog = within(openAgain() === undefined ? document.body : screen.getByRole('dialog'));
      const el = screen.getByRole('dialog', { name: 'Carve a new card into Skuld' });
      expect(el.getAttribute('aria-modal')).toBe('true');
      expect(within(el).getByRole('heading', { name: 'Carve a new card into Skuld' })).toBeTruthy();
      expect(document.activeElement).toBe(dialog.getByLabelText('Title'));
      // Tab from the last control wraps to the first, Shift+Tab from the first wraps to the last.
      const cancel = dialog.getByRole('button', { name: 'Cancel' });
      const repo = dialog.getByLabelText('Repo for the new card');
      fireEvent.change(repo, { target: { value: 'o/r' } });
      fireEvent.change(dialog.getByLabelText('Title'), { target: { value: 'x' } });
      const add = dialog.getByRole('button', { name: 'Add card' });
      add.focus();
      fireEvent.keyDown(add, { key: 'Tab' });
      expect(document.activeElement).toBe(repo);
      fireEvent.keyDown(repo, { key: 'Tab', shiftKey: true });
      expect(document.activeElement).toBe(add);
      expect(cancel).toBeTruthy();
      fireEvent.keyDown(add, { key: 'Escape' });
      noDialog();
      expect(document.activeElement).toBe(toolbar);
    });

    it('opens from the toolbar, lists every repo and calls addCard with the form values, then refreshes and closes', async () => {
      const dialog = await openDialog();
      const repo = dialog.getByLabelText('Repo for the new card') as HTMLSelectElement;
      // Never a silent default: the first option asks you to choose.
      expect(Array.from(repo.options).map((o) => o.value)).toEqual(['', 'o/r', 'o/s']);
      expect(repo.options[0]!.textContent).toBe('Choose a repo…');
      expect(repo.value).toBe('');
      expect((dialog.getByLabelText('Title') as HTMLInputElement).maxLength).toBe(200);
      expect((dialog.getByRole('button', { name: 'Add card' }) as HTMLButtonElement).disabled).toBe(true);
      // A title alone is not enough while no repo is chosen.
      fireEvent.change(dialog.getByLabelText('Title'), { target: { value: 'Write docs' } });
      expect((dialog.getByRole('button', { name: 'Add card' }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.change(repo, { target: { value: 'o/s' } });
      fireEvent.change(dialog.getByLabelText('Title'), { target: { value: '  ' } });
      expect((dialog.getByRole('button', { name: 'Add card' }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.change(dialog.getByLabelText('Title'), { target: { value: 'Write docs' } });
      fireEvent.change(dialog.getByLabelText('Notes'), { target: { value: 'the details' } });
      fireEvent.click(dialog.getByRole('button', { name: 'Add card' }));
      await waitFor(() => expect(api.addCard).toHaveBeenCalledWith({ repo: 'o/s', title: 'Write docs', notes: 'the details' }));
      await waitFor(() => expect(api.board).toHaveBeenCalledTimes(2));
      noDialog();
      // Reopening starts with empty fields.
      const again = openAgain();
      expect((again.getByLabelText('Title') as HTMLInputElement).value).toBe('');
      expect((again.getByLabelText('Notes') as HTMLTextAreaElement).value).toBe('');
    });

    it('leaves notes out when they are blank', async () => {
      const dialog = await openDialog();
      fireEvent.change(dialog.getByLabelText('Repo for the new card'), { target: { value: 'o/r' } });
      fireEvent.change(dialog.getByLabelText('Title'), { target: { value: 'Just a title' } });
      fireEvent.change(dialog.getByLabelText('Notes'), { target: { value: '  ' } });
      fireEvent.click(dialog.getByRole('button', { name: 'Add card' }));
      await waitFor(() => expect(api.addCard).toHaveBeenCalledWith({ repo: 'o/r', title: 'Just a title' }));
    });

    it('defaults to the active Show repo filter, otherwise makes you choose', async () => {
      const dialog = await openDialog();
      expect((dialog.getByLabelText('Repo for the new card') as HTMLSelectElement).value).toBe('');
      fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
      fireEvent.change(screen.getByLabelText('Show repo'), { target: { value: 'o/s' } });
      const filtered = openAgain();
      expect((filtered.getByLabelText('Repo for the new card') as HTMLSelectElement).value).toBe('o/s');
    });

    it('Cancel and Escape close the dialog without adding', async () => {
      const dialog = await openDialog();
      fireEvent.change(dialog.getByLabelText('Title'), { target: { value: 'Nope' } });
      fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
      noDialog();
      const second = openAgain();
      fireEvent.change(second.getByLabelText('Title'), { target: { value: 'Nope' } });
      fireEvent.keyDown(second.getByLabelText('Title'), { key: 'Escape' });
      noDialog();
      expect(api.addCard).not.toHaveBeenCalled();
    });

    it('a failed add keeps the dialog open with its values and shows the error inside it', async () => {
      api.addCard.mockRejectedValueOnce(new Error('repo is locked'));
      const dialog = await openDialog();
      fireEvent.change(dialog.getByLabelText('Repo for the new card'), { target: { value: 'o/s' } });
      fireEvent.change(dialog.getByLabelText('Title'), { target: { value: 'Keep me' } });
      fireEvent.change(dialog.getByLabelText('Notes'), { target: { value: 'and me' } });
      fireEvent.click(dialog.getByRole('button', { name: 'Add card' }));
      expect(await dialog.findByText('repo is locked')).toBeTruthy();
      expect((dialog.getByLabelText('Title') as HTMLInputElement).value).toBe('Keep me');
      expect((dialog.getByLabelText('Notes') as HTMLTextAreaElement).value).toBe('and me');
      expect((dialog.getByLabelText('Repo for the new card') as HTMLSelectElement).value).toBe('o/s');
      expect(api.board).toHaveBeenCalledTimes(1);
    });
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

  it('Send to Mímir creates the task and stays on the board', async () => {
    render(<UrdsWell />);
    await screen.findByText('Alpha');
    fireEvent.click(within(skuldCard('Alpha')).getByRole('button', { name: 'Send to Mímir' }));
    await waitFor(() => expect(api.createTask).toHaveBeenCalledWith({ cardId: 'A' }));
    await waitFor(() => expect(api.board).toHaveBeenCalledTimes(2));
    expect(api.createTask).toHaveBeenCalledTimes(1);
    expect(location.hash).toBe('#/well');
  });

  it('Send to Mímir shows the error and stays on the board when creation fails', async () => {
    api.createTask.mockRejectedValueOnce(new Error('boom'));
    render(<UrdsWell />);
    await screen.findByText('Alpha');
    fireEvent.click(within(skuldCard('Alpha')).getByRole('button', { name: 'Send to Mímir' }));
    await screen.findByText('boom');
    expect(location.hash).toBe('#/well');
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
    stubRect(skuldCard('Gamma'));
    fireEvent.dragStart(skuldCard('Alpha'), { dataTransfer });
    fireEvent.dragOver(skuldCard('Gamma'), { dataTransfer, clientY: 105 });
    fireEvent.drop(skuldCard('Gamma'), { dataTransfer, clientY: 105 });
    await waitFor(() => expect(api.updateCard).toHaveBeenCalledWith('A', { before: 'B', after: 'C' }));
  });

  describe('drop indicator', () => {
    const dt = () => ({ setData: () => {}, getData: () => '', effectAllowed: '', dropEffect: '' });
    const indicators = () => document.querySelectorAll('.drop-indicator');
    const UPPER = 105;
    const LOWER = 130;

    it('shows one line above the hovered backlog card in its upper half and below it in the lower half', async () => {
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      const dataTransfer = dt();
      stubRect(skuldCard('Gamma'));
      fireEvent.dragStart(skuldCard('Alpha'), { dataTransfer });
      fireEvent.dragOver(skuldCard('Gamma'), { dataTransfer, clientY: UPPER });
      expect(indicators()).toHaveLength(1);
      expect(indicators()[0]!.getAttribute('aria-hidden')).toBe('true');
      expect(indicators()[0]!.nextElementSibling).toBe(skuldCard('Gamma'));
      fireEvent.dragOver(skuldCard('Gamma'), { dataTransfer, clientY: LOWER });
      expect(indicators()).toHaveLength(1);
      expect(indicators()[0]!.previousElementSibling).toBe(skuldCard('Gamma'));
      expect(indicators()[0]!.nextElementSibling).toBeNull();
    });

    it('dropping in the lower half of the last card puts the card last', async () => {
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      const dataTransfer = dt();
      stubRect(skuldCard('Gamma'));
      fireEvent.dragStart(skuldCard('Alpha'), { dataTransfer });
      fireEvent.dragOver(skuldCard('Gamma'), { dataTransfer, clientY: LOWER });
      fireEvent.drop(skuldCard('Gamma'), { dataTransfer, clientY: LOWER });
      await waitFor(() => expect(api.updateCard).toHaveBeenCalledWith('A', { before: 'C' }));
      expect(indicators()).toHaveLength(0);
    });

    it('dropping on the line itself drops where the line is', async () => {
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      const dataTransfer = dt();
      stubRect(skuldCard('Gamma'));
      fireEvent.dragStart(skuldCard('Alpha'), { dataTransfer });
      fireEvent.dragOver(skuldCard('Gamma'), { dataTransfer, clientY: LOWER });
      fireEvent.drop(indicators()[0]!, { dataTransfer });
      await waitFor(() => expect(api.updateCard).toHaveBeenCalledWith('A', { before: 'C' }));
    });

    it('shows no line, and drops nothing, where the card would stay', async () => {
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      const dataTransfer = dt();
      for (const t of ['Alpha', 'Beta', 'Gamma']) stubRect(skuldCard(t));
      fireEvent.dragStart(skuldCard('Beta'), { dataTransfer });
      for (const [title, y] of [['Beta', UPPER], ['Beta', LOWER], ['Alpha', LOWER], ['Gamma', UPPER]] as const) {
        fireEvent.dragOver(skuldCard(title), { dataTransfer, clientY: y });
        expect(indicators()).toHaveLength(0);
      }
      fireEvent.drop(skuldCard('Gamma'), { dataTransfer, clientY: UPPER });
      expect(api.updateCard).not.toHaveBeenCalled();
    });

    it('shows no line in the backlog for a task, and none in the queue for a card', async () => {
      api.board.mockResolvedValue(board({ verdandi: { items: [
        item('q1', 'queued', { state: 'queued', hasRefined: true, queuePosition: 0 }),
        item('q2', 'queued', { state: 'queued', hasRefined: true, queuePosition: 1 }),
        item('t2', 'mimir', { needsYou: true, state: 'refinement_review', hasRefined: true }),
      ] } }));
      render(<UrdsWell />);
      await screen.findByText('Task q1');
      const dataTransfer = dt();
      for (const el of [skuldCard('Beta'), taskCard('q1'), taskCard('q2')]) stubRect(el);
      fireEvent.dragStart(taskCard('q2'), { dataTransfer });
      fireEvent.dragOver(skuldCard('Beta'), { dataTransfer, clientY: UPPER });
      expect(indicators()).toHaveLength(0);
      fireEvent.dragEnd(taskCard('q2'));
      fireEvent.dragStart(skuldCard('Alpha'), { dataTransfer });
      fireEvent.dragOver(taskCard('q1'), { dataTransfer, clientY: UPPER });
      expect(indicators()).toHaveLength(0);
      fireEvent.dragEnd(skuldCard('Alpha'));
      // A task that is not queued cannot be reordered into the queue either.
      fireEvent.dragStart(taskCard('t2'), { dataTransfer });
      fireEvent.dragOver(taskCard('q1'), { dataTransfer, clientY: UPPER });
      expect(indicators()).toHaveLength(0);
    });

    it('is removed on dragend, and when the pointer leaves the column', async () => {
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      const dataTransfer = dt();
      stubRect(skuldCard('Gamma'));
      fireEvent.dragStart(skuldCard('Alpha'), { dataTransfer });
      fireEvent.dragOver(skuldCard('Gamma'), { dataTransfer, clientY: UPPER });
      expect(indicators()).toHaveLength(1);
      fireEvent.dragLeave(screen.getByRole('region', { name: 'Backlog' }), { relatedTarget: skuldCard('Beta') });
      expect(indicators()).toHaveLength(1);
      fireEvent.dragLeave(screen.getByRole('region', { name: 'Backlog' }), { relatedTarget: document.body });
      expect(indicators()).toHaveLength(0);
      fireEvent.dragOver(skuldCard('Gamma'), { dataTransfer, clientY: UPPER });
      expect(indicators()).toHaveLength(1);
      fireEvent.dragEnd(skuldCard('Alpha'));
      expect(indicators()).toHaveLength(0);
    });

    describe('in the queue', () => {
      beforeEach(() => {
        api.board.mockResolvedValue(board({ verdandi: { items: [
          item('q1', 'queued', { state: 'queued', hasRefined: true, queuePosition: 0 }),
          item('q2', 'queued', { state: 'queued', hasRefined: true, queuePosition: 1 }),
          item('q3', 'queued', { state: 'queued', hasRefined: true, queuePosition: 2 }),
        ] } }));
        api.queue.mockResolvedValue([{ id: 'q1' }, { id: 'qx' }, { id: 'q2' }, { id: 'q3' }]);
        api.reorder.mockResolvedValue([]);
      });

      it('shows the line above or below the hovered task', async () => {
        render(<UrdsWell />);
        await screen.findByText('Task q1');
        const dataTransfer = dt();
        stubRect(taskCard('q3'));
        fireEvent.dragStart(taskCard('q1'), { dataTransfer });
        fireEvent.dragOver(taskCard('q3'), { dataTransfer, clientY: UPPER });
        expect(indicators()).toHaveLength(1);
        expect(indicators()[0]!.nextElementSibling).toBe(taskCard('q3'));
        expect(screen.getByRole('region', { name: 'Queued' }).contains(indicators()[0]!)).toBe(true);
        fireEvent.dragOver(taskCard('q3'), { dataTransfer, clientY: LOWER });
        expect(indicators()[0]!.previousElementSibling).toBe(taskCard('q3'));
      });

      it('drops directly after a task in the whole queue when dropped in its lower half', async () => {
        render(<UrdsWell />);
        await screen.findByText('Task q1');
        const dataTransfer = dt();
        stubRect(taskCard('q2'));
        fireEvent.dragStart(taskCard('q1'), { dataTransfer });
        fireEvent.dragOver(taskCard('q2'), { dataTransfer, clientY: LOWER });
        fireEvent.drop(taskCard('q2'), { dataTransfer, clientY: LOWER });
        await waitFor(() => expect(api.reorder).toHaveBeenCalledWith(['qx', 'q2', 'q1', 'q3']));
        expect(screen.queryByRole('alertdialog')).toBeNull();
      });

      it('drops directly before a task when dropped in its upper half', async () => {
        render(<UrdsWell />);
        await screen.findByText('Task q1');
        const dataTransfer = dt();
        stubRect(taskCard('q3'));
        fireEvent.dragStart(taskCard('q1'), { dataTransfer });
        fireEvent.dragOver(taskCard('q3'), { dataTransfer, clientY: UPPER });
        fireEvent.drop(taskCard('q3'), { dataTransfer, clientY: UPPER });
        await waitFor(() => expect(api.reorder).toHaveBeenCalledWith(['qx', 'q2', 'q1', 'q3']));
      });

      it('shows no line and reorders nothing where the task would stay', async () => {
        render(<UrdsWell />);
        await screen.findByText('Task q1');
        const dataTransfer = dt();
        stubRect(taskCard('q1'));
        stubRect(taskCard('q3'));
        fireEvent.dragStart(taskCard('q2'), { dataTransfer });
        fireEvent.dragOver(taskCard('q1'), { dataTransfer, clientY: LOWER });
        expect(indicators()).toHaveLength(0);
        fireEvent.dragOver(taskCard('q3'), { dataTransfer, clientY: UPPER });
        expect(indicators()).toHaveLength(0);
        fireEvent.drop(taskCard('q3'), { dataTransfer, clientY: UPPER });
        expect(api.queue).not.toHaveBeenCalled();
        expect(api.reorder).not.toHaveBeenCalled();
      });
    });
  });

  describe('drop-over highlight', () => {
    const dt = () => ({ setData: () => {}, getData: () => '', effectAllowed: '', dropEffect: '' });
    const column = (name: string) => screen.getByRole('region', { name });
    const over = (name: string) => column(name).classList.contains('drop-over');

    it('marks only the valid column under the pointer, and clears it on leave, drop and dragend', async () => {
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      const dataTransfer = dt();
      fireEvent.dragStart(skuldCard('Alpha'), { dataTransfer });
      expect(over('Mímir')).toBe(false);
      fireEvent.dragOver(column('Mímir'), { dataTransfer });
      expect(over('Mímir')).toBe(true);
      expect(column('Mímir').classList.contains('drop-ok')).toBe(true);
      fireEvent.dragOver(column('Eitri'), { dataTransfer });
      expect(over('Eitri')).toBe(false);
      fireEvent.dragLeave(column('Mímir'), { relatedTarget: document.body });
      expect(over('Mímir')).toBe(false);
      fireEvent.dragOver(column('Mímir'), { dataTransfer });
      fireEvent.dragEnd(skuldCard('Alpha'));
      expect(over('Mímir')).toBe(false);
      fireEvent.dragStart(skuldCard('Alpha'), { dataTransfer });
      fireEvent.dragOver(column('Mímir'), { dataTransfer });
      fireEvent.drop(column('Mímir'), { dataTransfer });
      expect(over('Mímir')).toBe(false);
    });
  });

  it('running and done tasks are not draggable; tasks link to their view', async () => {
    render(<UrdsWell />);
    const t1 = await screen.findByRole('link', { name: 'Task t1' });
    expect(t1.getAttribute('href')).toBe('#/task/t1');
    expect(t1.closest('li')!.getAttribute('draggable')).not.toBe('true');
    expect(screen.getByRole('link', { name: 'Task t3' }).closest('li')!.getAttribute('draggable')).not.toBe('true');
    expect(taskCard('t2').getAttribute('draggable')).toBe('true');
    expect(skuldCard('Alpha').getAttribute('draggable')).toBe('true');
  });

  describe('moving cards to the next agent', () => {
    const dt = () => {
      const data = new Map<string, string>();
      return { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? '', effectAllowed: '', dropEffect: '' };
    };
    const column = (name: string) => screen.getByRole('region', { name });
    const drag = (from: HTMLElement, to: HTMLElement) => {
      const dataTransfer = dt();
      fireEvent.dragStart(from, { dataTransfer });
      fireEvent.dragOver(to, { dataTransfer });
      fireEvent.drop(to, { dataTransfer });
    };
    const confirmBox = () => screen.getByRole('alertdialog', { name: 'Confirm move' });

    it('while dragging, only the columns that take the card light up', async () => {
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      fireEvent.dragStart(skuldCard('Alpha'), { dataTransfer: dt() });
      expect(column('Mímir').classList.contains('drop-ok')).toBe(true);
      expect(column('Eitri').classList.contains('drop-ok')).toBe(false);
      fireEvent.dragEnd(skuldCard('Alpha'));
      expect(column('Mímir').classList.contains('drop-ok')).toBe(false);
    });

    it('a backlog card dropped on Mímir is sent only after you confirm, and the board stays open', async () => {
      location.hash = '#/well';
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      drag(skuldCard('Alpha'), column('Mímir'));
      expect(within(confirmBox()).getByText('Send “Alpha” to Mímir? This starts a Mímir run on your Pro usage.')).toBeTruthy();
      expect(api.createTask).not.toHaveBeenCalled();
      fireEvent.click(within(confirmBox()).getByRole('button', { name: 'Start Mímir' }));
      await waitFor(() => expect(api.createTask).toHaveBeenCalledWith({ cardId: 'A' }));
      await waitFor(() => expect(api.board).toHaveBeenCalledTimes(2));
      expect(location.hash).toBe('#/well');
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('Cancel starts nothing', async () => {
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      drag(skuldCard('Alpha'), column('Mímir'));
      fireEvent.click(within(confirmBox()).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(api.createTask).not.toHaveBeenCalled();
    });

    it('a drop on a column that does not take the card does nothing', async () => {
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      drag(skuldCard('Alpha'), column('Eitri'));
      drag(taskCard('t2'), column('Forseti'));
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it("Mímir's proposal dropped on Eitri is handed off after you confirm", async () => {
      api.handoff.mockResolvedValue({ id: 't2' });
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      drag(taskCard('t2'), column('Eitri'));
      expect(within(confirmBox()).getByText('Hand “Task t2” to Eitri? This queues an Eitri run on your Pro usage.')).toBeTruthy();
      fireEvent.click(within(confirmBox()).getByRole('button', { name: 'Hand to Eitri' }));
      await waitFor(() => expect(api.handoff).toHaveBeenCalledWith('t2'));
    });

    it('a task waiting for you dropped on Mímir goes back to Mímir; a failure shows the error', async () => {
      api.board.mockResolvedValue(board({ verdandi: { items: [item('d1', 'forseti', { state: 'awaiting_decision', needsYou: true, hasRefined: true })] } }));
      api.decide.mockRejectedValue(new Error('409 not now'));
      render(<UrdsWell />);
      await screen.findByText('Task d1');
      drag(taskCard('d1'), column('Mímir'));
      fireEvent.click(within(confirmBox()).getByRole('button', { name: 'Send back to Mímir' }));
      await waitFor(() => expect(api.decide).toHaveBeenCalledWith('d1', 'mimir'));
      expect(await screen.findByText('409 not now')).toBeTruthy();
    });

    it('the confirm is a modal with a rune, a title and an action-named button for each kind of move', async () => {
      api.board.mockResolvedValue(board({ verdandi: { items: [
        item('h1', 'mimir', { state: 'refinement_review', needsYou: true, hasRefined: true }),
        item('d1', 'forseti', { state: 'awaiting_decision', needsYou: true, hasRefined: true }),
      ] } }));
      api.handoff.mockResolvedValue({});
      api.decide.mockResolvedValue({});
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      const cases: Array<[() => void, string, string, string, string]> = [
        [() => drag(skuldCard('Alpha'), column('Mímir')), 'Send to Mímir?', 'Start Mímir', 'ᚨ', 'Send “Alpha” to Mímir? This starts a Mímir run on your Pro usage.'],
        [() => drag(taskCard('h1'), column('Eitri')), 'Hand to Eitri?', 'Hand to Eitri', 'ᚲ', 'Hand “Task h1” to Eitri? This queues an Eitri run on your Pro usage.'],
        [() => drag(taskCard('d1'), column('Mímir')), 'Send back to Mímir?', 'Send back to Mímir', 'ᚨ', 'Send “Task d1” back to Mímir? This starts a Mímir run on your Pro usage.'],
        [() => drag(taskCard('d1'), column('Eitri')), 'Send to Eitri?', 'Send to Eitri', 'ᚲ', 'Send “Task d1” to Eitri? This queues an Eitri run on your Pro usage.'],
      ];
      for (const [go, title, cta, rune, body] of cases) {
        go();
        const box = within(confirmBox());
        expect(confirmBox().getAttribute('aria-modal')).toBe('true');
        expect(confirmBox().closest('.modal-backdrop')).toBeTruthy();
        expect(box.getByRole('heading', { name: title })).toBeTruthy();
        expect(box.getByText(rune).getAttribute('aria-hidden')).toBe('true');
        expect(box.getByText(body)).toBeTruthy();
        expect(box.getByRole('button', { name: cta }).textContent).toBe(cta);
        expect(box.queryByRole('button', { name: 'Confirm' })).toBeNull();
        fireEvent.click(box.getByRole('button', { name: 'Cancel' }));
      }
      expect(api.createTask).not.toHaveBeenCalled();
      expect(api.handoff).not.toHaveBeenCalled();
      expect(api.decide).not.toHaveBeenCalled();
    });

    it('the confirm focuses its primary button, closes on Escape without calling the API, and keeps Tab inside', async () => {
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      drag(skuldCard('Alpha'), column('Mímir'));
      const box = within(confirmBox());
      const primary = box.getByRole('button', { name: 'Start Mímir' });
      const cancel = box.getByRole('button', { name: 'Cancel' });
      expect(document.activeElement).toBe(primary);
      // Cancel comes first, the primary button last: Tab from the last wraps to the first.
      fireEvent.keyDown(primary, { key: 'Tab' });
      expect(document.activeElement).toBe(cancel);
      cancel.focus();
      fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
      expect(document.activeElement).toBe(primary);
      fireEvent.keyDown(confirmBox(), { key: 'Escape' });
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(api.createTask).not.toHaveBeenCalled();
    });

    it('Alt+ArrowRight and Alt+ArrowLeft move to the nearest column that takes the card', async () => {
      api.board.mockResolvedValue(board({ verdandi: { items: [item('d1', 'forseti', { state: 'awaiting_decision', needsYou: true, hasRefined: true })] } }));
      render(<UrdsWell />);
      await screen.findByText('Alpha');
      fireEvent.keyDown(skuldCard('Alpha'), { key: 'ArrowRight', altKey: true });
      expect(within(confirmBox()).getByText(/Send “Alpha” to Mímir\?/)).toBeTruthy();
      fireEvent.click(within(confirmBox()).getByRole('button', { name: 'Cancel' }));
      fireEvent.keyDown(taskCard('d1'), { key: 'ArrowLeft', altKey: true });
      expect(within(confirmBox()).getByText(/Send “Task d1” to Eitri\?/)).toBeTruthy();
    });
  });

  describe('the queue', () => {
    const queued = (id: string, queuePosition: number) => item(id, 'queued', { state: 'queued', hasRefined: true, queuePosition });
    beforeEach(() => {
      api.board.mockResolvedValue(board({ verdandi: { items: [queued('q2', 1), queued('q1', 0)] } }));
      // The whole queue, across repos: the board may show only some of it.
      api.queue.mockResolvedValue([{ id: 'q1' }, { id: 'qx' }, { id: 'q2' }]);
      api.reorder.mockResolvedValue([]);
    });

    it('shows Queued in run order', async () => {
      render(<UrdsWell />);
      await screen.findByText('Task q1');
      const names = within(screen.getByRole('region', { name: 'Queued' })).getAllByRole('link').map((a) => a.textContent);
      expect(names).toEqual(['Task q1', 'Task q2']);
    });

    it('dropping a queued task on another reorders the whole queue, without a confirm', async () => {
      render(<UrdsWell />);
      await screen.findByText('Task q1');
      const dataTransfer = { setData: () => {}, getData: () => '', effectAllowed: '', dropEffect: '' };
      stubRect(taskCard('q1'));
      fireEvent.dragStart(taskCard('q2'), { dataTransfer });
      fireEvent.dragOver(taskCard('q1'), { dataTransfer, clientY: 105 });
      fireEvent.drop(taskCard('q1'), { dataTransfer, clientY: 105 });
      await waitFor(() => expect(api.reorder).toHaveBeenCalledWith(['q2', 'q1', 'qx']));
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('Alt+ArrowDown moves a queued task one place later', async () => {
      render(<UrdsWell />);
      await screen.findByText('Task q1');
      fireEvent.keyDown(taskCard('q1'), { key: 'ArrowDown', altKey: true });
      await waitFor(() => expect(api.reorder).toHaveBeenCalledWith(['qx', 'q1', 'q2']));
    });
  });

  it("Urd's done tasks are compact chips that link to the task", async () => {
    render(<UrdsWell />);
    const link = await screen.findByRole('link', { name: 'Task t3' });
    expect(link.getAttribute('href')).toBe('#/task/t3');
    const chip = link.closest('li')!;
    expect(chip.classList.contains('done-chip')).toBe(true);
    expect(chip.parentElement!.classList.contains('done-chips')).toBe(true);
    expect(within(chip).getByText('o/r')).toBeTruthy();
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
