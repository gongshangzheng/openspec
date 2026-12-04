export interface GuardHookDeny {
  readonly decision: 'deny';
  readonly reason: string;
}

export type GuardHookResult = GuardHookDeny | Record<string, never>;

export const GUARD_HOOK_DENY_REASON =
  'Bare git worktree add is blocked. Use openspec worktree add or the openspec_worktree_add MCP tool so the worktree root, change binding, and remote pairing are recorded.';

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function commandStrings(input: unknown): string[] {
  const root = record(input);
  const toolCall = record(root?.toolCall);
  if (!toolCall || typeof toolCall.name !== 'string') return [];
  const args = record(toolCall.args);
  if (!args) return [];
  if (toolCall.name === 'run_command') {
    return typeof args.CommandLine === 'string' ? [args.CommandLine] : [];
  }
  if (toolCall.name === 'mcp_agy-fast_fast_run_checks') {
    if (!Array.isArray(args.commands)) return [];
    return args.commands.flatMap((item) => {
      if (typeof item === 'string') return [item];
      const entry = record(item);
      return typeof entry?.command === 'string' ? [entry.command] : [];
    });
  }
  return [];
}

/** Split a shell command line into simple-command word lists. */
function shellSegments(command: string): string[][] {
  const segments: string[][] = [];
  let words: string[] = [];
  let word = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let comment = false;

  const flushWord = () => {
    if (word.length > 0) {
      words.push(word);
      word = '';
    }
  };
  const flushSegment = () => {
    flushWord();
    if (words.length > 0) {
      segments.push(words);
      words = [];
    }
  };

  for (let index = 0; index < command.length; index += 1) {
    const ch = command[index]!;
    if (comment) {
      if (ch === '\n') {
        comment = false;
        flushSegment();
      }
      continue;
    }
    if (escaped) {
      word += ch;
      escaped = false;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"') {
        escaped = true;
      } else {
        word += ch;
      }
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && word.length === 0) {
      comment = true;
      continue;
    }
    if (/\s/u.test(ch)) {
      flushWord();
      if (ch === '\n') flushSegment();
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '(' || ch === ')') {
      flushSegment();
      const next = command[index + 1];
      if ((ch === ';' && next === ';') || ((ch === '|' || ch === '&') && next === ch)) {
        index += 1;
      }
      continue;
    }
    word += ch;
  }
  flushSegment();
  return segments;
}

const WRAPPERS = new Set(['sudo', 'command', 'exec', 'nohup', 'time', 'builtin', 'env']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const GIT_VALUE_OPTIONS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--exec-path',
  '--super-prefix',
  '--config-env',
]);
const WRAPPER_VALUE_OPTIONS = new Set([
  '-u',
  '-g',
  '-p',
  '-C',
  '-h',
  '-e',
  '--user',
  '--group',
  '--prompt',
  '--chdir',
  '--unset',
  '--set',
]);

function commandName(token: string): string {
  return (token.split(/[\\/]/u).pop() ?? token).toLowerCase();
}

function stripWrappers(words: readonly string[]): string[] {
  const rest = [...words];
  for (;;) {
    while (rest.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(rest[0]!)) {
      rest.shift();
    }
    if (rest.length === 0) return rest;
    if (!WRAPPERS.has(commandName(rest[0]!))) return rest;
    rest.shift();
    while (rest.length > 0 && rest[0]!.startsWith('-')) {
      const option = rest.shift()!;
      if (WRAPPER_VALUE_OPTIONS.has(option) && rest.length > 0) rest.shift();
    }
  }
}

function isGitWorktreeAdd(args: readonly string[]): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!;
    if (token === 'worktree') return args[index + 1] === 'add';
    if (GIT_VALUE_OPTIONS.has(token)) {
      index += 1;
      continue;
    }
    if (
      (token.startsWith('-C') && token.length > 2) ||
      (token.startsWith('-c') && token.length > 2) ||
      (token.startsWith('--') && token.includes('='))
    ) {
      continue;
    }
    if (token.startsWith('-')) continue;
    return false;
  }
  return false;
}

function isDeniedWords(words: readonly string[]): boolean {
  const rest = stripWrappers(words);
  if (rest.length === 0) return false;
  const name = commandName(rest[0]!);
  if (name === 'openspec') return false;
  if (SHELLS.has(name)) {
    const flag = rest.indexOf('-c');
    return flag !== -1 && rest[flag + 1] !== undefined && commandDenied(rest[flag + 1]!);
  }
  return name === 'git' && isGitWorktreeAdd(rest.slice(1));
}

function commandDenied(command: string): boolean {
  return shellSegments(command).some(isDeniedWords);
}

/**
 * Evaluate one Antigravity PreToolUse payload. Only bare `git worktree add`
 * invocations are denied; every other input returns an empty passthrough object.
 * This function never returns an explicit allow decision.
 */
export function evaluateGuardHook(input: unknown): GuardHookResult {
  return commandStrings(input).some(commandDenied)
    ? { decision: 'deny', reason: GUARD_HOOK_DENY_REASON }
    : {};
}
