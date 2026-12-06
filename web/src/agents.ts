import type { AgentName } from '../../src/config/defaults.ts';

/** Each agent's display name, its job in a few words and its rune, shown in the sidebar and on Settings. */
export const AGENTS: Readonly<Record<AgentName, { name: string; job: string; rune: string }>> = {
  saga: { name: 'Saga', job: 'Refines tasks', rune: 'ᚨ' },
  thor: { name: 'Thor', job: 'Writes the code', rune: 'ᚦ' },
  forseti: { name: 'Forseti', job: 'Reviews PRs', rune: 'ᛏ' },
};
