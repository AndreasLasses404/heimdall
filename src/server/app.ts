import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { API_KEY_MISSING, AUTH_MODES, apiKeyMissing } from '../config/config.ts';
import type { HeimdallConfig } from '../config/config.ts';
import type { Orchestrator } from '../orchestrator/orchestrator.ts';
import type { TaskStore } from '../tasks/taskStore.ts';
import type { Budget } from '../budget/budget.ts';
import type { GitHubClient } from '../github/githubClient.ts';
import type { EventBus } from '../events/bus.ts';
import { InvalidTransition, MergeRefused } from '../tasks/types.ts';
import { buildDialogue } from '../tasks/dialogue.ts';
import type { Task, TaskEvent } from '../tasks/types.ts';
import { CardInvalid, CardLinked, CardNotFound } from '../well/cardStore.ts';
import type { CardStore } from '../well/cardStore.ts';
import { VERDANDI, buildBoard } from '../well/board.ts';
import { InvalidCursor } from '../tasks/taskStore.ts';
import { BRANCH_PREFIX } from '../github/githubClient.ts';
import { ReviewBadRequest, ReviewConflict, ReviewNotFound } from '../reviews/prReviews.ts';
import type { PrReview } from '../reviews/prReviewStore.ts';
import type { PrReviews } from '../reviews/prReviews.ts';
import type { RepoSource } from '../repos/repoRegistry.ts';

export type AppDeps = {
  cfg: HeimdallConfig;
  orchestrator: Orchestrator;
  reviews: PrReviews;
  store: TaskStore;
  /** The repos Heimdall may work on: those the GitHub token can reach. */
  repos: RepoSource;
  cards: CardStore;
  budget: Budget;
  github: GitHubClient;
  bus: EventBus;
  saveConfig?: (cfg: HeimdallConfig) => void;
  env?: NodeJS.ProcessEnv; // where apiKey mode may find ANTHROPIC_API_KEY (default process.env)
};

class NotFound extends Error {}
class BadRequest extends Error {}
/** GitHub failed while Heimdall was relaying a request to it. */
class BadGateway extends Error {}

const repoQuery = z.object({ fresh: z.enum(['1', 'true']).optional() }).strict();

const repoName = z.string().regex(/^[^/\s]+\/[^/\s]+$/, 'must be "owner/name"');
const extraUsd = z.object({ extraUsd: z.number().gt(0).max(100) });
const effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
const agent = z.object({ model: z.string().min(1), effort, maxTurns: z.number().int().positive() }).strict();

const createBody = z.union([
  // From a card: the repo and Saga's prompt come from the card.
  z.object({ cardId: z.string().min(1) }).strict(),
  z.object({
    repo: repoName,
    prompt: z.string().min(1).optional(),
    issueNumber: z.number().int().positive().optional(),
  }).strict().refine((b) => b.prompt !== undefined || b.issueNumber !== undefined, 'prompt or issueNumber is required'),
]);
const limit = z.coerce.number().int().min(1).max(200);
const taskListQuery = z.object({
  limit: limit.default(50), cursor: z.string().optional(), active: z.enum(['1', 'true']).optional(),
}).strict();
const boardQuery = z.object({
  repo: repoName.optional(), limit: limit.optional(),
  skuldCursor: z.string().optional(), verdandiCursor: z.string().optional(), urdCursor: z.string().optional(),
}).strict();
const cardListQuery = z.object({
  repo: repoName.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().optional(),
}).strict();

const settingsBody = z.object({
  auth: z.enum(AUTH_MODES).optional(), // omitted: keep the current mode
  agents: z.object({ saga: agent, thor: agent, forseti: agent }).strict(),
  budgets: z.object({ taskUsd: z.number().positive(), dailyUsd: z.number().positive() }).strict(),
  network: z.object({
    defaultAllowedDomains: z.array(z.string()),
    perRepo: z.record(z.string(), z.array(z.string())),
  }).strict(),
  githubToken: z.string().min(1).optional(),
}).strict();

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) throw new BadRequest(r.error.issues.map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`).join('; '));
  return r.data;
}

// restartRequired: the GitHub client and workspaces were built with the token Heimdall started
// with; a token saved since then only takes effect after a restart.
function publicSettings(cfg: HeimdallConfig, runningToken: string) {
  return {
    port: cfg.port, auth: cfg.auth, agents: cfg.agents, budgets: cfg.budgets, network: cfg.network,
    restartRequired: cfg.githubToken !== runningToken,
  };
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { cfg, orchestrator, store, repos, cards, budget, github, bus, reviews } = deps;
  const needRepo = (repo: string) => {
    if (!repos.includes(repo)) throw new BadRequest(`repo ${repo} is not one your GitHub token can reach`);
  };
  const runningToken = cfg.githubToken;
  const app = Fastify({ logger: false });
  await app.register(websocket);

  // DNS-rebinding guard: runs for HTTP requests and WebSocket upgrades alike.
  app.addHook('onRequest', async (req, reply) => {
    const host = req.headers.host;
    if (host !== `127.0.0.1:${cfg.port}` && host !== `localhost:${cfg.port}`) {
      return reply.code(403).send({ error: 'forbidden host' });
    }
    // Cross-site request forgery / WebSocket hijacking guard: a browser always sends Origin
    // on cross-site writes and WebSocket upgrades. Plain GETs are left to the same-origin policy.
    const origin = req.headers.origin;
    const upgrade = req.headers.upgrade?.toLowerCase() === 'websocket';
    if (origin !== undefined && (req.method !== 'GET' || upgrade)
      && origin !== `http://localhost:${cfg.port}` && origin !== `http://127.0.0.1:${cfg.port}`) {
      return reply.code(403).send({ error: 'forbidden origin' });
    }
  });

  app.setErrorHandler((err: unknown, _req, reply) => {
    if (err instanceof BadRequest) return reply.code(400).send({ error: err.message });
    if (err instanceof BadGateway) return reply.code(502).send({ error: err.message });
    if (err instanceof InvalidTransition) return reply.code(409).send({ error: err.message });
    if (err instanceof MergeRefused) return reply.code(err.statusCode).send({ error: err.message });
    if (err instanceof ReviewBadRequest) return reply.code(400).send({ error: err.message });
    if (err instanceof ReviewConflict) return reply.code(409).send({ error: err.message });
    if (err instanceof NotFound || err instanceof ReviewNotFound || err instanceof CardNotFound) return reply.code(404).send({ error: err.message });
    if (err instanceof CardInvalid || err instanceof InvalidCursor) return reply.code(400).send({ error: err.message });
    if (err instanceof CardLinked) return reply.code(409).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: (err as Error).message });
    return reply.code(500).send({ error: (err as Error).message });
  });

  const need = (id: string): Task => {
    const t = store.get(id);
    if (!t) throw new NotFound(`unknown task ${id}`);
    return t;
  };
  const withSpend = (t: Task) => ({ ...t, spend: store.taskSpend(t.id), spendEstimated: store.taskSpendEstimated(t.id) });
  const sendEvent = async (id: string, event: TaskEvent) => {
    need(id);
    return orchestrator.send(id, event);
  };
  // In subscription mode the amounts are API list-price equivalents, not a bill; the dashboard labels them so.
  const spendSummary = () => ({
    ...budget.summary(), caps: { ...cfg.budgets }, auth: cfg.auth, rateLimits: orchestrator.rateLimits(),
  });

  // The cached list; ?fresh=1 asks GitHub again first (safe and idempotent: it only refreshes the cache).
  app.get('/api/repos', async (req) => {
    if (!parse(repoQuery, req.query).fresh) return repos.list();
    try {
      return await repos.refresh();
    } catch (e) {
      throw new BadGateway(`could not list the GitHub token's repos: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
  app.get<{ Params: { owner: string; name: string } }>('/api/repos/:owner/:name/issues', async (req) => {
    const repo = `${req.params.owner}/${req.params.name}`;
    if (!repos.includes(repo)) throw new NotFound(`unknown repo ${repo}`);
    return github.listOpenIssues(repo);
  });

  // Open PRs of a repo the token reaches, whoever opened them: which Heimdall task each belongs to (if any) and its latest standalone review.
  app.get<{ Params: { owner: string; name: string } }>('/api/repos/:owner/:name/pulls', async (req) => {
    const repo = `${req.params.owner}/${req.params.name}`;
    if (!repos.includes(repo)) throw new NotFound(`unknown repo ${repo}`);
    const prs = await github.listOpenPrs(repo);
    const tasks = store.list().filter((t) => t.repo === repo && t.prNumber !== undefined);
    const latest = reviews.latestByPr(repo);
    return prs.map(({ body: _body, ...pr }) => {
      const taskId = tasks.find((t) => t.prNumber === pr.number)?.id;
      const r = latest.get(pr.number);
      return {
        ...pr,
        ...(taskId ? { taskId } : {}),
        // A heimdall/* branch of this repo is Heimdall's even when no task row is left for it.
        heimdall: taskId !== undefined || (pr.headRef.startsWith(BRANCH_PREFIX) && !pr.isFork),
        ...(r ? { review: { id: r.id, state: r.state, verdict: r.verdict, reviewedSha: r.reviewedSha } } : {}),
      };
    });
  });

  const reviewWithSpend = (r: PrReview) => ({ ...r, spend: store.taskSpend(r.id), spendEstimated: store.taskSpendEstimated(r.id) });
  app.get('/api/reviews', async () => reviews.list().map(reviewWithSpend));
  app.post('/api/reviews', async (req) => {
    const b = parse(z.object({ repo: repoName, prNumber: z.number().int().positive() }).strict(), req.body);
    return reviewWithSpend(await reviews.start(b));
  });
  app.get<{ Params: { id: string } }>('/api/reviews/:id', async (req) => {
    const r = reviews.get(req.params.id);
    if (!r) throw new ReviewNotFound(`unknown review ${req.params.id}`);
    return reviewWithSpend(r);
  });
  app.get<{ Params: { id: string } }>('/api/reviews/:id/stream', async (req) => {
    const q = parse(z.object({ afterSeq: z.coerce.number().int().min(0).optional() }), req.query);
    return reviews.stream(req.params.id, { afterSeq: q.afterSeq });
  });
  app.post<{ Params: { id: string } }>('/api/reviews/:id/stop', async (req) => reviewWithSpend(await reviews.stop(req.params.id)));

  app.get('/api/tasks', async (req) => {
    const { active, ...q } = parse(taskListQuery, req.query);
    const page = store.page(active ? { ...q, states: VERDANDI } : q);
    return { ...page, items: page.items.map(withSpend) };
  });
  app.get('/api/board', async (req) => buildBoard({ tasks: store, cards }, parse(boardQuery, req.query)));
  app.post('/api/tasks', async (req) => {
    const body = parse(createBody, req.body);
    if ('cardId' in body) {
      const card = cards.get(body.cardId);
      if (!card) throw new CardNotFound(`unknown card ${body.cardId}`);
      if (card.taskId) throw new CardLinked(`card ${card.id} was already sent to Saga`);
      needRepo(card.repo); // the token may have lost the repo since the card was added
      const prompt = card.notes ? `${card.title}\n\n${card.notes}` : card.title;
      // linkTask only links an unlinked card, so of two concurrent sends exactly one creates a task.
      return orchestrator.createTask({ repo: card.repo, prompt }, { beforeSave: (taskId) => cards.linkTask(card.id, taskId) });
    }
    needRepo(body.repo);
    return orchestrator.createTask(body);
  });

  app.get('/api/cards', async (req) => cards.list(parse(cardListQuery, req.query)));
  app.post('/api/cards', async (req, reply) => {
    const card = cards.add(req.body, 'ui');
    return reply.code(201).header('location', `/api/cards/${encodeURIComponent(card.id)}`).send(card);
  });
  app.patch<{ Params: { id: string } }>('/api/cards/:id', async (req) => cards.update(req.params.id, req.body));
  app.delete<{ Params: { id: string } }>('/api/cards/:id', async (req, reply) => {
    cards.remove(req.params.id);
    return reply.code(204).send();
  });
  app.get<{ Params: { id: string } }>('/api/tasks/:id', async (req) => {
    const t = need(req.params.id);
    // Read per request (PUT /api/settings mutates cfg in place). The dashboard uses it to label amounts as API-equivalent in subscription mode.
    return { ...withSpend(t), transitions: store.transitions(t.id), auth: cfg.auth };
  });
  app.get<{ Params: { id: string } }>('/api/tasks/:id/dialogue', async (req) => {
    const t = need(req.params.id);
    return buildDialogue(t, store.transitions(t.id));
  });
  app.get<{ Params: { id: string } }>('/api/tasks/:id/stream', async (req) => {
    need(req.params.id);
    const q = parse(z.object({ afterSeq: z.coerce.number().int().min(0).optional() }), req.query);
    return store.stream(req.params.id, { afterSeq: q.afterSeq });
  });
  app.post<{ Params: { id: string } }>('/api/tasks/:id/message', async (req) => {
    const { text } = parse(z.object({ text: z.string().min(1) }), req.body);
    return sendEvent(req.params.id, { type: 'owner_message', text });
  });
  app.post<{ Params: { id: string } }>('/api/tasks/:id/handoff', async (req) =>
    sendEvent(req.params.id, { type: 'handoff' }));
  app.post<{ Params: { id: string } }>('/api/tasks/:id/decision', async (req) => {
    const b = parse(z.object({ choice: z.enum(['saga', 'thor', 'discard']), notes: z.string().optional() }), req.body);
    return sendEvent(req.params.id, { type: 'owner_decision', choice: b.choice, notes: b.notes });
  });
  app.post<{ Params: { id: string } }>('/api/tasks/:id/stop', async (req) =>
    sendEvent(req.params.id, { type: 'owner_stop' }));
  // Preview never merges. POST is the owner's press on Merge: the only way a PR is merged.
  app.get<{ Params: { id: string } }>('/api/tasks/:id/merge', async (req) => {
    need(req.params.id);
    return orchestrator.mergePreview(req.params.id);
  });
  app.post<{ Params: { id: string } }>('/api/tasks/:id/merge', async (req) => {
    need(req.params.id);
    return orchestrator.merge(req.params.id);
  });
  app.post<{ Params: { id: string } }>('/api/tasks/:id/budget', async (req) => {
    const b = parse(extraUsd, req.body);
    need(req.params.id);
    return orchestrator.raiseBudget(req.params.id, b.extraUsd);
  });

  app.get('/api/queue', async () =>
    store.list({ states: ['queued'] }).sort((a, b) => (a.queuePosition ?? 0) - (b.queuePosition ?? 0)));
  app.post('/api/queue/reorder', async (req) => {
    const { taskIds } = parse(z.object({ taskIds: z.array(z.string()) }), req.body);
    const tasks = taskIds.map((id) => {
      const t = store.get(id);
      if (!t || t.state !== 'queued') throw new BadRequest(`task ${id} is not a queued task`);
      return t;
    });
    tasks.forEach((t, i) => store.update({ ...t, queuePosition: i }));
    return store.list({ states: ['queued'] }).sort((a, b) => (a.queuePosition ?? 0) - (b.queuePosition ?? 0));
  });

  app.get('/api/spend', async () => spendSummary());
  app.post('/api/spend/raise-daily', async (req) => {
    const b = parse(extraUsd, req.body);
    budget.raiseDaily(b.extraUsd);
    for (const t of store.list({ states: ['paused_budget'] })) {
      try {
        await orchestrator.send(t.id, { type: 'budget_raised' });
      } catch (e) {
        if (!(e instanceof InvalidTransition)) throw e;
      }
    }
    return spendSummary();
  });

  app.get('/api/settings', async () => publicSettings(cfg, runningToken));
  app.put('/api/settings', async (req) => {
    const { githubToken, auth = cfg.auth, ...rest } = parse(settingsBody, req.body);
    if (apiKeyMissing({ auth, anthropicApiKey: cfg.anthropicApiKey }, deps.env ?? process.env)) throw new BadRequest(API_KEY_MISSING);
    Object.assign(cfg, rest, { auth });
    if (githubToken !== undefined) cfg.githubToken = githubToken;
    deps.saveConfig?.(cfg);
    return publicSettings(cfg, runningToken);
  });

  app.get('/ws', { websocket: true }, (socket) => {
    const unsubscribe = bus.subscribe((ev) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(ev));
    });
    socket.on('close', unsubscribe);
    socket.on('error', unsubscribe);
  });

  // Dashboard: serve the built SPA when present (tests and dev do not require a build).
  const webDist = fileURLToPath(new URL('../../web/dist', import.meta.url));
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist });
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split('?')[0]!;
      if (req.method !== 'GET' || path === '/ws' || path === '/api' || path.startsWith('/api/')) {
        return reply.code(404).send({ error: 'not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  await app.ready(); // required for injectWS; listen() afterwards is fine
  return app;
}
