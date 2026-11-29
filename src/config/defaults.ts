// Heimdall's default settings. Pure data with no Node imports, so the web UI can show the same values in its help text.
export type AgentName = 'saga' | 'thor' | 'forseti';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type AgentSettings = { model: string; effort: Effort; maxTurns: number };

export const DEFAULT_MODEL = 'claude-opus-5-5';

/** The models offered on the Settings page, strongest first. The config file may name any other model. */
export const MODELS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
];

export const DEFAULT_AGENTS: Readonly<Record<AgentName, AgentSettings>> = {
  saga: { model: DEFAULT_MODEL, effort: 'high', maxTurns: 30 },
  thor: { model: DEFAULT_MODEL, effort: 'high', maxTurns: 200 },
  forseti: { model: DEFAULT_MODEL, effort: 'high', maxTurns: 60 },
};

export const DEFAULT_BUDGETS = { taskUsd: 5, dailyUsd: 20 } as const;

export const DEFAULT_ALLOWED_DOMAINS: readonly string[] = [
  'registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org',
  'proxy.golang.org', 'crates.io', 'static.crates.io',
];
