import type { RepoSource } from '../../src/repos/repoRegistry.ts';

/** A fixed set of repos the "token" can reach, for tests that do not exercise the GitHub refresh. */
export function staticRepos(repos: string[]): RepoSource {
  return {
    list: () => [...repos].sort(),
    includes: (repo) => repos.includes(repo),
    refresh: async () => [...repos].sort(),
  };
}
