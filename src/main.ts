import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';
import { loadConfig, saveConfig } from './config/config.ts';
import type { HeimdallConfig } from './config/config.ts';
import { openDb } from './db/db.ts';
import { TaskStore } from './tasks/taskStore.ts';
import { Budget } from './budget/budget.ts';
import { UsageLimits } from './budget/usageLimits.ts';
import { createGitHubClient } from './github/githubClient.ts';
import type { GitHubClient } from './github/githubClient.ts';
import { Workspaces } from './workspace/workspaces.ts';
import { configureGitEnv, configureGitGroups, killAllGit, reapGitGroups } from './workspace/git.ts';
import { createSdkRunner } from './agents/runner.ts';
import type { AgentRunner } from './agents/runner.ts';
import { EventBus } from './events/bus.ts';
import { Orchestrator } from './orchestrator/orchestrator.ts';
import { buildApp } from './server/app.ts';
import { CardStore } from './well/cardStore.ts';
import { PrReviewStore } from './reviews/prReviewStore.ts';
import { PrReviews } from './reviews/prReviews.ts';
import { RepoRegistry } from './repos/repoRegistry.ts';
import { preflight } from './guardrails/sandbox.ts';
import { claudeLoginPresent } from './agents/claudeLogin.ts';

export type StartOverrides = {
  cfg?: HeimdallConfig;
  github?: GitHubClient;
  runner?: AgentRunner;
  preflight?: typeof preflight;
  claudeLogin?: () => boolean;
  pollIntervalMs?: number;
  /** How often the token's repo list is fetched again (default 5 minutes). */
  repoRefreshMs?: number;
  log?: (message: string) => void;
};

export type Heimdall = {
  app: Awaited<ReturnType<typeof buildApp>>;
  orchestrator: Orchestrator;
  reviews: PrReviews;
  store: TaskStore;
  budget: Budget;
  url: string;
  stop(): Promise<void>;
};

export async function start(overrides: StartOverrides = {}): Promise<Heimdall> {
  const log = overrides.log ?? ((m: string) => console.error(`[heimdall] ${m}`));
  const cfg = overrides.cfg ?? loadConfig();
  const db = openDb(join(cfg.home, 'heimdall.db'));
  const store = new TaskStore(db);
  const budget = new Budget(store);
  const usage = new UsageLimits();
  const github = overrides.github ?? createGitHubClient(cfg.githubToken);
  const repos = new RepoRegistry(db, github);
  const cards = new CardStore(db, () => repos.list());
  const refreshRepos = () => repos.refresh().then(() => undefined, (e: unknown) =>
    log(`warning: could not list the GitHub token's repos (keeping the last list): ${e instanceof Error ? e.message : String(e)}`));
  const workspaces = new Workspaces(cfg.home, cfg.githubToken);
  const runner = overrides.runner ?? createSdkRunner();
  const bus = new EventBus();
  const check = overrides.preflight ?? preflight;
  const orchestrator = new Orchestrator({ cfg, store, budget, usage, github, workspaces, runner, bus, preflight: check, log });

  const pf = check();
  if (!pf.ok) log(`warning: sandbox prerequisites missing: ${pf.missing.join(', ')}. Mímir works, but Eitri is blocked until they are installed.`);
  if (cfg.auth === 'subscription' && !(overrides.claudeLogin ?? claudeLoginPresent)()) {
    log('warning: no Claude Code login found (~/.claude/.credentials.json). Agents authenticate with your Claude subscription: run `claude` once and log in, then start a task.');
  }

  const reviews = new PrReviews({ cfg, repos, store, reviews: new PrReviewStore(db), budget, usage, github, workspaces, runner, bus, log });
  // Kill git groups a crashed or kill -9'd Heimdall left behind, before anything starts new ones.
  const groupsFile = join(cfg.home, 'git-groups.json');
  reapGitGroups(groupsFile, (m) => log(m));
  configureGitGroups(groupsFile);
  configureGitEnv(cfg.git.inheritNetworkEnv);
  reviews.boot();
  await refreshRepos();
  await orchestrator.boot();
  const app = await buildApp({ cfg, orchestrator, reviews, store, repos, cards, budget, github, bus, saveConfig });
  await app.listen({ host: '127.0.0.1', port: cfg.port });
  // With port 0 the bound port differs; the Host guard reads cfg.port, so sync it.
  cfg.port = (app.server.address() as AddressInfo).port;

  const timer = setInterval(() => {
    orchestrator.pollPrs().catch((e) => log(`pollPrs: ${e instanceof Error ? e.message : String(e)}`));
  }, overrides.pollIntervalMs ?? 60_000);
  // A repo added to (or removed from) the token shows up without a restart.
  const repoTimer = setInterval(() => { void refreshRepos(); }, overrides.repoRefreshMs ?? 5 * 60_000);

  const url = `http://localhost:${cfg.port}`;
  log(`Heimdall watching on ${url}`);

  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= (async () => {
    clearInterval(timer);
    clearInterval(repoTimer);
    await orchestrator.abortAll();
    await reviews.abortAll();
    // Only now: Forseti's finishRun cleanup runs git while abortAll() is awaited. Pushes are not awaited, so kill them here.
    killAllGit();
    await app.close();
    db.close();
  })());
  return { app, orchestrator, reviews, store, budget, url, stop };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const handle = await start();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, () => { handle.stop().finally(() => process.exit(0)); });
  }
}
