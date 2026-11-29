import type { AgentName } from '../../src/config/defaults.ts';

/** Each agent's display name and its job in a few words, shown in the sidebar and on Settings. */
export const AGENTS: Readonly<Record<AgentName, { name: string; job: string }>> = {
  saga: { name: 'Saga', job: 'Refines tasks' },
  thor: { name: 'Thor', job: 'Writes the code' },
  forseti: { name: 'Forseti', job: 'Reviews PRs' },
};
