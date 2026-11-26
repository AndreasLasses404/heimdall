import { readFileSync, writeFileSync, statSync, mkdirSync, chmodSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';

export type AgentName = 'saga' | 'thor' | 'forseti';
export type AgentSettings = { model: string; effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'; maxTurns: number };
export type HeimdallConfig = {
  home: string;
  port: number;
  githubToken: string;
  anthropicApiKey?: string;   // file only; env fallback resolved at use site
  repos: string[];
  agents: Record<AgentName, AgentSettings>;
  budgets: { taskUsd: number; dailyUsd: number };
  network: { defaultAllowedDomains: string[]; perRepo: Record<string, string[]> };
};

export class ConfigError extends Error {}

const effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
const agent = z.object({ model: z.string(), effort, maxTurns: z.number().int().positive() }).partial().strict();

const fileSchema = z.object({
  port: z.number().int().min(1).max(65535).optional(),
  githubToken: z.string().min(1),
  anthropicApiKey: z.string().optional(),
  repos: z.array(z.string().regex(/^[^/\s]+\/[^/\s]+$/, 'must be "owner/name"')),
  agents: z.object({ saga: agent, thor: agent, forseti: agent }).partial().optional(),
  budgets: z.object({ taskUsd: z.number().positive(), dailyUsd: z.number().positive() }).partial().optional(),
  network: z.object({
    defaultAllowedDomains: z.array(z.string()),
    perRepo: z.record(z.string(), z.array(z.string())),
  }).partial().optional(),
});

const MODEL = 'claude-opus-5-5';

function defaults() {
  return {
    port: 4321,
    agents: {
      saga: { model: MODEL, effort: 'high', maxTurns: 30 },
      thor: { model: MODEL, effort: 'high', maxTurns: 200 },
      forseti: { model: MODEL, effort: 'high', maxTurns: 60 },
    } as Record<AgentName, AgentSettings>,
    budgets: { taskUsd: 5, dailyUsd: 20 },
    network: {
      defaultAllowedDomains: [
        'registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org',
        'proxy.golang.org', 'crates.io', 'static.crates.io',
      ],
      perRepo: {} as Record<string, string[]>,
    },
  };
}

export function heimdallHome(env: NodeJS.ProcessEnv = process.env): string {
  const home = resolve(env.HEIMDALL_HOME || join(homedir(), '.heimdall'));
  if (home === '/mnt' || home.startsWith('/mnt/')) {
    throw new ConfigError(`Heimdall home ${home} must be on the Linux filesystem, not under /mnt/`);
  }
  return home;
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
  const parsed = fileSchema.safeParse(raw);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    throw new ConfigError(`Invalid config: ${msg}`);
  }
  const f = parsed.data;
  const d = defaults();
  const agents = {} as Record<AgentName, AgentSettings>;
  for (const n of ['saga', 'thor', 'forseti'] as const) agents[n] = { ...d.agents[n], ...f.agents?.[n] };
  return {
    home,
    port: f.port ?? d.port,
    githubToken: f.githubToken,
    anthropicApiKey: f.anthropicApiKey,
    repos: f.repos,
    agents,
    budgets: { ...d.budgets, ...f.budgets },
    network: { ...d.network, ...f.network },
  };
}

export function saveConfig(cfg: HeimdallConfig): void {
  mkdirSync(cfg.home, { recursive: true, mode: 0o700 });
  const file = join(cfg.home, 'config.json');
  const { home: _home, ...rest } = cfg;
  writeFileSync(file, JSON.stringify(rest, null, 2) + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
}
