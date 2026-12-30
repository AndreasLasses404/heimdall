// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import type { Settings as S } from '../../web/src/api.ts';

const api = vi.hoisted(() => ({ settings: vi.fn(), repos: vi.fn(), saveSettings: vi.fn() }));
vi.mock('../../web/src/api.ts', () => ({ api }));
const { Settings } = await import('../../web/src/views/Settings.tsx');

const cfg: S = {
  port: 4321, auth: 'subscription',
  agents: {
    mimir: { model: 'm', effort: 'high', maxTurns: 30 },
    eitri: { model: 'm', effort: 'high', maxTurns: 200 },
    forseti: { model: 'm', effort: 'high', maxTurns: 60 },
  },
  network: { defaultAllowedDomains: [], perRepo: {} },
};

describe('Settings', () => {
  beforeEach(() => {
    api.settings.mockResolvedValue(cfg);
    api.repos.mockResolvedValue(['o/r', 'o/s']);
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('tells the owner to restart after a token change', async () => {
    api.saveSettings.mockResolvedValue({ ...cfg, restartRequired: true });
    render(<Settings />);
    fireEvent.change(await screen.findByPlaceholderText('leave blank to keep current'), { target: { value: 'ghp_new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    const status = await screen.findByRole('status');
    await within(status).findByText('Saved — restart Heimdall to use the new token.');
    expect(status.className).toContain('save-msg-restart');
    expect(api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ githubToken: 'ghp_new' }));
  });

  it('says just Saved when no restart is needed', async () => {
    api.saveSettings.mockResolvedValue({ ...cfg, restartRequired: false });
    render(<Settings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });
  it('shows the auth mode and saves a switch to API key', async () => {
    api.saveSettings.mockResolvedValue({ ...cfg, auth: 'apiKey', restartRequired: false });
    render(<Settings />);
    const select = await screen.findByLabelText(/Agent authentication/);
    expect((select as HTMLSelectElement).value).toBe('subscription');
    fireEvent.change(select, { target: { value: 'apiKey' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ auth: 'apiKey' }));
    expect(api.saveSettings.mock.calls[0]![0]).not.toHaveProperty('anthropicApiKey');
  });

  describe('repos come from the GitHub token', () => {
    it('lists the token repos read-only, with no checkboxes to save', async () => {
      render(<Settings />);
      const group = await screen.findByRole('group', { name: 'Repos' });
      expect(await within(group).findByText('o/r')).toBeTruthy();
      expect(within(group).getByText('o/s')).toBeTruthy();
      expect(within(group).queryByRole('checkbox')).toBeNull();
      expect(within(group).queryByRole('textbox')).toBeNull();
    });

    it('Refresh asks GitHub again and shows a repo just added to the token', async () => {
      render(<Settings />);
      const group = await screen.findByRole('group', { name: 'Repos' });
      await within(group).findByText('o/r');
      api.repos.mockResolvedValueOnce(['o/new', 'o/r', 'o/s']);
      fireEvent.click(within(group).getByRole('button', { name: 'Refresh' }));
      expect(await within(group).findByText('o/new')).toBeTruthy();
      expect(api.repos).toHaveBeenLastCalledWith({ fresh: true });
    });

    it('a failed refresh shows the error and keeps the list', async () => {
      render(<Settings />);
      const group = await screen.findByRole('group', { name: 'Repos' });
      await within(group).findByText('o/r');
      api.repos.mockRejectedValueOnce(new Error('could not list the GitHub token\'s repos: down'));
      fireEvent.click(within(group).getByRole('button', { name: 'Refresh' }));
      expect(await within(group).findByText(/could not list/)).toBeTruthy();
      expect(within(group).getByText('o/r')).toBeTruthy();
    });

    it('offers a per-repo network list for every token repo, and saving sends no repos list', async () => {
      api.saveSettings.mockResolvedValue({ ...cfg, restartRequired: false });
      render(<Settings />);
      expect(await screen.findByLabelText('o/s')).toBeTruthy();
      fireEvent.change(screen.getByLabelText('o/s'), { target: { value: 'example.com' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
      await screen.findByText('Saved.');
      const body = api.saveSettings.mock.calls[0]![0];
      expect(body).not.toHaveProperty('repos');
      expect(body.network.perRepo).toEqual({ 'o/s': ['example.com'] });
    });
  });

  describe('explains every setting', () => {
    const help = (control: HTMLElement) => {
      const id = control.getAttribute('aria-describedby');
      return id ? document.getElementById(id)?.textContent ?? '' : '';
    };

    it('gives each top-level setting a title and a short description', async () => {
      render(<Settings />);
      await screen.findByLabelText('Agent authentication');
      for (const title of ['Agent authentication', 'GitHub token', 'Default allowed domains']) {
        expect(help(screen.getByLabelText(title)), title).not.toBe('');
      }
      expect(help(screen.getByLabelText('Agent authentication'))).toMatch(/no extra charges/);
      // No dollar caps: the usage window is the only limit.
      expect(screen.queryByLabelText('Per day')).toBeNull();
      expect(screen.queryByRole('group', { name: /Budgets/ })).toBeNull();
      // Section-level settings carry their description too.
      expect(screen.getByRole('group', { name: 'Repos' }).getAttribute('aria-describedby')).toBeTruthy();
      expect(help(screen.getByRole('group', { name: 'Repos' }))).toMatch(/token/);
    });

    it('groups each agent under its name and job, with titled fields in one compact row and no descriptions', async () => {
      render(<Settings />);
      const eitri = await screen.findByRole('group', { name: 'Eitri — Writes the code' });
      for (const title of ['Model', 'Effort', 'Max turns']) expect(help(within(eitri).getByLabelText(title)), title).toBe('');
      expect((within(eitri).getByLabelText('Max turns') as HTMLInputElement).value).toBe('200');
      expect(eitri.querySelector('.agent-fields')?.children).toHaveLength(3);
      expect(screen.getByRole('group', { name: 'Mímir — Refines tasks' })).toBeTruthy();
      expect(screen.getByRole('group', { name: 'Forseti — Reviews PRs' })).toBeTruthy();
    });

    it('picks the model from a dropdown, keeping a configured model that is not in the list', async () => {
      api.settings.mockResolvedValue({ ...cfg, agents: { ...cfg.agents, eitri: { ...cfg.agents.eitri, model: 'claude-sonnet-5-5' } } });
      api.saveSettings.mockResolvedValue({ ...cfg, restartRequired: false });
      render(<Settings />);
      const eitri = await screen.findByRole('group', { name: 'Eitri — Writes the code' });
      const model = within(eitri).getByLabelText('Model') as HTMLSelectElement;
      expect(model.tagName).toBe('SELECT');
      expect(model.value).toBe('claude-sonnet-5-5');
      expect([...model.options].map((o) => o.value)).toEqual(expect.arrayContaining(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']));
      // Mímir's configured model 'm' is unknown: it stays selectable so saving doesn't silently change it.
      const mimir = within(screen.getByRole('group', { name: 'Mímir — Refines tasks' })).getByLabelText('Model') as HTMLSelectElement;
      expect(mimir.value).toBe('m');
      fireEvent.change(model, { target: { value: 'claude-opus-5-5' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
      await screen.findByText('Saved.');
      expect(api.saveSettings.mock.calls[0]![0].agents).toMatchObject({ eitri: { model: 'claude-opus-5-5' }, mimir: { model: 'm' } });
    });

    it('still saves an edited agent setting', async () => {
      api.saveSettings.mockResolvedValue({ ...cfg, restartRequired: false });
      render(<Settings />);
      const eitri = await screen.findByRole('group', { name: 'Eitri — Writes the code' });
      fireEvent.change(within(eitri).getByLabelText('Max turns'), { target: { value: '150' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
      await screen.findByText('Saved.');
      expect(api.saveSettings.mock.calls[0]![0].agents.eitri.maxTurns).toBe(150);
    });
  });

  it('has an h1 beside a decorative rune tile, and the repos as chips', async () => {
    const { container } = render(<Settings />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(container.querySelector('.page-tile')!.getAttribute('aria-hidden')).toBe('true');
    const group = screen.getByRole('group', { name: 'Repos' });
    await within(group).findByText('o/r');
    expect(group.querySelectorAll('.repo-chips > li')).toHaveLength(2);
    expect(screen.getByRole('heading', { level: 2, name: 'Repos' })).toBeTruthy();
  });

  it('shows each agent rune beside its name, hidden from assistive tech', async () => {
    render(<Settings />);
    const eitri = await screen.findByRole('group', { name: 'Eitri — Writes the code' });
    const rune = eitri.querySelector('.agent-rune')!;
    expect(rune.textContent).toBe('ᚲ');
    expect(rune.getAttribute('aria-hidden')).toBe('true');
  });

  it('marks a failed save as an error in the save bar', async () => {
    api.saveSettings.mockRejectedValue(new Error('bad token'));
    render(<Settings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save settings' }));
    const status = screen.getByRole('status');
    await within(status).findByText('bad token');
    expect(status.className).toContain('save-msg-error');
  });
});

