import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assertHeimdallBranch } from '../github/githubClient.ts';
import { git as defaultGit } from './git.ts';
import type { GitRunner } from './git.ts';
import { DEFAULT_EXPORT_LIMITS, exportBundle as defaultExportBundle, sizeLabel } from './jail.ts';
import type { BundleExporter, ExportLimits } from './jail.ts';

export type RemoteUrl = (repo: string) => string;

/** A disposable worktree of the trusted clone for one Forseti run. */
export type ReviewWorktree = { path: string; gitDir: string };

const defaultRemoteUrl: RemoteUrl = (repo) => `https://github.com/${repo}.git`;

// BASE_REF is the base the task's work must build on; EITRI_REF is Eitri's latest accepted HEAD (both in the
// trusted clone). INCOMING_REF is Eitri's exported HEAD, held only in the per-import quarantine repo.
const BASE_REF = 'refs/heimdall/base';
const INCOMING_REF = 'refs/heimdall/incoming';
const EITRI_REF = 'refs/heimdall/eitri';
// Where trusted clones made before the rename keep Eitri's accepted HEAD (see moveLegacyEitriRef).
const LEGACY_EITRI_REF = 'refs/heimdall/thor';
// Local fetches between Heimdall's own repos and Eitri's workspace.
const FILE_PROTOCOL = ['-c', 'protocol.file.allow=always'];
// The agent sandbox (bwrap) mounts over these protected paths at the workspace root and leaves empty
// placeholders behind. Ignored in Eitri's workspace so a `git add -A` can't commit them. Tracked files
// with these names are unaffected, and the sandbox denies Eitri writing them anyway.
const SANDBOX_PLACEHOLDERS = [
  '.gitconfig', '.gitmodules', '.bashrc', '.bash_profile', '.zshrc', '.zprofile', '.profile', '.ripgreprc',
  '.mcp.json', '.claude/', '.vscode/', '.idea/',
];

/** Entries ending in `/` are root directories (anything under them matches); the rest are exact root paths. */
function isSandboxPlaceholder(path: string): boolean {
  return SANDBOX_PLACEHOLDERS.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p));
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function dirName(repo: string): string {
  const [owner, name] = repo.split('/');
  if (!owner || !name) throw new Error(`invalid repo "${repo}", expected "owner/name"`);
  return `${owner}-${name}`;
}

// Where a PR's head is kept in the PR clone: outside refs/heads, so it can never be mistaken for a branch.
const prRef = (n: number): string => `refs/heimdall/pr/${n}`;

const fileUrl =(dir: string): string => `file://${dir}`;

const BUNDLE_SIGNATURES = ['# v2 git bundle\n', '# v3 git bundle\n'];

/** Does the file start with a git bundle's signature line, exactly? */
async function isGitBundle(path: string): Promise<boolean> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(16);
    const { bytesRead } = await fh.read(buf, 0, 16, 0);
    return BUNDLE_SIGNATURES.includes(buf.subarray(0, bytesRead).toString('latin1'));
  } finally {
    await fh.close();
  }
}

export function branchName(issueNumber: number, title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return `heimdall/${issueNumber}-${slug}`;
}

/** What checking Eitri's work out may write, however well it compresses (see `checkCheckoutSize`). */
export type CheckoutLimits = {
  /** Largest blob Eitri may add (one that is not already in the base tree). */
  maxFileBytes: number;
  /** How much the checkout (every path, summed) may grow over the base tree. */
  maxGrowthBytes: number;
  /** How many entries the tree may have beyond the base tree's. */
  maxNewFiles: number;
};

export const DEFAULT_CHECKOUT_LIMITS: CheckoutLimits = {
  maxFileBytes: 100 * 1024 * 1024,
  maxGrowthBytes: 1024 * 1024 * 1024,
  maxNewFiles: 100_000,
};

export type WorkspacesOptions = {
  exportBundle?: BundleExporter; exportLimits?: ExportLimits; checkoutLimits?: Partial<CheckoutLimits>;
};

type TreeEntry = { oid: string; size: number; path: string };

/**
 * Every path a checkout would write, with its blob size from the object header (nothing is inflated).
 * Record format: `<mode> SP <type> SP <oid> SP+ <size> TAB <path> NUL`; the size is `-` for gitlinks.
 */
function parseTreeListing(out: string): { entries: TreeEntry[]; bytes: number } {
  const entries: TreeEntry[] = [];
  let bytes = 0;
  for (const rec of out.split('\0')) {
    if (!rec) continue;
    const tab = rec.indexOf('\t');
    if (tab < 0) throw new Error('unexpected git ls-tree output');
    const [, type, oid, size] = rec.slice(0, tab).trim().split(/ +/);
    const path = rec.slice(tab + 1);
    if (type === 'commit') { // a gitlink: nothing is written for it
      entries.push({ oid: oid ?? '', size: 0, path });
      continue;
    }
    const n = Number(size);
    if (type !== 'blob' || !oid || !Number.isFinite(n)) throw new Error('unexpected git ls-tree output');
    entries.push({ oid, size: n, path });
    bytes += n;
  }
  return { entries, bytes };
}

/**
 * Per task, Heimdall keeps a TRUSTED clone (`<home>/trusted/<taskId>`) that no agent can write, and gives
 * Eitri a scratch workspace made from it. Eitri's workspace is untrusted: after Eitri has touched it Heimdall
 * never runs git as itself against it. Eitri's HEAD leaves it only as a bundle made by git inside a bwrap
 * jail that sees nothing but the workspace, is checked in a quarantine repo, and only an accepted commit
 * reaches the trusted clone. Every token-carrying git call, the push, the review diff and Forseti's
 * worktree use the trusted clone.
 */
export class Workspaces {
  private home: string;
  private token: string;
  private remoteUrl: RemoteUrl;
  private run: GitRunner;
  private exportBundle: BundleExporter;
  private exportLimits: ExportLimits;
  private checkoutLimits: CheckoutLimits;

  constructor(
    home: string, token: string, remoteUrl: RemoteUrl = defaultRemoteUrl, run: GitRunner = defaultGit,
    opts: WorkspacesOptions = {},
  ) {
    this.home = home;
    this.token = token;
    this.remoteUrl = remoteUrl;
    this.run = run;
    this.exportBundle = opts.exportBundle ?? defaultExportBundle;
    this.exportLimits = opts.exportLimits ?? DEFAULT_EXPORT_LIMITS;
    this.checkoutLimits = { ...DEFAULT_CHECKOUT_LIMITS, ...opts.checkoutLimits };
  }

  /**
   * Refuses work whose checkout would be oversized, in the quarantine, from object headers only: a blob over
   * the per-file cap that the base does not already have, growth over the base tree (each path counts, so one
   * blob under many names does too), or too many added entries. A listing that fails (including a tree bomb
   * hitting the runner's output cap or timeout) is a rejection as well, never an acceptance.
   */
  private async checkCheckoutSize(quarantine: string): Promise<void> {
    const lim = this.checkoutLimits;
    const list = async (ref: string) => {
      try {
        return parseTreeListing((await this.local(quarantine, ['ls-tree', '-r', '-l', '-z', ref])).stdout);
      } catch (e) {
        throw new Error(`Eitri's work is too large to check: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    const base = await list(BASE_REF);
    const eitri = await list(INCOMING_REF);
    const baseBlobs = new Set(base.entries.map((e) => e.oid));
    const big = eitri.entries.find((e) => e.size > lim.maxFileBytes && !baseBlobs.has(e.oid));
    if (big) {
      throw new Error(`Eitri's work adds a file larger than the ${sizeLabel(lim.maxFileBytes)} limit: ${big.path} (${big.size} bytes)`);
    }
    const growth = eitri.bytes - base.bytes;
    if (growth > lim.maxGrowthBytes) {
      throw new Error(`Eitri's work grows the checkout by more than the ${sizeLabel(lim.maxGrowthBytes)} limit (${growth} bytes)`);
    }
    const newFiles = eitri.entries.length - base.entries.length;
    if (newFiles > lim.maxNewFiles) {
      throw new Error(`Eitri's work adds more than ${lim.maxNewFiles} files (${newFiles} more than the base)`);
    }
  }

  /** Talks to GitHub: carries the token (in the child env only). Only ever run in Heimdall's own repos. */
  private remote(cwd: string, args: string[]) {
    return this.run(cwd, args, { token: this.token });
  }

  /** Local only: no token. */
  private local(cwd: string, args: string[]) {
    return this.run(cwd, args);
  }

  private async clone(repo: string, dest: string, extra: string[] = []): Promise<void> {
    await mkdir(join(dest, '..'), { recursive: true });
    await this.remote(this.home, ['clone', ...extra, this.remoteUrl(repo), dest]);
  }

  private async hasRef(dir: string, ref: string): Promise<boolean> {
    return this.local(dir, ['rev-parse', '--verify', '--quiet', ref]).then(() => true, () => false);
  }

  private async isAncestor(dir: string, ancestor: string, ref: string): Promise<boolean> {
    return this.local(dir, ['merge-base', '--is-ancestor', ancestor, ref]).then(() => true, () => false);
  }

  async mirrorFor(repo: string): Promise<string> {
    const dir = join(this.home, 'repos', dirName(repo));
    if (await exists(join(dir, '.git'))) {
      await this.remote(dir, ['fetch', 'origin', '--prune']);
      // set-head -a asks GitHub for its default branch, so it needs the token like fetch (private repos).
      await this.remote(dir, ['remote', 'set-head', 'origin', '-a']);
    } else {
      await this.clone(repo, dir);
    }
    const ref = (await this.local(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).stdout.trim();
    await this.local(dir, ['checkout', '-f', '--detach', ref]);
    await this.local(dir, ['reset', '--hard', ref]);
    await this.local(dir, ['clean', '-fdx']);
    return dir;
  }

  private trustedDir(taskId: string): string {
    return join(this.home, 'trusted', taskId);
  }

  private async requireTrusted(taskId: string): Promise<string> {
    const dir = this.trustedDir(taskId);
    if (!(await exists(join(dir, '.git')))) throw new Error(`no trusted clone for task "${taskId}"`);
    await this.moveLegacyEitriRef(dir);
    return dir;
  }

  /** Clones made while Eitri was still called Thor hold his accepted work in LEGACY_EITRI_REF: move it, so tasks in flight carry on. */
  private async moveLegacyEitriRef(trusted: string): Promise<void> {
    if (await this.hasRef(trusted, EITRI_REF)) return;
    if (!(await this.hasRef(trusted, LEGACY_EITRI_REF))) return;
    await this.local(trusted, ['update-ref', EITRI_REF, LEGACY_EITRI_REF]);
    await this.local(trusted, ['update-ref', '-d', LEGACY_EITRI_REF]);
  }

  /** Created once per task; its base stays fixed unless refreshBase or rebuildIfNoAcceptedWork moves it. */
  private async ensureTrusted(taskId: string, repo: string, base: string): Promise<string> {
    const dir = this.trustedDir(taskId);
    if (await exists(join(dir, '.git'))) {
      await this.moveLegacyEitriRef(dir);
      return dir;
    }
    await rm(dir, { recursive: true, force: true });
    await this.clone(repo, dir, ['--no-checkout']);
    await this.local(dir, ['update-ref', BASE_REF, `refs/remotes/origin/${base}`]);
    return dir;
  }

  /**
   * Eitri's workspace on `branch`. A new one is built from the trusted clone before Eitri ever touches it: it
   * starts at the branch's last accepted work, or at the task's base. An existing one is returned untouched.
   */
  async taskWorkspace(taskId: string, repo: string, branch: string, base: string): Promise<string> {
    const trusted = await this.ensureTrusted(taskId, repo, base);
    const dir = join(this.home, 'workspaces', dirName(repo), taskId);
    if (await exists(dir)) return dir; // Eitri's: Heimdall runs no git in it
    const start = (await this.hasRef(trusted, `refs/heads/${branch}`)) ? `refs/heads/${branch}` : BASE_REF;
    // Built aside and renamed into place when complete, so a crash mid-build never leaves a half-made workspace.
    const partial = `${dir}.partial`;
    await rm(partial, { recursive: true, force: true });
    try {
      await mkdir(partial, { recursive: true });
      await this.local(partial, ['init', '-q']);
      // A tokenless origin, so the workspace looks like an ordinary clone.
      await this.local(partial, ['remote', 'add', 'origin', this.remoteUrl(repo)]);
      await this.local(partial, [...FILE_PROTOCOL, 'fetch', '-q', '--no-tags', fileUrl(trusted), '+refs/remotes/origin/*:refs/remotes/origin/*']);
      await this.local(partial, [...FILE_PROTOCOL, 'fetch', '-q', '--no-tags', fileUrl(trusted), start]);
      await this.local(partial, ['checkout', '-q', '-B', branch, 'FETCH_HEAD']);
      await mkdir(join(partial, '.git', 'info'), { recursive: true });
      await writeFile(join(partial, '.git', 'info', 'exclude'), SANDBOX_PLACEHOLDERS.map((p) => `/${p}\n`).join(''));
      await rename(partial, dir);
    } catch (e) {
      await rm(partial, { recursive: true, force: true });
      throw e;
    }
    return dir;
  }

  // Existing <home>/workspaces/*/<name> dirs: found by scanning, so they survive restarts.
  private async taskDirs(name: string): Promise<string[]> {
    const root = join(this.home, 'workspaces');
    let owners: string[];
    try {
      owners = await readdir(root);
    } catch {
      return [];
    }
    const found: string[] = [];
    for (const o of owners) {
      const candidate = join(root, o, name);
      if (await exists(candidate)) found.push(candidate);
    }
    return found;
  }

  private async findTaskDir(taskId: string): Promise<string | null> {
    return (await this.taskDirs(taskId))[0] ?? null;
  }

  /**
   * Import Eitri's HEAD into the trusted clone as `branch`. Eitri's work must build on the task's base and on
   * the branch's earlier accepted work (Heimdall never force-pushes); otherwise this throws a readable reason.
   *
   * 1. Export: git inside the jail writes a bundle of his HEAD (size- and time-capped) into a Heimdall-only dir.
   * 2. Quarantine: a fresh bare repo gets the base and accepted work from the trusted clone, then the bundle;
   *    the checks run there.
   * 3. Only an accepted commit is fetched into the trusted clone. The quarantine is deleted on every path.
   */
  async importEitriWork(taskId: string, branch: string, base: string): Promise<void> {
    const trusted = await this.requireTrusted(taskId);
    const ws = await this.findTaskDir(taskId);
    if (!ws) throw new Error(`no workspace for task "${taskId}"`);
    const work = join(this.home, 'import', taskId);
    const bundle = join(work, 'eitri.bundle');
    const quarantine = join(work, 'quarantine.git');
    const accepted = `refs/heads/${branch}`;
    await rm(work, { recursive: true, force: true });
    await mkdir(work, { recursive: true, mode: 0o700 });
    try {
      const exportFailed = (why: string) => new Error(`Could not export Eitri's work from his workspace: ${why}`);
      await this.exportBundle(ws, bundle, this.exportLimits).catch((e: unknown) => {
        throw exportFailed(e instanceof Error ? e.message : String(e));
      });
      // `git fetch <file>` follows anything that is not a bundle (e.g. a `gitdir:` file) and would run
      // upload-pack unjailed against wherever it points: only a real bundle goes further.
      if (!(await isGitBundle(bundle))) throw exportFailed('the export is not a git bundle');
      await this.local(work, ['init', '-q', '--bare', quarantine]);
      const known = [`${BASE_REF}:${BASE_REF}`];
      const hadAccepted = await this.hasRef(trusted, accepted);
      if (hadAccepted) known.push(`${accepted}:${accepted}`);
      await this.local(quarantine, [...FILE_PROTOCOL, 'fetch', '-q', '--no-tags', fileUrl(trusted), ...known]);
      await this.local(quarantine, ['fetch', '-q', '--no-tags', bundle, `+HEAD:${INCOMING_REF}`]);
      const head = (await this.local(quarantine, ['rev-parse', '--short', INCOMING_REF])).stdout.trim();
      if (!(await this.isAncestor(quarantine, BASE_REF, INCOMING_REF))) {
        throw new Error(`Eitri's work does not build on ${base}: his HEAD ${head} does not descend from the task's base commit`);
      }
      if (hadAccepted && !(await this.isAncestor(quarantine, accepted, INCOMING_REF))) {
        throw new Error(`Eitri's work rewrites ${branch}: his HEAD ${head} does not descend from the branch's earlier commits`);
      }
      // Workspaces made before the placeholder excludes existed let `git add -A` pick the sandbox's empty
      // placeholders up. Checked here, in the quarantine, so Heimdall never runs git in Eitri's workspace.
      const added = (await this.local(quarantine, ['diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', BASE_REF, INCOMING_REF]))
        .stdout.split('\0').filter(Boolean);
      const placeholders = added.filter(isSandboxPlaceholder);
      if (placeholders.length > 0) {
        throw new Error(`Eitri's work adds sandbox placeholder files: ${placeholders.join(', ')}. Remove them from his commits (they are not part of the work)`);
      }
      // Checking the work out must not fill the disk (Forseti's worktree, a rebuilt workspace), however well it compresses.
      await this.checkCheckoutSize(quarantine);
      // Fast-forward only (no `+`): the checks above already guarantee it.
      await this.local(trusted, [...FILE_PROTOCOL, 'fetch', '-q', '--no-tags', fileUrl(quarantine), `${INCOMING_REF}:${accepted}`]);
      await this.local(trusted, ['update-ref', EITRI_REF, accepted]);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  /** Does Eitri's imported work have commits beyond the task's base? */
  async hasNewCommits(taskId: string): Promise<boolean> {
    const trusted = await this.requireTrusted(taskId);
    const { stdout } = await this.local(trusted, ['rev-list', '--count', `${BASE_REF}..${EITRI_REF}`]);
    return Number(stdout.trim()) > 0;
  }

  async push(taskId: string, branch: string): Promise<void> {
    if (!branch.startsWith('heimdall/')) {
      throw new Error(`refusing to push "${branch}": only heimdall/* branches may be pushed`);
    }
    assertHeimdallBranch(branch);
    const trusted = await this.requireTrusted(taskId);
    await this.remote(trusted, ['push', '--set-upstream', 'origin', `${branch}:${branch}`]);
  }

  /** The diff Forseti reviews: Eitri's imported work against the task's base. */
  async reviewDiff(taskId: string): Promise<string> {
    const trusted = await this.requireTrusted(taskId);
    return (await this.local(trusted, ['diff', `${BASE_REF}...${EITRI_REF}`])).stdout;
  }

  /** The full commit SHA of Eitri's imported work (refs/heimdall/eitri) in the trusted clone: what Forseti reviews. */
  async reviewedSha(taskId: string): Promise<string> {
    const trusted = await this.requireTrusted(taskId);
    return (await this.local(trusted, ['rev-parse', '--verify', `${EITRI_REF}^{commit}`])).stdout.trim();
  }

  /** A fresh worktree of Eitri's imported work, unique per run, outside every other agent's reach. */
  async reviewWorktree(taskId: string): Promise<ReviewWorktree> {
    const trusted = await this.requireTrusted(taskId);
    const path = join(this.home, 'reviews', taskId, randomUUID());
    await mkdir(join(path, '..'), { recursive: true });
    await this.local(trusted, ['worktree', 'add', '-q', '--detach', path, EITRI_REF]);
    return { path, gitDir: join(trusted, '.git') };
  }

  /** Removed through the trusted clone; nothing in the worktree (which Forseti wrote) is trusted. */
  async removeReviewWorktree(taskId: string, path: string): Promise<void> {
    const trusted = this.trustedDir(taskId);
    const hasTrusted = await exists(join(trusted, '.git'));
    if (hasTrusted) await this.local(trusted, ['worktree', 'remove', '--force', path]).catch(() => {});
    await rm(path, { recursive: true, force: true });
    if (hasTrusted) await this.local(trusted, ['worktree', 'prune']);
  }

  // ---- standalone PR reviews (read-only: nothing here ever pushes or writes under refs/heads) ----

  private prCloneDir(repo: string): string {
    return join(this.home, 'pr-trusted', dirName(repo));
  }

  private prLocks = new Map<string, Promise<unknown>>();

  /** One git job at a time per PR clone, so concurrent fetches and worktree changes cannot collide. */
  private withPrClone<T>(repo: string, job: () => Promise<T>): Promise<T> {
    const prev = this.prLocks.get(repo) ?? Promise.resolve();
    const next = prev.then(job, job);
    const tail = next.catch(() => {});
    this.prLocks.set(repo, tail);
    void tail.then(() => { if (this.prLocks.get(repo) === tail) this.prLocks.delete(repo); });
    return next;
  }

  /**
   * Fetch PR `n`'s head (`refs/pull/<n>/head`, which exists for fork PRs too) and its base branch into the
   * repo's PR clone, a Heimdall-owned trusted clone of its own (not Mímir's mirror, not a task's clone).
   * The fetch carries the token. Returns the head's full SHA; the PR head is only ever kept under refs/heimdall/pr.
   */
  prFetch(repo: string, n: number, base: string): Promise<{ sha: string }> {
    return this.withPrClone(repo, async () => {
      const dir = this.prCloneDir(repo);
      if (!(await exists(join(dir, '.git')))) {
        await rm(dir, { recursive: true, force: true });
        await this.clone(repo, dir, ['--no-checkout']);
      }
      await this.remote(dir, [
        'fetch', '-q', '--no-tags', 'origin',
        `+refs/pull/${n}/head:${prRef(n)}`, `+refs/heads/${base}:refs/remotes/origin/${base}`,
      ]);
      const sha = (await this.local(dir, ['rev-parse', '--verify', `${prRef(n)}^{commit}`])).stdout.trim();
      return { sha };
    });
  }

  /** The diff Forseti reviews for a PR: the head against its merge base with the base branch. */
  prDiff(repo: string, base: string, sha: string): Promise<string> {
    return this.withPrClone(repo, async () =>
      (await this.local(this.prCloneDir(repo), ['diff', `refs/remotes/origin/${base}...${sha}`])).stdout);
  }

  /** A fresh detached worktree of `sha`, created through the PR clone and keyed by the review id. */
  prWorktree(repo: string, reviewId: string, sha: string): Promise<ReviewWorktree> {
    return this.withPrClone(repo, async () => {
      const dir = this.prCloneDir(repo);
      const path = join(this.home, 'reviews', `pr-${reviewId}`, randomUUID());
      await mkdir(join(path, '..'), { recursive: true });
      await this.local(dir, ['worktree', 'add', '-q', '--detach', path, sha]);
      return { path, gitDir: join(dir, '.git') };
    });
  }

  /** Removed through the PR clone; nothing in the worktree (which Forseti wrote) is trusted. */
  removePrWorktree(repo: string, path: string): Promise<void> {
    return this.withPrClone(repo, async () => {
      const dir = this.prCloneDir(repo);
      const has = await exists(join(dir, '.git'));
      if (has) await this.local(dir, ['worktree', 'remove', '--force', path]).catch(() => {});
      await rm(path, { recursive: true, force: true });
      if (has) await this.local(dir, ['worktree', 'prune']).catch(() => {});
    });
  }

  /** The tmp dir of a standalone review's agent run. */
  prTmpDir(reviewId: string): string {
    return this.tmpDir(`pr-${reviewId}`);
  }

  /** Drop a review's scratch dirs (tmp and any worktree left behind). */
  async removePrScratch(reviewId: string): Promise<void> {
    await rm(join(this.home, 'reviews', `pr-${reviewId}`), { recursive: true, force: true });
    await rm(join(this.home, 'tmp', `pr-${reviewId}`), { recursive: true, force: true });
  }

  /**
   * Move the task's base to where `<base>` stands on GitHub now, so Eitri can merge it into the branch and still
   * pass importEitriWork's "builds on the base" check. BASE_REF moves only here (the fix-a-merge flow) and in
   * rebuildIfNoAcceptedWork (a task with no accepted work); ensureTrusted never moves it.
   * Fetches origin with the token in the trusted clone only; Eitri's workspace is not touched. The new base must
   * contain the old one: a force-pushed base is refused with a readable error instead of guessed at.
   */
  async refreshBase(taskId: string, repo: string, base: string): Promise<void> {
    const trusted = await this.requireTrusted(taskId);
    const remoteRef = `refs/remotes/origin/${base}`;
    // `+`: if upstream rewrote the base the remote-tracking ref follows it, and the check below refuses it.
    await this.remote(trusted, ['fetch', '-q', '--no-tags', 'origin', `+refs/heads/${base}:${remoteRef}`]);
    if (!(await this.hasRef(trusted, BASE_REF))) throw new Error(`task "${taskId}" has no base to refresh`);
    if (!(await this.isAncestor(trusted, BASE_REF, remoteRef))) {
      throw new Error(`${repo}'s ${base} no longer contains the commit this task was based on (it was probably force-pushed upstream), so Heimdall will not guess how to update the branch: send the task back to Mímir or discard it`);
    }
    await this.local(trusted, ['update-ref', BASE_REF, remoteRef]);
  }

  /**
   * Fetch `<base>` from origin into `refs/remotes/origin/<base>` of the trusted clone (with the token), and nothing
   * else: unlike refreshBase it never moves BASE_REF, so work built on the task's current base stays importable.
   * Eitri's workspace is not touched.
   */
  async fetchBase(taskId: string, base: string): Promise<void> {
    const trusted = await this.requireTrusted(taskId);
    await this.remote(trusted, ['fetch', '-q', '--no-tags', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`]);
  }

  /**
   * Would Eitri's imported work (EITRI_REF) merge cleanly with `refs/remotes/origin/<base>`? Computed in the trusted
   * clone with `git merge-tree --write-tree`, which touches no working tree and no ref (it only writes tree objects).
   * Exit 0 is clean, exit 1 is a conflict; anything else (old git, missing ref) throws.
   */
  async mergesCleanly(taskId: string, base: string): Promise<boolean> {
    const trusted = await this.requireTrusted(taskId);
    const theirs = `refs/remotes/origin/${base}`;
    // merge-tree also exits 1 for a ref it cannot resolve: make sure both sides exist, so exit 1 can only mean a conflict.
    for (const ref of [EITRI_REF, theirs]) {
      await this.local(trusted, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(() => {
        throw new Error(`cannot check the merge: ${ref} does not exist in the trusted clone`);
      });
    }
    try {
      await this.local(trusted, ['merge-tree', '--write-tree', '--no-messages', EITRI_REF, theirs]);
      return true;
    } catch (e) {
      // A conflict exits 1 and prints nothing on stderr (the conflicted paths go to stdout); any other failure says why.
      const stderr = e instanceof Error ? e.message.split('\n').slice(1).join('\n').trim() : 'unknown';
      if ((e as { exitCode?: number } | null)?.exitCode === 1 && stderr === '') return false;
      throw e;
    }
  }

  /**
   * For a task with no accepted work yet (no commit on `refs/heads/<branch>` beyond BASE_REF; the ref itself may
   * exist, since importEitriWork writes it even for a run without commits): move BASE_REF to where `<base>` stands
   * on GitHub now, drop the branch and EITRI_REF, and delete Eitri's workspace so the next `taskWorkspace` builds
   * a fresh one from it. Returns true when it rebuilt. Returns false, touching nothing, when there is no trusted
   * clone yet or the branch has accepted commits (those keep their fixed base). Unlike refreshBase the old base
   * need not be an ancestor: there is no work to keep. Eitri's unimported commits in the workspace are discarded.
   * Git runs only in the trusted clone (the fetch carries the token); the workspace is only deleted.
   */
  async rebuildIfNoAcceptedWork(taskId: string, repo: string, branch: string, base: string): Promise<boolean> {
    const dir = this.trustedDir(taskId);
    if (!(await exists(join(dir, '.git')))) return false;
    const accepted = `refs/heads/${branch}`;
    if (await this.hasRef(dir, accepted) && await this.hasRef(dir, BASE_REF)) {
      const { stdout } = await this.local(dir, ['rev-list', '--count', `${BASE_REF}..${accepted}`]);
      if (Number(stdout.trim()) > 0) return false;
    }
    await this.remote(dir, ['fetch', '-q', '--no-tags', '--prune', 'origin']);
    const remoteRef = `refs/remotes/origin/${base}`;
    if (!(await this.hasRef(dir, remoteRef))) throw new Error(`${repo} has no branch "${base}" to base the task on`);
    await this.local(dir, ['update-ref', BASE_REF, remoteRef]);
    for (const ref of [accepted, EITRI_REF, LEGACY_EITRI_REF]) {
      if (await this.hasRef(dir, ref)) await this.local(dir, ['update-ref', '-d', ref]);
    }
    await this.removeWorkspace(taskId);
    return true;
  }

  /** Delete only Eitri's workspace (and any half-built one); the trusted clone and the rest of the task's data stay. */
  async removeWorkspace(taskId: string): Promise<void> {
    const dir = await this.findTaskDir(taskId);
    if (dir) await rm(dir, { recursive: true, force: true });
    for (const partial of await this.taskDirs(`${taskId}.partial`)) await rm(partial, { recursive: true, force: true });
  }

  async remove(taskId: string): Promise<void> {
    await this.removeWorkspace(taskId);
    await rm(join(this.home, 'reviews', taskId), { recursive: true, force: true });
    await rm(join(this.home, 'import', taskId), { recursive: true, force: true });
    await rm(this.trustedDir(taskId), { recursive: true, force: true });
    await rm(join(this.home, 'tmp', taskId), { recursive: true, force: true });
  }

  tmpDir(taskId: string): string {
    const dir = join(this.home, 'tmp', taskId);
    mkdirSync(dir, { recursive: true });
    return dir;
  }
}
