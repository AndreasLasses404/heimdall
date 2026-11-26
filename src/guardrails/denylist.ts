// Second line of defence behind the OS sandbox: a conservative denylist for
// agent Bash commands. It errs on the side of blocking (fail closed); a false
// positive costs the agent a retry, a false negative could cost the owner.
//
// Splitting is deliberately not quote-aware: `git commit -m "a; git push"` is
// blocked. That is accepted over trying to parse shell quoting correctly.

export type DenyResult = { denied: false } | { denied: true; rule: string; reason: string };

const ALLOW: DenyResult = { denied: false };
const deny = (rule: string, reason: string): DenyResult => ({ denied: true, rule, reason });

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'fish']);
const PRIVILEGE = new Set(['sudo', 'doas', 'su', 'pkexec']);
// Words that may precede the real command without changing what runs.
const KEYWORDS = new Set(['{', '}', '!', 'if', 'then', 'else', 'elif', 'while', 'until', 'do', 'time', 'command', 'exec', 'builtin', 'eval', 'nohup']);
// Wrappers whose leading options/numbers we skip before the wrapped command.
const WRAPPERS = new Set(['timeout', 'nice', 'ionice', 'stdbuf', 'xargs', 'setsid', 'chronic', 'unbuffer', 'watch', 'flock']);
const WRAPPER_ARG_FLAGS = new Set(['-n', '-I', '-L', '-P', '-d', '-E', '-s', '-a', '-k', '-c', '-i', '-o', '-e', '-t']);
const ENV_ARG_FLAGS = new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string']);
const GIT_ARG_FLAGS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path']);

const SECRET_PATTERNS: RegExp[] = [
  /(^|[^\w.-])\.ssh(?![\w-])/,
  /(^|[^\w.-])\.heimdall(?![\w-])/,
  /(^|[^\w.-])\.config\/gh(?![\w-])/,
  /(^|[^\w.-])\.aws(?![\w-])/,
  /(^|[^\w.-])\.netrc(?![\w-])/,
  /\/proc\/[^\s/]+\/environ/,
];

const isAssignment = (t: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*=/.test(t);
const basename = (t: string): string => t.slice(t.lastIndexOf('/') + 1);
// Shell quoting and backslash escapes do not change which program runs.
const unquote = (t: string): string => t.replace(/["'\\]/g, '');

function segments(command: string): string[] {
  return command.split(/\$\(|<\(|>\(|`|&&|\|\||[;&|\n()]/);
}

function tokenize(segment: string): string[] {
  return segment.trim().split(/\s+/).map(unquote).filter((t) => t !== '');
}

// A command name we cannot know statically (`$GIT push`, `$(which git) push`).
const DYNAMIC_COMMAND = /(^|[;&|\n(`{]|\$\(|<\(|>\(|\b(?:then|do|else|command|exec|eval|env|sudo)\s)\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*["']?[$`]/;

export function checkCommand(command: string): DenyResult {
  for (const re of SECRET_PATTERNS) {
    if (re.test(command)) return deny('secret-paths', 'command mentions a credential or secret location');
  }
  const segs = segments(command).map(tokenize).filter((t) => t.length > 0);
  const commands = segs.map(stripPrefixes);
  const names = commands.map((c) => (c.length > 0 ? basename(c[0]) : ''));
  // `sudo bash` still runs bash
  const runs = commands.map((c) => basename((PRIVILEGE.has(basename(c[0] ?? '')) ? c.slice(1).find((a) => !a.startsWith('-')) : c[0]) ?? ''));
  if (names.some((n) => n === 'curl' || n === 'wget') && runs.some((n) => SHELLS.has(n) || n === 'source' || n === '.')) {
    return deny('curl-pipe-sh', 'downloading and executing a script is not allowed');
  }
  if (DYNAMIC_COMMAND.test(command)) {
    return deny('dynamic-command', 'command name comes from a variable or substitution and cannot be checked');
  }
  for (const c of commands) {
    const r = checkSimple(c, 0);
    if (r.denied) return r;
  }
  return ALLOW;
}

// Drops env assignments, keywords, `env [opts]` and wrappers in front of the
// real command. An `env` with nothing after it is returned as ['env'].
function stripPrefixes(tokens: string[]): string[] {
  let t = tokens;
  for (;;) {
    if (t.length === 0) return t;
    const head = t[0];
    if (isAssignment(head) || KEYWORDS.has(head)) {
      t = t.slice(1);
      continue;
    }
    const name = basename(head);
    if (name === 'env') {
      let i = 1;
      while (i < t.length && (t[i].startsWith('-') || isAssignment(t[i]))) {
        i += ENV_ARG_FLAGS.has(t[i]) ? 2 : 1;
      }
      if (i >= t.length) return ['env'];
      t = t.slice(i);
      continue;
    }
    if (WRAPPERS.has(name)) {
      let i = 1;
      while (i < t.length && (t[i].startsWith('-') || /^\d+(\.\d+)?[smhd]?$/.test(t[i]))) {
        i += WRAPPER_ARG_FLAGS.has(t[i]) ? 2 : 1;
      }
      t = t.slice(i);
      continue;
    }
    return t;
  }
}

function checkSimple(cmd: string[], depth: number): DenyResult {
  if (cmd.length === 0) return ALLOW;
  const name = basename(cmd[0]);
  const args = cmd.slice(1);

  if (PRIVILEGE.has(name)) return deny('sudo', 'privilege escalation is not allowed');
  if (name === 'gh') return deny('gh-cli', 'the GitHub CLI is not available to agents');
  if (name === 'printenv') return deny('env-dump', 'dumping the environment is not allowed');
  if (name === 'env' && args.length === 0) return deny('env-dump', 'dumping the environment is not allowed');
  if (name === 'set' && args.length === 0) return deny('env-dump', 'dumping the environment is not allowed');
  if ((name === 'export' || name === 'declare' || name === 'typeset') && args.every((a) => a.startsWith('-'))) {
    return deny('env-dump', 'dumping the environment is not allowed');
  }
  if (name === 'git') return checkGit(args);
  if (name === 'rm') return checkRm(args);

  // `bash -c "..."`: the quoted string is the command (already split and
  // unquoted by the caller's tokenizer), so check what follows the -c flag.
  if (SHELLS.has(name) && depth < 4) {
    const c = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
    if (c >= 0) {
      const inner = args.slice(c + 1);
      return checkSimple(stripPrefixes(inner), depth + 1);
    }
  }
  return ALLOW;
}

function checkGit(args: string[]): DenyResult {
  let i = 0;
  const configs: string[] = [];
  while (i < args.length && args[i].startsWith('-')) {
    const a = args[i];
    if (a === '-c' && i + 1 < args.length) configs.push(args[i + 1]);
    if (a.startsWith('-c') && a.length > 2) configs.push(a.slice(2));
    i += GIT_ARG_FLAGS.has(a) ? 2 : 1;
  }
  for (const c of configs) {
    const r = checkGitConfigKey(c);
    if (r.denied) return r;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (sub === undefined) return ALLOW;

  if (sub === 'push' || sub === 'send-pack' || sub === 'http-push') return deny('git-push', 'agents may not push; Heimdall pushes');
  if (sub === 'remote') {
    const action = rest.find((a) => !a.startsWith('-'));
    if (action !== undefined && ['add', 'set-url', 'remove', 'rm', 'rename'].includes(action)) {
      return deny('git-remote', 'changing git remotes is not allowed');
    }
  }
  if (sub === 'branch' && rest.some((a) => a === '--delete' || a.startsWith('--del') || /^-[a-zA-Z]*[dD][a-zA-Z]*$/.test(a))) {
    return deny('git-branch-delete', 'deleting branches is not allowed');
  }
  if (sub === 'reset' && rest.some((a) => a.startsWith('--ha'))) {
    const refs = rest.filter((a) => !a.startsWith('-'));
    if (refs.some((r) => r !== 'HEAD')) return deny('git-reset-hard', 'hard reset to a ref other than HEAD is not allowed');
  }
  if (sub === 'config') {
    for (const a of rest) {
      const r = checkGitConfigKey(a);
      if (r.denied) return r;
    }
  }
  return ALLOW;
}

// Git config keys are case-insensitive.
function checkGitConfigKey(s: string): DenyResult {
  if (/credential/i.test(s) || /^url\..*insteadof/i.test(s)) {
    return deny('git-config-cred', 'changing git credential or URL rewrite config is not allowed');
  }
  if (/^remote\./i.test(s)) return deny('git-remote', 'changing git remotes is not allowed');
  if (/^alias\./i.test(s)) return deny('git-push', 'git aliases could hide a push');
  return ALLOW;
}

function checkRm(args: string[]): DenyResult {
  let recursiveOrForce = false;
  const targets: string[] = [];
  let endOfOptions = false;
  for (const a of args) {
    if (!endOfOptions && a === '--') {
      endOfOptions = true;
    } else if (!endOfOptions && a.startsWith('--')) {
      if (a === '--recursive' || a === '--force') recursiveOrForce = true;
    } else if (!endOfOptions && a.startsWith('-') && a.length > 1) {
      if (/[rRf]/.test(a)) recursiveOrForce = true;
    } else {
      targets.push(a);
    }
  }
  if (!recursiveOrForce) return ALLOW;
  const outside = (t: string): boolean =>
    t.startsWith('/') || t.startsWith('~') || t.startsWith('$') || t.split('/').includes('..');
  if (targets.some(outside)) return deny('rm-outside', 'recursive/forced rm outside the workspace is not allowed');
  return ALLOW;
}
