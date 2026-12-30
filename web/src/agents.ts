import type { AgentName } from '../../src/config/defaults.ts';

/** Each agent's display name, its job in a few words and its rune, shown in the sidebar and on Settings. */
export const AGENTS: Readonly<Record<AgentName, { name: string; job: string; rune: string }>> = {
  mimir: { name: 'Mímir', job: 'Refines tasks', rune: 'ᚨ' },
  eitri: { name: 'Eitri', job: 'Writes the code', rune: 'ᚲ' },
  forseti: { name: 'Forseti', job: 'Reviews PRs', rune: 'ᛏ' },
};
