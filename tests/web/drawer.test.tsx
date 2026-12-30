// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { mkTask } from './helpers.ts';
import type { StreamEvent } from '../../src/tasks/taskStore.ts';

const api = vi.hoisted(() => ({ taskPage: vi.fn(), dialogue: vi.fn() }));
const ws = vi.hoisted(() => ({ handler: undefined as undefined | ((ev: StreamEvent) => void) }));
vi.mock('../../web/src/api.ts', () => ({ api }));
vi.mock('../../web/src/ws.ts', async (orig) => ({
  ...(await orig<typeof import('../../web/src/ws.ts')>()),
  useEventStream: (h: (ev: StreamEvent) => void) => { ws.handler = h; },
}));
vi.mock('../../web/src/views/Home.tsx', () => ({ Home: () => <p>home view</p> }));
vi.mock('../../web/src/views/Eitri.tsx', () => ({ Eitri: () => <p>eitri view</p> }));
vi.mock('../../web/src/views/Forseti.tsx', () => ({ Forseti: () => <p>forseti view</p> }));
vi.mock('../../web/src/views/TaskView.tsx', () => ({ TaskView: () => <p>task view</p> }));
vi.mock('../../web/src/views/NewTask.tsx', () => ({ NewTask: () => <p>mimir view</p> }));
vi.mock('../../web/src/views/Settings.tsx', () => ({ Settings: () => <p>settings view</p> }));
const { App } = await import('../../web/src/App.tsx');
const { defaultTaskId } = await import('../../web/src/components/CouncilDrawer.tsx');

const toggle = () => screen.getByRole('button', { name: 'Council' });
const entries = [
  { ts: new Date().toISOString(), from: 'mimir', to: 'eitri', kind: 'handoff', title: 'Brief for Eitri', body: 'Do the login', items: ['form works'] },
  { ts: new Date().toISOString(), from: 'forseti', to: 'eitri', kind: 'forseti_verdict', title: 'Verdict: fix', tone: 'warn' },
  { ts: new Date().toISOString(), from: 'owner', kind: 'x', title: 'Hello' },
];

describe('Council drawer', () => {
  beforeEach(() => {
    localStorage.clear();
    api.taskPage.mockResolvedValue({ items: [] });
    api.dialogue.mockResolvedValue([]);
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); location.hash = ''; localStorage.clear(); });

  it('starts closed, opens with the toggle, moves focus in and wires aria', async () => {
    render(<App />);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(api.taskPage).not.toHaveBeenCalled();
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(toggle().getAttribute('aria-controls')).toBe(document.querySelector('aside')!.id);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close council' }));
    expect(await screen.findByText('No exchanges yet.')).toBeTruthy();
  });

  it('is headed The Council with a hidden rune and says it follows the task on a task route', async () => {
    location.hash = '#/task/t1';
    api.taskPage.mockResolvedValue({ items: [mkTask('t1')] });
    render(<App />);
    fireEvent.click(toggle());
    const drawer = screen.getByRole('complementary', { name: 'Council', hidden: true });
    expect(drawer.querySelector('h2')!.textContent).toBe('The Council');
    expect(drawer.querySelector('.drawer-rune')!.getAttribute('aria-hidden')).toBe('true');
    expect(await screen.findByText('Following this task · newest first')).toBeTruthy();
  });

  it('Esc closes it and returns focus to the toggle', () => {
    render(<App />);
    fireEvent.click(toggle());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle());
  });

  it('the close button closes it', () => {
    render(<App />);
    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole('button', { name: 'Close council' }));
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('is non-modal: no backdrop blocks the page while open', () => {
    render(<App />);
    fireEvent.click(toggle());
    expect(screen.queryByTestId('drawer-backdrop')).toBeNull();
  });

  it('remembers open state across reloads without stealing focus', () => {
    const first = render(<App />);
    fireEvent.click(toggle());
    expect(localStorage.getItem('heimdall.council.open')).toBe('1');
    first.unmount();
    render(<App />);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Close council' }));
    fireEvent.click(toggle());
    expect(localStorage.getItem('heimdall.council.open')).toBe('0');
  });

  it('on a task route shows that task, with no selector', async () => {
    location.hash = '#/task/t2';
    api.taskPage.mockResolvedValue({ items: [mkTask('t1'), mkTask('t2', { issueNumber: 9 })] });
    api.dialogue.mockResolvedValue(entries);
    render(<App />);
    fireEvent.click(toggle());
    await waitFor(() => expect(api.dialogue).toHaveBeenCalledWith('t2'));
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(await screen.findByText('o/r#9')).toBeTruthy();
  });

  it('elsewhere offers a task selector, defaulting to the latest unfinished task, and switches', async () => {
    api.taskPage.mockResolvedValue({ items: [
      mkTask('done', { state: 'merged', createdAt: '2026-03-01T00:00:00Z', updatedAt: '2026-03-01T00:00:00Z', issueNumber: 3 }),
      mkTask('mid', { state: 'building', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-02-01T00:00:00Z', issueNumber: 2 }),
      mkTask('stale', { state: 'queued', createdAt: '2026-01-02T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', issueNumber: 1 }),
    ] });
    render(<App />);
    fireEvent.click(toggle());
    const select = (await screen.findByRole('combobox', { name: 'Task' })) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe('mid'));
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['done', 'stale', 'mid']);
    fireEvent.change(select, { target: { value: 'stale' } });
    await waitFor(() => expect(api.dialogue).toHaveBeenLastCalledWith('stale'));
  });

  it('defaultTaskId falls back to the newest task when all are finished', () => {
    expect(defaultTaskId([
      mkTask('a', { state: 'merged', createdAt: '2026-01-01T00:00:00Z' }),
      mkTask('b', { state: 'discarded', createdAt: '2026-02-01T00:00:00Z' }),
    ])).toBe('b');
    expect(defaultTaskId([])).toBeUndefined();
  });

  it('renders each exchange as From → To with title, body, items and tone', async () => {
    location.hash = '#/task/t1';
    api.taskPage.mockResolvedValue({ items: [mkTask('t1')] });
    api.dialogue.mockResolvedValue(entries);
    render(<App />);
    fireEvent.click(toggle());
    const rows = await screen.findAllByRole('listitem').then(() => document.querySelectorAll('.exchange'));
    expect(rows).toHaveLength(3);
    // The API returns oldest first; the drawer shows newest first.
    const head = rows[2]!.querySelector('.exchange-head')!;
    expect(head.querySelector('[aria-hidden=true]')!.textContent).toBe('→');
    expect(head.querySelector('.sr-only')!.textContent).toBe('to');
    expect(head.querySelector('[aria-label]')).toBeNull();
    expect(rows[2]!.querySelector('.agent-mimir')).toBeTruthy();
    expect(rows[2]!.textContent).toContain('Brief for Eitri');
    expect(rows[2]!.textContent).toContain('Do the login');
    expect(rows[2]!.textContent).toContain('form works');
    expect(rows[1]!.className).toContain('tone-warn');
    expect(rows[0]!.querySelector('.exchange-head')!.textContent).toMatch(/^You/);
    // The sender's rune sits outside the head, hidden from assistive tech.
    const icon = rows[2]!.querySelector('.exchange-icon')!;
    expect(icon.getAttribute('aria-hidden')).toBe('true');
    expect(icon.textContent).toBe('ᚨ');
    expect(head.contains(icon)).toBe(false);
    expect(rows[1]!.querySelector('.exchange-icon')!.textContent).toBe('ᛏ');
    expect(rows[0]!.querySelector('.exchange-icon')!.textContent).toBe('ᛗ');
  });

  it('lists exchanges newest first without mutating the entries', async () => {
    location.hash = '#/task/t1';
    api.taskPage.mockResolvedValue({ items: [mkTask('t1')] });
    const fetched = [...entries];
    api.dialogue.mockResolvedValue(fetched);
    render(<App />);
    fireEvent.click(toggle());
    const rows = await screen.findAllByRole('listitem').then(() => document.querySelectorAll('.exchange'));
    expect(rows[0]!.textContent).toContain(fetched[fetched.length - 1]!.title);
    expect(rows[rows.length - 1]!.textContent).toContain(fetched[0]!.title);
    expect(fetched.map((e) => e.title)).toEqual(entries.map((e) => e.title));
  });

  it('ignores a slow response for the previous task and clears old entries on switch', async () => {
    api.taskPage.mockResolvedValue({ items: [
      mkTask('a', { state: 'building', updatedAt: '2026-02-01T00:00:00Z', issueNumber: 1 }),
      mkTask('b', { state: 'building', updatedAt: '2026-01-01T00:00:00Z', issueNumber: 2 }),
    ] });
    let resolveA!: (v: unknown) => void;
    api.dialogue.mockImplementation((id: string) =>
      id === 'a' ? new Promise((r) => { resolveA = r; }) : Promise.resolve([{ ts: new Date().toISOString(), from: 'owner', kind: 'x', title: 'B entry' }]));
    render(<App />);
    fireEvent.click(toggle());
    const select = (await screen.findByRole('combobox', { name: 'Task' })) as HTMLSelectElement;
    await waitFor(() => expect(api.dialogue).toHaveBeenCalledWith('a'));
    fireEvent.change(select, { target: { value: 'b' } });
    expect(await screen.findByText('B entry')).toBeTruthy();
    resolveA([{ ts: new Date().toISOString(), from: 'owner', kind: 'x', title: 'A entry' }]);
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByText('A entry')).toBeNull();
    expect(screen.getByText('B entry')).toBeTruthy();
    // switching back never shows b's entries while a is still loading
    api.dialogue.mockImplementation(() => new Promise(() => {}));
    fireEvent.change(select, { target: { value: 'a' } });
    expect(screen.queryByText('B entry')).toBeNull();
  });

  it('reloads when that task changes state, ignoring other tasks', async () => {
    location.hash = '#/task/t1';
    api.taskPage.mockResolvedValue({ items: [mkTask('t1')] });
    render(<App />);
    fireEvent.click(toggle());
    await waitFor(() => expect(api.dialogue).toHaveBeenCalledTimes(1));
    const state = (taskId: string): StreamEvent => ({ taskId, runId: 'r', agent: 'heimdall', seq: 1, ts: 'x', kind: 'state', payload: {} });
    ws.handler!(state('other'));
    ws.handler!(state('t1'));
    await waitFor(() => expect(api.dialogue).toHaveBeenCalledTimes(2));
  });
});
