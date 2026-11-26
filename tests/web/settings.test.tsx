// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { Settings as S } from '../../web/src/api.ts';

const api = vi.hoisted(() => ({ settings: vi.fn(), githubRepos: vi.fn(), saveSettings: vi.fn() }));
vi.mock('../../web/src/api.ts', () => ({ api }));
const { Settings } = await import('../../web/src/views/Settings.tsx');

const cfg: S = {
  port: 4321, repos: ['o/r'],
  agents: {
    saga: { model: 'm', effort: 'high', maxTurns: 30 },
    thor: { model: 'm', effort: 'high', maxTurns: 200 },
    forseti: { model: 'm', effort: 'high', maxTurns: 60 },
  },
  budgets: { taskUsd: 5, dailyUsd: 20 },
  network: { defaultAllowedDomains: [], perRepo: {} },
};

describe('Settings', () => {
  beforeEach(() => {
    api.settings.mockResolvedValue(cfg);
    api.githubRepos.mockResolvedValue([]);
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('tells the owner to restart after a token change', async () => {
    api.saveSettings.mockResolvedValue({ ...cfg, restartRequired: true });
    render(<Settings />);
    fireEvent.change(await screen.findByPlaceholderText('leave blank to keep current'), { target: { value: 'ghp_new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Saved — restart Heimdall to use the new token.')).toBeTruthy();
    expect(api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ githubToken: 'ghp_new' }));
  });

  it('says just Saved when no restart is needed', async () => {
    api.saveSettings.mockResolvedValue({ ...cfg, restartRequired: false });
    render(<Settings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });
});
