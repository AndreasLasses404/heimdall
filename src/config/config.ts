import { readFileSync, writeFileSync, statSync, mkdirSync, chmodSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { DEFAULT_AGENTS, DEFAULT_ALLOWED_DOMAINS } from './defaults.ts';
import type { AgentName, AgentSettings } from './defaults.ts';

export type { AgentName, AgentSettings } from './defaults.ts';
export const AUTH_MODES = ['subscription', 'apiKey'] as const;
export type AuthMode = (typeof AUTH_MODES)[number];
export type HeimdallConfig = {
  home: string;
  port: number;
  githubToken: string;
  // 'subscription': agents use the owner's Claude Code login. 'apiKey': they use anthropicApiKey or ANTHROPIC_API_KEY.
  auth: AuthMode;
  anthropicApiKey?: string;   // file only; env fallback resolved at use site
  // No repos list: Heimdall works on exactly the repos the fine-grained GitHub token can reach (see RepoRegistry).
  agents: Record<AgentName, AgentSettings>;
  network: { defaultAllowedDomains: string[]; perRepo: Record<string, string[]> };
  // Top level, not under network: PUT /api/settings replaces cfg.network wholesale. Edited in the file only.
  git: { inheritNetworkEnv: boolean };
  // Edited in the file only. How long Heimdall waits for a task PR's CI to finish before Forseti reviews it (0: do not wait).
  // Optional in the type so a config built in code may leave it out: readers fall back to DEFAULT_CI_WAIT_MINUTES.
  ci?: { waitMinutes: number };
};

export const DEFAULT_CI_WAIT_MINUTES = 15;
export const MAX_CI_WAIT_MINUTES = 240;

export class ConfigError extends Error {}

const effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
const agent = z.object({ model: z.string(), effort, maxTurns: z.number().int().positive() }).partial().strict();

const fileSchema = z.object({
  port: z.number().int().min(1).max(65535).optional(),
  githubToken: z.string().min(1),
  auth: z.enum(AUTH_MODES).optional(),
  anthropicApiKey: z.string().optional(),
  // Older config files list repos; the token decides now, so the key is accepted, ignored and dropped on the next save.
  repos: z.array(z.string()).optional(),
  agents: z.object({ mimir: agent, eitri: agent, forseti: agent }).partial().optional(),
  // Older config files have dollar caps; the subscription's usage window is the only limit now, so the key is
  // accepted, ignored and dropped on the next save.
  budgets: z.unknown().optional(),
  network: z.object({
    defaultAllowedDomains: z.array(z.string()),
    perRepo: z.record(z.string(), z.array(z.string())),
  }).partial().optional(),
  git: z.object({ inheritNetworkEnv: z.boolean().optional() }).optional(),
  ci: z.object({ waitMinutes: z.number().min(0).max(MAX_CI_WAIT_MINUTES).optional() }).optional(),
});

function defaults() {
  return {
    port: 4321,
    auth: 'subscription' as AuthMode,
    agents: structuredClone(DEFAULT_AGENTS) as Record<AgentName, AgentSettings>,
    network: {
      defaultAllowedDomains: [...DEFAULT_ALLOWED_DOMAINS],
      perRepo: {} as Record<string, string[]>,
    },
    ci: { waitMinutes: DEFAULT_CI_WAIT_MINUTES },
  };
}

export function heimdallHome(env: NodeJS.ProcessEnv = process.env): string {
  const home = resolve(env.HEIMDALL_HOME || join(homedir(), '.heimdall'));
  if (home === '/mnt' || home.startsWith('/mnt/')) {
    throw new ConfigError(`Heimdall home ${home} must be on the Linux filesystem, not under /mnt/`);
  }
  return home;
}

/** apiKey mode needs a key from the config file or the process env; subscription mode needs none. */
export function apiKeyMissing(cfg: Pick<HeimdallConfig, 'auth' | 'anthropicApiKey'>, env: NodeJS.ProcessEnv): boolean {
  return cfg.auth === 'apiKey' && !cfg.anthropicApiKey && !env.ANTHROPIC_API_KEY;
}

export const API_KEY_MISSING =
  'auth "apiKey" needs an API key: set anthropicApiKey in config.json or ANTHROPIC_API_KEY in the environment, or use auth "subscription"';

/** Older config files key the agents `saga` / `thor`; they are now `mimir` / `eitri`. A new key wins over an old one. */
const LEGACY_AGENT_KEYS = { saga: 'mimir', thor: 'eitri' } as const;

function withCurrentAgentKeys(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  const agents = (raw as { agents?: unknown }).agents;
  if (typeof agents !== 'object' || agents === null || Array.isArray(agents)) return raw;
  const old = agents as Record<string, unknown>;
  const mapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(old)) {
    if (!(key in LEGACY_AGENT_KEYS)) mapped[key] = value;
  }
  for (const [legacy, current] of Object.entries(LEGACY_AGENT_KEYS)) {
    if (old[legacy] !== undefined && !(current in mapped)) mapped[current] = old[legacy];
  }
  return { ...raw, agents: mapped };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): HeimdallConfig {
  const home = heimdallHome(env);
  const file = join(home, 'config.json');
  if (!existsSync(file)) throw new ConfigError(`Config file not found: ${file}`);
  const mode = statSync(file).mode & 0o777;
  if (mode !== 0o600) {
    throw new ConfigError(`Config file ${file} has mode ${mode.toString(8)}; must be 0600 (chmod 600 ${file})`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new ConfigError(`Config file ${file} is not valid JSON: ${(e as Error).message}`);
  }
  const parsed = fileSchema.safeParse(withCurrentAgentKeys(raw));
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    throw new ConfigError(`Invalid config: ${msg}`);
  }
  const f = parsed.data;
  const d = defaults();
  const agents = {} as Record<AgentName, AgentSettings>;
  for (const n of ['mimir', 'eitri', 'forseti'] as const) agents[n] = { ...d.agents[n], ...f.agents?.[n] };
  const auth = f.auth ?? d.auth;
  if (apiKeyMissing({ auth, anthropicApiKey: f.anthropicApiKey }, env)) throw new ConfigError(`Invalid config: ${API_KEY_MISSING}`);
  return {
    home,
    port: f.port ?? d.port,
    githubToken: f.githubToken,
    auth,
    anthropicApiKey: f.anthropicApiKey,
    agents,
    network: { ...d.network, ...f.network },
    git: { inheritNetworkEnv: f.git?.inheritNetworkEnv ?? false },
    ci: { waitMinutes: f.ci?.waitMinutes ?? d.ci.waitMinutes },
  };
}

export function saveConfig(cfg: HeimdallConfig): void {
  mkdirSync(cfg.home, { recursive: true, mode: 0o700 });
  const file = join(cfg.home, 'config.json');
  const { home: _home, ...rest } = cfg;
  writeFileSync(file, JSON.stringify(rest, null, 2) + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
}
