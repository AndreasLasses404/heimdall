import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, statSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, saveConfig, ConfigError, apiKeyMissing } from '../../src/config/config.ts';

let home: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'heimdall-'));
  env = { HEIMDALL_HOME: home };
});

function writeCfg(obj: unknown, mode = 0o600) {
  const p = join(home, 'config.json');
  writeFileSync(p, JSON.stringify(obj), { mode });
  chmodSync(p, mode);
}

describe('config', () => {
  it('needs no repos list: the GitHub token decides; an old repos key is ignored and dropped on save', () => {
    writeCfg({ githubToken: 't' });
    expect(loadConfig(env)).not.toHaveProperty('repos');
    writeCfg({ githubToken: 't', repos: ['a/b'] });
    const c = loadConfig(env);
    expect(c).not.toHaveProperty('repos');
    saveConfig(c);
    expect(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))).not.toHaveProperty('repos');
  });

  it('loadConfig_LegacyDollarCaps_AreIgnoredAndDroppedOnSave', () => {
    writeCfg({ githubToken: 't', budgets: { taskUsd: 5, dailyUsd: 30 } });
    const c = loadConfig(env);
    expect(c).not.toHaveProperty('budgets');
    saveConfig(c);
    expect(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))).not.toHaveProperty('budgets');
  });

  it('loads defaults merged with file', () => {
    writeCfg({ githubToken: 't', repos: ['a/b'] });
    const c = loadConfig(env);
    expect(c.home).toBe(home);
    expect(c.port).toBe(4321);
    for (const a of ['mimir', 'eitri', 'forseti'] as const) {
      expect(c.agents[a].model).toBe('claude-opus-5-5');
      expect(c.agents[a].effort).toBe('high');
    }
    expect(c.agents.mimir.maxTurns).toBe(30);
    expect(c.agents.eitri.maxTurns).toBe(200);
    expect(c.agents.forseti.maxTurns).toBe(60);
  });

  it('maps the old agent keys saga / thor to mimir / eitri, and lets a new key win', () => {
    writeCfg({ githubToken: 't', agents: { saga: { effort: 'low', maxTurns: 5 }, thor: { effort: 'max' }, forseti: { effort: 'medium' } } });
    const c = loadConfig(env);
    expect(c.agents.mimir).toEqual({ model: 'claude-opus-5-5', effort: 'low', maxTurns: 5 });
    expect(c.agents.eitri).toEqual({ model: 'claude-opus-5-5', effort: 'max', maxTurns: 200 });
    expect(c.agents.forseti.effort).toBe('medium');
    expect(c.agents).not.toHaveProperty('saga');
    expect(c.agents).not.toHaveProperty('thor');
    saveConfig(c);
    expect(Object.keys(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).agents).sort()).toEqual(['eitri', 'forseti', 'mimir']);

    writeCfg({ githubToken: 't', agents: { thor: { effort: 'low' }, eitri: { effort: 'high' } } });
    expect(loadConfig(env).agents.eitri.effort).toBe('high');
  });

  it('still rejects unknown fields under an old key', () => {
    writeCfg({ githubToken: 't', agents: { saga: { bogus: 1 } } });
    expect(() => loadConfig(env)).toThrow(ConfigError);
  });

  it('deep-merges partial agent overrides', () => {
    writeCfg({ githubToken: 't', repos: [], agents: { eitri: { effort: 'max' } } });
    const c = loadConfig(env);
    expect(c.agents.eitri).toEqual({ model: 'claude-opus-5-5', effort: 'max', maxTurns: 200 });
  });

  it('rejects world-readable config', () => {
    writeCfg({ githubToken: 't', repos: [] }, 0o644);
    expect(() => loadConfig(env)).toThrow(ConfigError);
    expect(() => loadConfig(env)).toThrow(/0600/);
  });

  it('rejects missing githubToken', () => {
    writeCfg({ repos: [] });
    expect(() => loadConfig(env)).toThrow(ConfigError);
    expect(() => loadConfig(env)).toThrow(/githubToken/);
  });

  it('rejects home under /mnt/', () => {
    expect(() => loadConfig({ HEIMDALL_HOME: '/mnt/c/x' })).toThrow(ConfigError);
    expect(() => loadConfig({ HEIMDALL_HOME: '/mnt/c/x' })).toThrow(/Linux filesystem/);
  });

  it('saveConfig writes 0600', () => {
    writeCfg({ githubToken: 't', repos: [] });
    const c = loadConfig(env);
    saveConfig(c);
    expect(statSync(join(home, 'config.json')).mode & 0o777).toBe(0o600);
    expect(loadConfig(env).githubToken).toBe('t');
  });

  it('default network allowlist', () => {
    writeCfg({ githubToken: 't', repos: [] });
    expect(loadConfig(env).network.defaultAllowedDomains).toEqual([
      'registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org',
      'proxy.golang.org', 'crates.io', 'static.crates.io',
    ]);
  });

  it('does not copy ANTHROPIC_API_KEY from env and never saves it', () => {
    writeCfg({ githubToken: 't', repos: [] });
    const e = { ...env, ANTHROPIC_API_KEY: 'envkey' };
    const c = loadConfig(e);
    expect(c.anthropicApiKey).toBeUndefined();
    saveConfig(loadConfig(e));
    expect(readFileSync(join(home, 'config.json'), 'utf8')).not.toContain('envkey');
  });
  describe('git.inheritNetworkEnv', () => {
    it('defaults to false when the key is missing', () => {
      writeCfg({ githubToken: 't' });
      expect(loadConfig(env).git).toEqual({ inheritNetworkEnv: false });
      writeCfg({ githubToken: 't', git: {} });
      expect(loadConfig(env).git.inheritNetworkEnv).toBe(false);
    });

    it('rejects a non-boolean value with a ConfigError', () => {
      writeCfg({ githubToken: 't', git: { inheritNetworkEnv: 'yes' } });
      expect(() => loadConfig(env)).toThrow(ConfigError);
      expect(() => loadConfig(env)).toThrow(/git\.inheritNetworkEnv/);
    });

    it('survives a save/load round trip', () => {
      writeCfg({ githubToken: 't', git: { inheritNetworkEnv: true } });
      expect(loadConfig(env).git.inheritNetworkEnv).toBe(true);
      saveConfig(loadConfig(env));
      expect(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).git).toEqual({ inheritNetworkEnv: true });
      expect(loadConfig(env).git.inheritNetworkEnv).toBe(true);
    });
  });

  describe('ci.waitMinutes', () => {
    it('defaults to 15 when the key is missing, and a config built without it is valid', () => {
      writeCfg({ githubToken: 't' });
      expect(loadConfig(env).ci).toEqual({ waitMinutes: 15 });
      writeCfg({ githubToken: 't', ci: {} });
      expect(loadConfig(env).ci).toEqual({ waitMinutes: 15 });
    });

    it('takes a number from 0 up, and survives a save/load round trip', () => {
      writeCfg({ githubToken: 't', ci: { waitMinutes: 0 } });
      expect(loadConfig(env).ci).toEqual({ waitMinutes: 0 });
      writeCfg({ githubToken: 't', ci: { waitMinutes: 30 } });
      saveConfig(loadConfig(env));
      expect(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).ci).toEqual({ waitMinutes: 30 });
      expect(loadConfig(env).ci).toEqual({ waitMinutes: 30 });
    });

    it.each([-1, 'ten', 100_000, null])('rejects %j with a ConfigError that names the key', (value) => {
      writeCfg({ githubToken: 't', ci: { waitMinutes: value } });
      expect(() => loadConfig(env)).toThrow(ConfigError);
      expect(() => loadConfig(env)).toThrow(/ci\.waitMinutes/);
    });
  });

  describe('auth', () => {
    it('defaults to subscription and needs no API key', () => {
      writeCfg({ githubToken: 't', repos: [] });
      const c = loadConfig(env);
      expect(c.auth).toBe('subscription');
      expect(c.anthropicApiKey).toBeUndefined();
    });

    it('apiKey mode loads with a key in the file', () => {
      writeCfg({ githubToken: 't', repos: [], auth: 'apiKey', anthropicApiKey: 'sk-file' });
      const c = loadConfig(env);
      expect(c.auth).toBe('apiKey');
      expect(c.anthropicApiKey).toBe('sk-file');
    });

    it('apiKey mode loads with ANTHROPIC_API_KEY in the env, without copying it', () => {
      writeCfg({ githubToken: 't', repos: [], auth: 'apiKey' });
      const c = loadConfig({ ...env, ANTHROPIC_API_KEY: 'envkey' });
      expect(c.auth).toBe('apiKey');
      expect(c.anthropicApiKey).toBeUndefined();
    });

    it('apiKey mode without any key is a clear ConfigError', () => {
      writeCfg({ githubToken: 't', repos: [], auth: 'apiKey' });
      expect(() => loadConfig(env)).toThrow(ConfigError);
      expect(() => loadConfig(env)).toThrow(/auth "apiKey" needs an API key.*anthropicApiKey.*ANTHROPIC_API_KEY/);
    });

    it('rejects an unknown auth mode', () => {
      writeCfg({ githubToken: 't', repos: [], auth: 'oauth' });
      expect(() => loadConfig(env)).toThrow(/auth/);
    });

    it('saveConfig keeps the auth mode', () => {
      writeCfg({ githubToken: 't', repos: [], auth: 'apiKey', anthropicApiKey: 'k' });
      saveConfig(loadConfig(env));
      expect(loadConfig(env).auth).toBe('apiKey');
    });

    it('apiKeyMissing is true only for apiKey mode without a file or env key', () => {
      expect(apiKeyMissing({ auth: 'subscription' }, {})).toBe(false);
      expect(apiKeyMissing({ auth: 'apiKey' }, {})).toBe(true);
      expect(apiKeyMissing({ auth: 'apiKey', anthropicApiKey: 'k' }, {})).toBe(false);
      expect(apiKeyMissing({ auth: 'apiKey' }, { ANTHROPIC_API_KEY: 'k' })).toBe(false);
      expect(apiKeyMissing({ auth: 'apiKey' }, { ANTHROPIC_API_KEY: '' })).toBe(true);
    });
  });
});
