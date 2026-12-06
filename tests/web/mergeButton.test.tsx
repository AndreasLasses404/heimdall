// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ mergePreview: vi.fn(), merge: vi.fn() }));
vi.mock('../../web/src/api.ts', () => ({ api }));
const { MergeButton } = await import('../../web/src/components/MergeButton.tsx');

const preview = (extra: Record<string, unknown> = {}) => ({
  ok: true, prNumber: 12, url: 'https://github.com/o/r/pull/12', title: 'Add verbose flag', base: 'main',
  head: 'heimdall/3-add-verbose-flag', method: 'squash', mergeableState: 'clean', ...extra,
});

describe('MergeButton', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  const open = async (p: unknown, onMerged = vi.fn()) => {
    api.mergePreview.mockResolvedValue(p);
    api.merge.mockResolvedValue({});
    render(<MergeButton taskId="t1" onMerged={onMerged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    await screen.findByRole('alertdialog');
    return onMerged;
  };

  it('pressing Merge only fetches the preview and shows the PR, title, base and method', async () => {
    await open(preview());
    expect(api.mergePreview).toHaveBeenCalledWith('t1');
    expect(api.merge).not.toHaveBeenCalled();
    const dialog = screen.getByRole('alertdialog');
    const link = screen.getByRole('link', { name: 'PR #12' });
    expect(link.getAttribute('href')).toBe('https://github.com/o/r/pull/12');
    expect(dialog.textContent).toContain('Add verbose flag');
    expect(dialog.textContent).toContain('main');
    expect(dialog.textContent).toContain('squash');
    expect(dialog.textContent).not.toMatch(/non-required checks/);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Confirm' }));
  });

  it('merges only on Confirm, then reports the merge', async () => {
    const onMerged = await open(preview());
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.merge).toHaveBeenCalledWith('t1'));
    await waitFor(() => expect(onMerged).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('Cancel closes the panel without a merge request', async () => {
    const onMerged = await open(preview());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.merge).not.toHaveBeenCalled();
    expect(onMerged).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Merge' })).toBeTruthy();
  });

  it('the confirm panel is a modal over a backdrop: focus stays inside and comes back to Merge', async () => {
    await open(preview());
    const dialog = screen.getByRole('alertdialog', { name: 'Merge PR #12?' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.closest('.modal-backdrop')).toBeTruthy();
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    // The PR link is first and Confirm last: Tab from Confirm wraps to the link and Shift+Tab goes back.
    const prLink = screen.getByRole('link', { name: 'PR #12' });
    fireEvent.keyDown(confirm, { key: 'Tab' });
    expect(document.activeElement).toBe(prLink);
    fireEvent.keyDown(prLink, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(confirm);
    const merge = screen.getByRole('button', { name: 'Merge' });
    fireEvent.click(cancel);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Merge' })).toBe(merge);
  });

  it('Escape closes the panel without a merge request', async () => {
    await open(preview());
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.merge).not.toHaveBeenCalled();
  });

  it('warns when the mergeable state is unstable', async () => {
    await open(preview({ mergeableState: 'unstable' }));
    expect(screen.getByRole('alertdialog').textContent).toMatch(/some non-required checks are failing or pending/);
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
  });

  it('a refused preview shows the reason and no Confirm button', async () => {
    await open(preview({ ok: false, reason: "The PR's head moved since Forseti's review", mergeableState: 'blocked' }));
    expect(screen.getByRole('alertdialog').textContent).toContain("The PR's head moved since Forseti's review");
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.merge).not.toHaveBeenCalled();
  });

  it('a refusal at merge time is shown and the task is not reported merged', async () => {
    const onMerged = await open(preview());
    api.merge.mockRejectedValue(new Error('GitHub is still checking mergeability; try again'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await screen.findByText(/still checking mergeability/);
    expect(onMerged).not.toHaveBeenCalled();
  });

  it('a failed preview request shows the error and no panel', async () => {
    api.mergePreview.mockRejectedValue(new Error('unknown task t1'));
    render(<MergeButton taskId="t1" onMerged={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    await screen.findByText('unknown task t1');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('is a modal labelled by its heading, with a decorative rune, branches line, read-only method and a passive backdrop', async () => {
    await open(preview());
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const heading = screen.getByRole('heading', { name: 'Merge PR #12?' });
    expect(dialog.getAttribute('aria-labelledby')).toBe(heading.id);
    expect(heading.parentElement!.querySelector('[aria-hidden=true]')!.textContent).toBe('ᛞ');
    expect(dialog.querySelector('.merge-dialog-title')!.textContent).toBe('Add verbose flag');
    expect(dialog.querySelector('.merge-dialog-branches')!.textContent).toBe('main ← heimdall/3-add-verbose-flag');
    expect(dialog.textContent).toContain('Merge method: squash');
    expect(dialog.querySelector('input')).toBeNull();
    fireEvent.click(dialog.parentElement!);
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(api.merge).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.merge).toHaveBeenCalledWith('t1'));
  });

  it('uses a generic heading without a PR number, and shows warnings and blocks in their own boxes', async () => {
    await open(preview({ prNumber: undefined, mergeableState: 'unstable' }));
    expect(screen.getByRole('heading', { name: 'Merge PR?' })).toBeTruthy();
    expect(document.querySelector('.merge-dialog-warn')!.textContent).toMatch(/some non-required checks are failing or pending/);
    cleanup();
    await open(preview({ ok: false, reason: 'Conflicts with main' }));
    expect(document.querySelector('.merge-dialog-error')!.textContent).toBe('Conflicts with main');
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
  });
});
