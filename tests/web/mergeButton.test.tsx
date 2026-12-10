// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ mergePreview: vi.fn(), merge: vi.fn(), fixMerge: vi.fn() }));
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
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Confirm merge' }));
  });

  it('merges only on Confirm, then reports the merge', async () => {
    const onMerged = await open(preview());
    fireEvent.click(screen.getByRole('button', { name: 'Confirm merge' }));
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

  it('Escape closes the panel without a merge request', async () => {
    await open(preview());
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.merge).not.toHaveBeenCalled();
  });

  describe('modal dialog', () => {
    it('is a modal alertdialog named by its heading, with the title, base ← head and a read-only method', async () => {
      await open(preview());
      const dialog = screen.getByRole('alertdialog', { name: 'Merge PR #12?' });
      expect(dialog.getAttribute('aria-modal')).toBe('true');
      expect(dialog.textContent).toContain('Add verbose flag');
      expect(dialog.textContent).toContain('main ← heimdall/3-add-verbose-flag');
      expect(dialog.textContent).toContain('squash');
      expect(dialog.querySelector('input')).toBeNull();
      expect(document.querySelector('.modal-backdrop')!.contains(dialog)).toBe(true);
    });

    it('is called "Merge this PR?" without a PR number', async () => {
      await open(preview({ prNumber: undefined, url: undefined }));
      expect(screen.getByRole('alertdialog', { name: 'Merge this PR?' })).toBeTruthy();
    });

    it('focuses Confirm merge on open when ok, otherwise Cancel', async () => {
      await open(preview());
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Confirm merge' }));
      cleanup();
      await open(preview({ ok: false, reason: 'conflicts' }));
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    });

    it('a refusal shows only Cancel and the reason in a danger box', async () => {
      await open(preview({ ok: false, reason: 'conflicts' }));
      expect(screen.getByText('conflicts').className).toContain('danger');
      expect(screen.getAllByRole('button').filter((b) => b.closest('[role=alertdialog]')).map((b) => b.textContent)).toEqual(['Cancel']);
    });

    it('shows the unstable-checks warning in a warning box', async () => {
      await open(preview({ mergeableState: 'unstable' }));
      expect(screen.getByRole('alert').className).toContain('warning');
    });

    it('Escape closes it without a merge and returns focus to Merge', async () => {
      await open(preview());
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(api.merge).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Merge' }));
    });

    it('Cancel returns focus to Merge', async () => {
      await open(preview());
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Merge' }));
    });

    it('a click on the backdrop closes it without a merge and returns focus to Merge', async () => {
      await open(preview());
      fireEvent.click(document.querySelector('.modal-backdrop')!);
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(api.merge).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Merge' }));
    });

    it('a click inside the dialog does not close it', async () => {
      await open(preview());
      fireEvent.click(screen.getByRole('alertdialog'));
      expect(screen.getByRole('alertdialog')).toBeTruthy();
    });

    it('Tab and Shift+Tab stay inside the dialog', async () => {
      await open(preview());
      const confirm = screen.getByRole('button', { name: 'Confirm merge' });
      const link = screen.getByRole('link', { name: 'PR #12' });
      confirm.focus();
      fireEvent.keyDown(confirm, { key: 'Tab' });
      expect(document.activeElement).toBe(link);
      fireEvent.keyDown(link, { key: 'Tab', shiftKey: true });
      expect(document.activeElement).toBe(confirm);
      (document.body as HTMLElement).focus();
      fireEvent.keyDown(document.body, { key: 'Tab' });
      expect(screen.getByRole('alertdialog').contains(document.activeElement)).toBe(true);
    });
  });

  it('warns when the mergeable state is unstable', async () => {
    await open(preview({ mergeableState: 'unstable' }));
    expect(screen.getByRole('alertdialog').textContent).toMatch(/some non-required checks are failing or pending/);
    expect(screen.getByRole('button', { name: 'Confirm merge' })).toBeTruthy();
  });

  it('a refused preview shows the reason and no Confirm button', async () => {
    await open(preview({ ok: false, reason: "The PR's head moved since Forseti's review", mergeableState: 'blocked' }));
    expect(screen.getByRole('alertdialog').textContent).toContain("The PR's head moved since Forseti's review");
    expect(screen.queryByRole('button', { name: 'Confirm merge' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.merge).not.toHaveBeenCalled();
  });

  it('a refusal at merge time is shown and the task is not reported merged', async () => {
    const onMerged = await open(preview());
    api.merge.mockRejectedValue(new Error('GitHub is still checking mergeability; try again'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm merge' }));
    await screen.findByText(/still checking mergeability/);
    expect(onMerged).not.toHaveBeenCalled();
  });

  describe('Send back to fix', () => {
    const buttons = () => screen.getAllByRole('button').filter((b) => b.closest('[role=alertdialog]')).map((b) => b.textContent);
    const failing = [
      { name: 'build', conclusion: 'failure', detailsUrl: 'https://ci.example/build/1' },
      { name: 'ci/legacy', conclusion: 'error' },
    ];

    it('is not shown when the PR is not fixable (also when the fields are missing)', async () => {
      await open(preview({ ok: false, reason: 'A required approval is missing', mergeableState: 'blocked', fixable: false, failingChecks: [] }));
      expect(screen.queryByRole('button', { name: 'Send back to fix' })).toBeNull();
      expect(buttons()).toEqual(['Cancel']);
      cleanup();
      await open(preview());
      expect(screen.queryByRole('button', { name: 'Send back to fix' })).toBeNull();
      expect(buttons()).toEqual(['Cancel', 'Confirm merge']);
      expect(screen.getByRole('alertdialog').querySelector('.merge-fix')).toBeNull();
    });

    it('a conflicting PR lists the conflict and offers the button next to Cancel; no Confirm merge', async () => {
      await open(preview({ ok: false, reason: 'The PR has merge conflicts with main; resolve them first', mergeableState: 'dirty', fixable: true, failingChecks: [] }));
      const dialog = screen.getByRole('alertdialog');
      expect(dialog.textContent).toContain('The branch conflicts with main');
      expect(buttons()).toEqual(['Cancel', 'Send back to fix']);
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    });

    it('a PR that is behind says so', async () => {
      await open(preview({ ok: false, reason: 'behind', mergeableState: 'behind', fixable: true, failingChecks: [] }));
      expect(screen.getByRole('alertdialog').textContent).toContain('The branch is behind main');
      expect(screen.queryByRole('button', { name: 'Send back to fix' })).toBeTruthy();
    });

    it('lists the failing checks, linking those with a details URL', async () => {
      await open(preview({ ok: false, reason: 'blocked by a required check', mergeableState: 'blocked', fixable: true, failingChecks: failing }));
      expect(screen.getByRole('link', { name: 'build' }).getAttribute('href')).toBe('https://ci.example/build/1');
      expect(screen.getByText('ci/legacy').closest('a')).toBeNull();
      expect(screen.getByRole('alertdialog').textContent).toContain('(failure)');
      expect(screen.getByRole('alertdialog').textContent).toContain('(error)');
      expect(buttons()).toEqual(['Cancel', 'Send back to fix']);
    });

    it('an unstable PR with failing non-required checks offers both Confirm merge and Send back to fix', async () => {
      await open(preview({ mergeableState: 'unstable', fixable: true, failingChecks: failing }));
      expect(buttons()).toEqual(['Cancel', 'Send back to fix', 'Confirm merge']);
      expect(screen.getByRole('link', { name: 'build' })).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Confirm merge' }));
    });

    it('pressing it calls the fix endpoint only (no merge), closes the dialog and refreshes the parent', async () => {
      const refresh = await open(preview({ ok: false, reason: 'conflicts', mergeableState: 'dirty', fixable: true, failingChecks: failing }));
      api.fixMerge.mockResolvedValue({});
      fireEvent.click(screen.getByRole('button', { name: 'Send back to fix' }));
      await waitFor(() => expect(api.fixMerge).toHaveBeenCalledWith('t1'));
      await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(api.merge).not.toHaveBeenCalled();
    });

    it('Cancel sends nothing', async () => {
      const refresh = await open(preview({ ok: false, reason: 'conflicts', mergeableState: 'dirty', fixable: true, failingChecks: [] }));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(api.fixMerge).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
    });

    it('an error is shown in the dialog\'s error notice, the dialog stays open and the parent is not refreshed', async () => {
      const refresh = await open(preview({ ok: false, reason: 'conflicts', mergeableState: 'dirty', fixable: true, failingChecks: [] }));
      api.fixMerge.mockRejectedValue(new Error('The PR\'s head moved since Forseti\'s review'));
      fireEvent.click(screen.getByRole('button', { name: 'Send back to fix' }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('head moved');
      expect(alert.className).toContain('danger');
      expect(screen.getByRole('alertdialog')).toBeTruthy();
      expect(refresh).not.toHaveBeenCalled();
    });

    it('shows that the checks could not be read, without a fix button when nothing else is fixable', async () => {
      await open(preview({ ok: false, reason: 'blocked', mergeableState: 'blocked', fixable: false, failingChecks: [], checksError: 'The checks on abc1234 could not be read (403): forbidden' }));
      expect(screen.getByRole('alertdialog').textContent).toContain('could not be read (403)');
      expect(screen.queryByRole('button', { name: 'Send back to fix' })).toBeNull();
    });
  });

  it('a failed preview request shows the error and no panel', async () => {
    api.mergePreview.mockRejectedValue(new Error('unknown task t1'));
    render(<MergeButton taskId="t1" onMerged={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    await screen.findByText('unknown task t1');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
