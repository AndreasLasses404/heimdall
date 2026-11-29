// What each setting does, in one or two sentences. Defaults come from the server's own defaults.
import { DEFAULT_BUDGETS } from '../../src/config/defaults.ts';

export const HELP = {
  auth: 'How the agents sign in to Claude. Subscription uses your Claude Code login and your Pro usage, with no extra charges. API key bills an Anthropic API account instead.',
  token: 'The fine-grained GitHub token Heimdall uses to clone, push, open PRs and comment. Agents never see it. Leave blank to keep the current one; a new token takes effect after a restart.',
  repos: "Heimdall works on exactly the repos your GitHub token can reach. To add or remove one, edit the token's repository access on GitHub; the list updates within 5 minutes, or press Refresh.",
  agents: 'Max turns is the most steps one run may take.',
  budgets: 'Usage brakes that pause work before it runs away. On a subscription they count ≈ API-equivalent dollars, not a bill.',
  taskUsd: `When one task's runs reach this, the task pauses until you raise its budget. ≈ API-equivalent on a subscription, not a bill. Default $${DEFAULT_BUDGETS.taskUsd}.`,
  dailyUsd: `When today's runs across all tasks reach this, runs pause until tomorrow or until you raise today's limit. Default $${DEFAULT_BUDGETS.dailyUsd}.`,
  network: "The only domains the agents' commands can reach; everything else is blocked.",
  defaultDomains: 'Allowed for every repo, one per line: package registries and similar.',
  repoDomains: 'Extra domains for this repo only, one per line.',
} as const;
