// Second line of defence behind the OS sandbox: a conservative denylist for
// agent Bash commands. It errs on the side of blocking (fail closed); a false
// positive costs the agent a retry, a false negative could cost the owner.
//
// Splitting is deliberately not quote-aware: `git commit -m "a; git push"` is
// blocked. That is accepted over trying to parse shell quoting correctly.

export type DenyResult = { denied: false } | { denied: true; rule: string; reason: string };

const ALLOW: DenyResult = { denied: false };
const deny = (rule: string, reason: string): DenyResult => ({ denied: true, rule, reason });
const GIT_DIR_WRITE: DenyResult = { denied: true, rule: 'git-dir-write', reason: 'writing into .git (hooks, config) is not allowed' };
const DYNAMIC = (what: string): DenyResult =>
  deny('dynamic-command', `${what} comes from a variable, substitution or expansion and cannot be checked`);

// Stands in for the output of `$(...)`, `<(...)`, `>(...)` and backticks in
// the enclosing command, so `git $(echo push)` is seen as `git <dynamic>`.
const MARK = '\u0001';

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'fish']);
const PRIVILEGE = new Set(['sudo', 'doas', 'su', 'pkexec']);
// Words that may precede the real command without changing what runs.
const KEYWORDS = new Set(['{', '}', '!', 'if', 'then', 'else', 'elif', 'while', 'until', 'do', 'builtin', 'nohup']);
// Prefixes that take their own options before the command (`exec -a name cmd`).
const OPTION_PREFIXES = new Set(['command', 'exec', 'time']);
// Wrappers whose leading options/numbers we skip before the wrapped command.
const WRAPPERS = new Set(['timeout', 'nice', 'ionice', 'stdbuf', 'xargs', 'setsid', 'chronic', 'unbuffer', 'flock']);
const WRAPPER_ARG_FLAGS = new Set(['-n', '-I', '-L', '-P', '-d', '-E', '-s', '-a', '-k', '-c', '-i', '-o', '-e', '-t']);
const WATCH_ARG_FLAGS = new Set(['-n', '--interval']);
const ENV_ARG_FLAGS = new Set(['-u', '--unset', '-C', '--chdir']);
const GIT_ARG_FLAGS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path']);

const SECRET_PATTERNS: RegExp[] = [
  /(^|[^\w.-])\.ssh(?![\w-])/,
  /(^|[^\w.-])\.heimdall(?![\w-])/,
  /(^|[^\w.-])\.config\/gh(?![\w-])/,
  /(^|[^\w.-])\.aws(?![\w-])/,
  /(^|[^\w.-])\.netrc(?![\w-])/,
  /\/proc\/[^\s/]+\/environ/,
];
const SECRET_DIRS = ['.ssh', '.heimdall', '.aws', '.netrc'];

// Git config that Heimdall's own (unsandboxed, token-carrying) git would act on,
// or that runs a program. Thor may still set e.g. user.name.
const DANGEROUS_GIT_KEYS: RegExp[] = [
  /^core\.(hookspath|fsmonitor|sshcommand|gitproxy|askpass|worktree|editor|pager)$/i,
  /^diff\.external$/i,
  /^(diff|merge|filter)\..+\.(textconv|command|driver|clean|smudge|process)$/i,
  /^include(if\..*)?\.path$/i,
  /^http\.(.*\.)?(proxy|sslverify|sslcainfo|sslcapath|sslcert|sslkey)$/i,
  /^uploadpack\./i,
];
// Commands whose arguments may name a file they write.
const FILE_WRITERS = new Set(['tee', 'cp', 'mv', 'ln', 'install', 'chmod', 'truncate', 'dd', 'rsync']);

const isAssignment = (t: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*=/.test(t);
const basename = (t: string): string => t.slice(t.lastIndexOf('/') + 1);
// Shell quoting and backslash escapes do not change which program runs.
const unquote = (t: string): string => t.replace(/["'\\]/g, '');
// Does a path (as written in the command) have a `.git` component? With `globs`, a
// glob component that can match `.git` counts too (bash expands redirection targets).
const namesDotGit = (t: string, globs = false): boolean => unquote(t).replace(/^[a-z]+=/, '').split('/')
  .some((c) => c === '.git' || (globs && /[*?[]/.test(c) && canName(c, '.git')));
// A word whose value is only known at run time: variables, substitutions,
// brace expansion and globs.
const isDynamic = (t: string): boolean => /[$`{}[\]*?]/.test(t) || t.includes(MARK);

// `\<newline>` is a line continuation: the shell joins the lines.
const joinContinuations = (command: string): string => command.replace(/\\\r?\n/g, ' ');

function segments(command: string): string[] {
  let s = command.replace(/\$\(|<\(|>\(/g, ` ${MARK}\n`);
  let out = '';
  let inBacktick = false;
  for (const ch of s) {
    if (ch === '`') {
      out += inBacktick ? '\n' : ` ${MARK}\n`;
      inBacktick = !inBacktick;
    } else {
      out += ch;
    }
  }
  s = out;
  // `&` in `2>&1` / `&>file` and `|` in `>|file` are part of a redirection,
  // not separators.
  return s.split(/&&|\|\||(?<![<>])&(?!>)|(?<!>)\||[;\n()]/);
}

// Splits one segment into shell words the way bash does: quotes and
// backslashes group and are removed (`exec -a "x y" git`, `git -C 'a b' push`),
// `$'..'` / `$".."` are quotes too. Unquoted redirections can sit anywhere in
// a simple command (`>out git push`, `> "a b" git push`, `git 2>/dev/null push`,
// `git push>out`); they are dropped together with their target word.
// `$name` and `${..}` stay in the word as literal text, so callers see `$` and
// treat the word as dynamic.
function shellWords(s: string): string[] {
  const words: string[] = [];
  let word = '';
  let started = false; // '' is a word too
  let dropNext = false;
  const flush = (): void => {
    if (started) {
      if (dropNext) dropNext = false;
      else words.push(word);
    }
    word = '';
    started = false;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (/\s/.test(c)) {
      flush();
    } else if (c === "'" || (c === '$' && s[i + 1] === "'")) {
      if (c === '$') i++;
      const ansi = c === '$';
      started = true;
      for (i++; i < s.length && s[i] !== "'"; i++) {
        if (ansi && s[i] === '\\' && i + 1 < s.length) word += s[++i];
        else word += s[i];
      }
    } else if (c === '"' || (c === '$' && s[i + 1] === '"')) {
      if (c === '$') i++;
      started = true;
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === '\\' && i + 1 < s.length && /["\\$`\n]/.test(s[i + 1])) word += s[++i];
        else word += s[i];
      }
    } else if (c === '\\') {
      started = true;
      if (i + 1 < s.length) word += s[++i];
    } else if (c === '<' || c === '>' || (c === '&' && s[i + 1] === '>')) {
      if (started && /^\d+$/.test(word)) {
        word = ''; // file descriptor number: part of the redirection
        started = false;
      } else {
        flush();
      }
      while (i + 1 < s.length && /[<>&|]/.test(s[i + 1])) i++;
      dropNext = true; // the next word (adjacent or after spaces) is the target
    } else {
      word += c;
      started = true;
    }
  }
  flush();
  return words;
}

const tokenize = shellWords;

// A command name we cannot know statically (`$GIT push`, `$(which git) push`).
const DYNAMIC_COMMAND = /(^|[;&|\n(`{]|\$\(|<\(|>\(|\b(?:then|do|else|command|exec|eval|env|sudo)\s)\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*["']?[$`]/;
// ANSI-C quoting escapes that can spell arbitrary characters (`$'\x70ush'`).
const ANSI_C_ESCAPE = /\$'[^']*\\(?:x|u|U|c|[0-7])/;

// Nested `bash -c` / `env -S` scripts deeper than this are denied outright.
const MAX_DEPTH = 4;

export function checkCommand(input: string): DenyResult {
  return checkScript(input, 0);
}

function checkScript(input: string, depth: number): DenyResult {
  if (depth > MAX_DEPTH) return DYNAMIC('deeply nested shell script');
  const command = joinContinuations(input);
  if (SECRET_PATTERNS.some((re) => re.test(command) || re.test(unquote(command))) || mentionsSecretPath(command)) {
    return deny('secret-paths', 'command mentions a credential or secret location');
  }
  const segs = segments(command).map(tokenize).filter((t) => t.length > 0);
  const commands = segs.map((t) => stripPrefixes(t));
  const names = commands.map((c) => (c.length > 0 ? basename(c[0]) : ''));
  // `sudo bash` still runs bash
  const runs = commands.map((c) => basename((PRIVILEGE.has(basename(c[0] ?? '')) ? c.slice(1).find((a) => !a.startsWith('-')) : c[0]) ?? ''));
  if (names.some((n) => n === 'curl' || n === 'wget') && runs.some((n) => SHELLS.has(n) || n === 'source' || n === '.')) {
    return deny('curl-pipe-sh', 'downloading and executing a script is not allowed');
  }
  for (const m of command.matchAll(/>+\|?\s*([^\s;&|<>()]+)/g)) {
    if (namesDotGit(m[1], true)) return GIT_DIR_WRITE;
  }
  if (DYNAMIC_COMMAND.test(command)) return DYNAMIC('command name');
  if (ANSI_C_ESCAPE.test(command)) return DYNAMIC("$'...' escape");
  for (const c of commands) {
    const r = checkSimple(c, depth);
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
    if (OPTION_PREFIXES.has(head)) {
      let i = 1;
      while (i < t.length && t[i].startsWith('-')) {
        i += head === 'exec' && /^-[a-z]*a$/.test(t[i]) ? 2 : 1; // exec -a <name>
      }
      t = t.slice(i);
      continue;
    }
    const name = basename(head);
    if (name === 'env') {
      const rest = stripEnvOptions(t.slice(1));
      if (rest.length === 0) return ['env'];
      t = rest;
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

// Skips env's options and assignments. `-S`/`--split-string` makes env split
// its argument into the command line, so the split string IS the command:
// after unquoting it is simply the following tokens.
function stripEnvOptions(t: string[]): string[] {
  let i = 0;
  while (i < t.length && (t[i].startsWith('-') || isAssignment(t[i]))) {
    const a = t[i];
    if (a === '--split-string' || a === '-S') return [...shellWords(t[i + 1] ?? ''), ...t.slice(i + 2)];
    if (a.startsWith('--split-string=')) return [...shellWords(a.slice('--split-string='.length)), ...t.slice(i + 1)];
    const s = /^-[A-Za-z0-9]*S/.exec(a);
    if (s !== null && !a.startsWith('--')) {
      const rest = a.slice(s[0].length);
      return rest === '' ? [...shellWords(t[i + 1] ?? ''), ...t.slice(i + 2)] : [...shellWords(rest), ...t.slice(i + 1)];
    }
    i += ENV_ARG_FLAGS.has(a) ? 2 : 1;
  }
  return t.slice(i);
}

function checkSimple(cmd: string[], depth: number): DenyResult {
  if (cmd.length === 0) return ALLOW;
  if (cmd[0] !== '[' && cmd[0] !== '[[' && isDynamic(cmd[0])) return DYNAMIC('command name');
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
  if ((FILE_WRITERS.has(name) || (name === 'sed' && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))))
    && args.some((a) => namesDotGit(a))) return GIT_DIR_WRITE;
  if (name === 'rm') return checkRm(args);

  // `eval "..."` / `watch [opts] "..."`: the shell joins the words with spaces
  // and runs the result as a script; check it as one.
  if (name === 'eval') return checkScript(args.join(' '), depth + 1);
  if (name === 'watch') {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) i += WATCH_ARG_FLAGS.has(args[i]) ? 2 : 1;
    return checkScript(args.slice(i).join(' '), depth + 1);
  }

  // `bash -c "..."`: the word after -c is a whole script; check it as one.
  if (SHELLS.has(name)) {
    const c = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
    if (c >= 0) {
      let inner = args.slice(c + 1);
      if (inner[0] === '--') inner = inner.slice(1);
      return inner.length === 0 ? ALLOW : checkScript(inner[0], depth + 1);
    }
  }
  return ALLOW;
}

function checkGit(args: string[]): DenyResult {
  let i = 0;
  const configs: string[] = [];
  while (i < args.length && args[i].startsWith('-')) {
    const a = args[i];
    if (isDynamic(a)) return DYNAMIC('git option');
    if (a === '-c' && i + 1 < args.length) configs.push(args[i + 1]);
    if (a.startsWith('-c') && a.length > 2) configs.push(a.slice(2));
    if (GIT_ARG_FLAGS.has(a) && i + 1 < args.length && isDynamic(args[i + 1])) return DYNAMIC('git option');
    i += GIT_ARG_FLAGS.has(a) ? 2 : 1;
  }
  for (const c of configs) {
    const r = checkGitConfigKey(c);
    if (r.denied) return r;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (sub === undefined) return ALLOW;
  if (isDynamic(sub)) return DYNAMIC('git subcommand');

  if (sub === 'push' || sub === 'send-pack' || sub === 'http-push') return deny('git-push', 'agents may not push; Heimdall pushes');
  if ((sub === 'remote' || sub === 'branch' || sub === 'config') && rest.some(isDynamic)) return DYNAMIC(`git ${sub} argument`);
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
    if (rest.some((a) => a === '-e' || a === '--edit' || a === 'edit')) return deny('git-config-exec', 'editing git config interactively is not allowed');
    if (isGitConfigRead(rest)) return ALLOW;
    for (const a of rest) {
      const r = checkGitConfigKey(a);
      if (r.denied) return r;
    }
  }
  return ALLOW;
}

// Reading config changes nothing. Old flag forms (`--get`) and new subcommands (`get`) both count; any
// write action in the same call (git would reject the mix anyway) keeps it a write.
const GIT_CONFIG_READS = new Set(['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--get-color', '--get-colorbool', '-l', '--list']);
const GIT_CONFIG_WRITES = new Set([
  '--add', '--replace-all', '--unset', '--unset-all', '--rename-section', '--remove-section', '-e', '--edit',
]);
const GIT_CONFIG_READ_SUBCOMMANDS = new Set(['get', 'list']);
function isGitConfigRead(rest: string[]): boolean {
  if (rest.some((a) => GIT_CONFIG_WRITES.has(a))) return false;
  const first = rest.find((a) => !a.startsWith('-'));
  if (first !== undefined && GIT_CONFIG_READ_SUBCOMMANDS.has(first)) return true;
  if (first !== undefined && /^(set|unset|rename-section|remove-section|edit)$/.test(first)) return false;
  return rest.some((a) => GIT_CONFIG_READS.has(a));
}

// Git config keys are case-insensitive.
function checkGitConfigKey(s: string): DenyResult {
  if (/credential/i.test(s) || /^url\..*insteadof/i.test(s)) {
    return deny('git-config-cred', 'changing git credential or URL rewrite config is not allowed');
  }
  if (/^remote\./i.test(s)) return deny('git-remote', 'changing git remotes is not allowed');
  if (/^alias\./i.test(s)) return deny('git-push', 'git aliases could hide a push');
  const key = s.split('=')[0]!;
  if (DANGEROUS_GIT_KEYS.some((re) => re.test(key))) {
    return deny('git-config-exec', 'git config that runs programs or redirects Heimdall\'s git is not allowed');
  }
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
  // Plain `*`/`?` globs (`rm -rf dist/*`) stay allowed: without a leading `/`,
  // `~` or `..` they expand inside the working directory, and bash never
  // matches `.`/`..` with them unless a component starts with a literal dot
  // (`.*` on older bash), which is denied.
  const outside = (t: string): boolean =>
    t.startsWith('/') ||
    t.startsWith('~') ||
    /[$`{}[\]]/.test(t) ||
    t.includes(MARK) ||
    t.split('/').some((c) => c === '..' || (c.startsWith('.') && /[*?]/.test(c)));
  if (targets.some(outside)) return deny('rm-outside', 'recursive/forced rm outside the workspace is not allowed');
  return ALLOW;
}

// ---- secret paths through quoting, brace expansion and globs ----------------
//
// `~/.s''sh`, `~/.ss[h]`, `~/.{ssh,x}` and `/proc/self/env*` all reach the same
// files as the literal paths. Words are lexed the way the shell sees them:
// quoted and backslash-escaped characters become escaped (literal) glob
// characters, so `sed 's/.*//'` is not mistaken for a glob. Parameter
// expansions and substitutions (`${x}`, `$x`, `$(..)`, backticks, escapes in
// `$'..'`) become EXP, which matches anything, a leading dot included.
const EXP = '\u0002';

function lexWords(command: string): string[] {
  const words: string[] = [];
  let word = '';
  let quote: '' | "'" | '"' = '';
  const lit = (c: string): string => (/[*?[\]{},\\]/.test(c) ? `\\${c}` : c);
  const flush = (): void => {
    if (word !== '') words.push(word);
    word = '';
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") {
      if (c === "'") quote = '';
      else word += lit(c);
    } else if (c === '$' && /[A-Za-z0-9_{(@*#?$!-]/.test(command[i + 1] ?? '')) {
      // parameter expansion / command substitution: value unknown, may be empty
      word += EXP;
      const n = command[i + 1];
      if (n === '{') {
        const close = command.indexOf('}', i + 2);
        i = close < 0 ? command.length : close;
      } else if (n === '(') {
        flush(); // the substitution's own words are lexed as they come
      } else if (/[A-Za-z_]/.test(n)) {
        while (/[A-Za-z0-9_]/.test(command[i + 1] ?? '')) i++;
      } else {
        i++;
      }
    } else if (quote === '"') {
      if (c === '"') quote = '';
      else if (c === '\\' && i + 1 < command.length) word += lit(command[++i]);
      else word += lit(c);
    } else if (c === "'" || c === '"') {
      quote = c;
    } else if (c === '$' && command[i + 1] === "'") {
      // ANSI-C quoting: any escape could spell any character
      for (i += 2; i < command.length && command[i] !== "'"; i++) {
        if (command[i] === '\\') {
          // `\x73`, `\u0073`, `\163`, `\cA`: swallow the whole escape
          word += EXP;
          i++;
          while (/[0-9A-Fa-f]/.test(command[i + 1] ?? '') && command[i + 1] !== "'") i++;
        } else word += lit(command[i]);
      }
    } else if (c === '$' && command[i + 1] === '"') {
      quote = '"';
      i++;
    } else if (c === '\\' && i + 1 < command.length) {
      word += lit(command[++i]);
    } else if (c === '`') {
      word += EXP;
      flush();
    } else if (/[\s;&|()<>=:]/.test(c)) {
      flush();
    } else {
      word += c;
    }
  }
  flush();
  return words;
}

// Expands unescaped `{a,b}` (textually, like bash). Too many results → `.*`,
// which matches every secret name (fail closed).
function expandBraces(p: string, budget = { n: 256 }): string[] {
  let open = -1;
  let depth = 0;
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '\\') {
      i++;
    } else if (c === '{') {
      if (depth === 0) open = i;
      depth++;
    } else if (c === '}' && depth > 0) {
      depth--;
      if (depth === 0) {
        const body = p.slice(open + 1, i);
        const alts = splitTopLevelCommas(body);
        if (alts.length < 2) continue;
        const out: string[] = [];
        for (const alt of alts) {
          for (const e of expandBraces(p.slice(0, open) + alt + p.slice(i + 1), budget)) {
            if (--budget.n < 0) return ['.*'];
            out.push(e);
          }
        }
        return out;
      }
    }
  }
  return [p];
}

function splitTopLevelCommas(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

const escapeRe = (c: string): string => c.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');

function globToRegExp(p: string): RegExp {
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '\\' && i + 1 < p.length) re += escapeRe(p[++i]);
    else if (c === '*' || c === EXP) re += '.*';
    else if (c === '?') re += '.';
    else if (c === '[') {
      const close = p.indexOf(']', i + 2);
      if (close < 0) {
        re += '\\[';
        continue;
      }
      let body = p.slice(i + 1, close);
      const negate = body.startsWith('!') || body.startsWith('^');
      if (negate) body = body.slice(1);
      re += `[${negate ? '^' : ''}${body.replace(/\\(.)/g, '$1').replace(/[\]\\^]/g, '\\$&')}]`;
      i = close;
    } else re += escapeRe(c);
  }
  return new RegExp(`^${re}$`);
}

// Can path component `comp` (a glob pattern) name `name`? Globs only match a
// leading dot when the pattern starts with a literal one; an expansion can
// produce one. A component that is nothing but an expansion (`$HOME`) is
// unknowable and not judged here.
function canName(comp: string, name: string): boolean {
  if (comp.split(EXP).join('') === '') return false;
  if (name.startsWith('.') && !comp.startsWith('.') && !comp.startsWith('\\.') && !comp.startsWith(EXP)) return false;
  return globToRegExp(comp).test(name);
}

function mentionsSecretPath(command: string): boolean {
  for (const word of lexWords(command)) {
    for (const expanded of expandBraces(word)) {
      const comps = expanded.split(/\\?\//);
      for (let i = 0; i < comps.length; i++) {
        const c = comps[i];
        if (SECRET_DIRS.some((d) => canName(c, d))) return true;
        if (canName(c, '.config') && i + 1 < comps.length && canName(comps[i + 1], 'gh')) return true;
        if (i === 1 && comps[0] === '' && canName(c, 'proc') && comps.slice(2).some((x) => canName(x, 'environ'))) return true;
      }
    }
  }
  return false;
}
