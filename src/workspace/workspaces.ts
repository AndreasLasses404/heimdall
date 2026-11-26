import { mkdirSync } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { assertHeimdallBranch } from '../github/githubClient.ts';
import { git as defaultGit } from './git.ts';
import type { GitRunner } from './git.ts';

export type RemoteUrl = (repo: string) => string;

const defaultRemoteUrl: RemoteUrl = (repo) => `https://github.com/${repo}.git`;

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

export function branchName(issueNumber: number, title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return `heimdall/${issueNumber}-${slug}`;
}

export class Workspaces {
  private home: string;
  private token: string;
  private remoteUrl: RemoteUrl;
  private run: GitRunner;

  constructor(home: string, token: string, remoteUrl: RemoteUrl = defaultRemoteUrl, run: GitRunner = defaultGit) {
    this.home = home;
    this.token = token;
    this.remoteUrl = remoteUrl;
    this.run = run;
  }

  private g(cwd: string, args: string[]) {
    return this.run(cwd, args, { token: this.token });
  }

  private async clone(repo: string, dest: string): Promise<void> {
    await mkdir(join(dest, '..'), { recursive: true });
    await this.g(this.home, ['clone', this.remoteUrl(repo), dest]);
  }

  async mirrorFor(repo: string): Promise<string> {
    const dir = join(this.home, 'repos', dirName(repo));
    if (await exists(join(dir, '.git'))) {
      await this.g(dir, ['fetch', 'origin', '--prune']);
      await this.g(dir, ['remote', 'set-head', 'origin', '-a']);
    } else {
      await this.clone(repo, dir);
    }
    const ref = (await this.g(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).stdout.trim();
    await this.g(dir, ['checkout', '-f', '--detach', ref]);
    await this.g(dir, ['reset', '--hard', ref]);
    await this.g(dir, ['clean', '-fdx']);
    return dir;
  }

  async taskWorkspace(taskId: string, repo: string, branch: string, base: string): Promise<string> {
    const dir = join(this.home, 'workspaces', dirName(repo), taskId);
    if (await exists(join(dir, '.git'))) {
      await this.g(dir, ['fetch', 'origin']);
      await this.g(dir, ['checkout', branch]);
    } else {
      await this.clone(repo, dir);
      await this.g(dir, ['checkout', '-B', branch, `origin/${base}`]);
    }
    return dir;
  }

  // Locate a task dir by scanning <home>/workspaces/*/<taskId>, so it survives restarts.
  private async findTaskDir(taskId: string): Promise<string | null> {
    const root = join(this.home, 'workspaces');
    let owners: string[];
    try {
      owners = await readdir(root);
    } catch {
      return null;
    }
    for (const o of owners) {
      const candidate = join(root, o, taskId);
      if (await exists(join(candidate, '.git'))) return candidate;
    }
    return null;
  }

  private async requireTaskDir(taskId: string): Promise<string> {
    const dir = await this.findTaskDir(taskId);
    if (!dir) throw new Error(`no workspace for task "${taskId}"`);
    return dir;
  }

  async reviewWorktree(taskId: string): Promise<string> {
    const dir = await this.requireTaskDir(taskId);
    const path = `${dir}-review`;
    await this.dropWorktree(dir, path);
    await this.g(dir, ['worktree', 'add', '--detach', path, 'HEAD']);
    return path;
  }

  private async dropWorktree(dir: string, path: string): Promise<void> {
    if (await exists(path)) {
      await this.g(dir, ['worktree', 'remove', '--force', path]).catch(() => {});
      await rm(path, { recursive: true, force: true });
    }
    await this.g(dir, ['worktree', 'prune']);
  }

  async removeReviewWorktree(taskId: string): Promise<void> {
    const dir = await this.findTaskDir(taskId);
    if (!dir) return;
    await this.dropWorktree(dir, `${dir}-review`);
  }

  async push(taskId: string, branch: string): Promise<void> {
    if (!branch.startsWith('heimdall/')) {
      throw new Error(`refusing to push "${branch}": only heimdall/* branches may be pushed`);
    }
    assertHeimdallBranch(branch);
    const dir = await this.requireTaskDir(taskId);
    await this.g(dir, ['push', '--set-upstream', 'origin', `${branch}:${branch}`]);
  }

  async hasNewCommits(taskId: string, base: string): Promise<boolean> {
    const dir = await this.requireTaskDir(taskId);
    const { stdout } = await this.g(dir, ['rev-list', '--count', `origin/${base}..HEAD`]);
    return Number(stdout.trim()) > 0;
  }

  async remove(taskId: string): Promise<void> {
    const dir = await this.findTaskDir(taskId);
    if (dir) {
      await rm(`${dir}-review`, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
    await rm(join(this.home, 'tmp', taskId), { recursive: true, force: true });
  }

  tmpDir(taskId: string): string {
    const dir = join(this.home, 'tmp', taskId);
    mkdirSync(dir, { recursive: true });
    return dir;
  }
}
