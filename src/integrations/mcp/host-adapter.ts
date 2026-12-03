import path from 'node:path';
import type {
  HostAdapterDefinition,
  HostAdapterSyncContext,
} from '../../core/host-adapters/registry.js';

export const CODEX_MCP_BEGIN_MARKER = '# BEGIN OPENSPEC MANAGED MCP';
export const CODEX_MCP_END_MARKER = '# END OPENSPEC MANAGED MCP';
export const ANTIGRAVITY_PLUGIN_NAME = 'openspec';
export const ANTIGRAVITY_MANAGED_MARKER = '.openspec-managed';
export const ANTIGRAVITY_MANAGED_MARKER_CONTENT = 'openspec-managed-mcp-plugin:v1\n';

const CODEX_MANAGED_LINES = [
  CODEX_MCP_BEGIN_MARKER,
  '[mcp_servers.openspec]',
  'command = "openspec"',
  'args = ["mcp"]',
  CODEX_MCP_END_MARKER,
] as const;

export const CODEX_MANAGED_MCP_BLOCK = CODEX_MANAGED_LINES.join('\n');

function splitLinesPreservingEol(content: string): { lines: string[]; eol: '\n' | '\r\n' } {
  const eol: '\n' | '\r\n' = content.includes('\r\n') ? '\r\n' : '\n';
  const normalized = content.replace(/\r\n/gu, '\n');
  const lines = normalized.endsWith('\n')
    ? normalized.slice(0, -1).split('\n')
    : normalized.split('\n');
  return { lines, eol };
}

function findManagedBlockRange(
  lines: readonly string[]
): { start: number; end: number } | null {
  const start = lines.findIndex((line) => line.trim() === CODEX_MCP_BEGIN_MARKER);
  if (start === -1) return null;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index]!.trim() === CODEX_MCP_END_MARKER) {
      return { start, end: index };
    }
  }
  return null;
}

function stripTomlCommentOutsideStrings(line: string): string {
  let quote: '"' | "'" | null = null;
  let triple = false;
  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index]!;
    if (quote === null) {
      if (ch === '#') {
        return line.slice(0, index);
      }
      if (ch === '"' || ch === "'") {
        if (line.slice(index, index + 3) === ch.repeat(3)) {
          quote = ch;
          triple = true;
          index += 2;
        } else {
          quote = ch;
          triple = false;
        }
      }
    } else if (quote === '"' && ch === '\\') {
      index += 1;
    } else if (triple) {
      if (line.slice(index, index + 3) === quote.repeat(3)) {
        quote = null;
        triple = false;
        index += 2;
      }
    } else if (ch === quote) {
      quote = null;
    }
  }
  return line;
}

function parseTomlKeySegments(raw: string): string[] | null {
  const segments: string[] = [];
  let cursor = 0;
  const input = raw.trim();
  while (cursor < input.length) {
    while (cursor < input.length && /\s/u.test(input[cursor]!)) cursor += 1;
    if (cursor >= input.length) break;
    const ch = input[cursor]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      cursor += 1;
      let value = '';
      let closed = false;
      while (cursor < input.length) {
        const next = input[cursor]!;
        if (quote === '"' && next === '\\' && cursor + 1 < input.length) {
          value += input[cursor + 1]!;
          cursor += 2;
          continue;
        }
        if (next === quote) {
          closed = true;
          cursor += 1;
          break;
        }
        value += next;
        cursor += 1;
      }
      if (!closed) return null;
      segments.push(value);
    } else {
      const start = cursor;
      while (cursor < input.length && /[A-Za-z0-9_-]/u.test(input[cursor]!)) {
        cursor += 1;
      }
      if (cursor === start) return null;
      segments.push(input.slice(start, cursor));
    }
    while (cursor < input.length && /\s/u.test(input[cursor]!)) cursor += 1;
    if (cursor < input.length) {
      if (input[cursor] !== '.') return null;
      cursor += 1;
    }
  }
  return segments.length > 0 ? segments : null;
}

function findTopLevelEquals(line: string): number {
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index]!;
    if (quote === null) {
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '=') {
        return index;
      }
    } else if (quote === '"' && ch === '\\') {
      index += 1;
    } else if (ch === quote) {
      quote = null;
    }
  }
  return -1;
}

function hasUserDefinedCodexOpenSpecMcp(contentOutsideManagedBlock: string): boolean {
  let currentTable: string[] = [];
  let multilineQuote: '"""' | "'''" | null = null;

  for (const rawLine of contentOutsideManagedBlock.split(/\r?\n/u)) {
    if (multilineQuote !== null) {
      const endIdx = rawLine.indexOf(multilineQuote);
      if (endIdx !== -1) {
        multilineQuote = null;
      }
      continue;
    }

    const stripped = stripTomlCommentOutsideStrings(rawLine).trim();
    if (!stripped) continue;

    if (stripped.includes('"""')) {
      const first = stripped.indexOf('"""');
      const second = stripped.indexOf('"""', first + 3);
      if (second === -1) multilineQuote = '"""';
    } else if (stripped.includes("'''")) {
      const first = stripped.indexOf("'''");
      const second = stripped.indexOf("'''", first + 3);
      if (second === -1) multilineQuote = "'''";
    }

    if (stripped.startsWith('[')) {
      const isArrayTable = stripped.startsWith('[[');
      const header = isArrayTable
        ? stripped.endsWith(']]')
          ? stripped.slice(2, -2)
          : ''
        : stripped.endsWith(']')
          ? stripped.slice(1, -1)
          : '';
      const segments = header ? parseTomlKeySegments(header) : null;
      if (segments) {
        currentTable = segments;
        if (segments[0] === 'mcp_servers' && segments[1] === 'openspec') {
          return true;
        }
      }
      continue;
    }

    const eqIdx = findTopLevelEquals(stripped);
    if (eqIdx > 0) {
      const keySegments = parseTomlKeySegments(stripped.slice(0, eqIdx));
      if (!keySegments) continue;
      const fullPath = [...currentTable, ...keySegments];
      if (fullPath[0] === 'mcp_servers' && fullPath[1] === 'openspec') {
        return true;
      }
      if (
        fullPath.length === 1 &&
        fullPath[0] === 'mcp_servers' &&
        /\{\s*(?:"openspec"|'openspec'|openspec)\s*=/.test(stripped.slice(eqIdx + 1))
      ) {
        return true;
      }
    }
  }

  return false;
}

function stripManagedCodexBlock(content: string): { stripped: string; hadBlock: boolean } {
  const { lines, eol } = splitLinesPreservingEol(content);
  const range = findManagedBlockRange(lines);
  if (!range) {
    return { stripped: content, hadBlock: false };
  }

  const before = lines.slice(0, range.start);
  const after = lines.slice(range.end + 1);

  if (after.length === 0) {
    while (before.length > 0 && before[before.length - 1] === '') {
      before.pop();
    }
  } else if (before.length === 0) {
    while (after.length > 0 && after[0] === '') {
      after.shift();
    }
  } else if (before[before.length - 1] === '' && after[0] === '') {
    after.shift();
  }

  const combined = [...before, ...after];
  if (combined.length === 0) {
    return { stripped: '', hadBlock: true };
  }
  return { stripped: `${combined.join(eol)}${eol}`, hadBlock: true };
}

function renderCodexConfigWithManagedBlock(existing: string | null): {
  changed: boolean;
  nextContent: string | null;
} {
  if (existing === null) {
    return { changed: true, nextContent: `${CODEX_MANAGED_MCP_BLOCK}\n` };
  }

  const { lines, eol } = splitLinesPreservingEol(existing);
  const range = findManagedBlockRange(lines);
  const outside = range ? stripManagedCodexBlock(existing).stripped : existing;

  if (hasUserDefinedCodexOpenSpecMcp(outside)) {
    if (range) {
      return { changed: true, nextContent: outside.length > 0 ? outside : null };
    }
    return { changed: false, nextContent: existing };
  }

  if (range) {
    const nextLines = [
      ...lines.slice(0, range.start),
      ...CODEX_MANAGED_LINES,
      ...lines.slice(range.end + 1),
    ];
    const nextContent = `${nextLines.join(eol)}${eol}`;
    return { changed: nextContent !== existing, nextContent };
  }

  const trimmedContent = existing.replace(/(?:\r?\n)+$/u, '');
  if (trimmedContent.trim().length === 0) {
    const nextContent = `${CODEX_MANAGED_MCP_BLOCK}${eol}`;
    return { changed: nextContent !== existing, nextContent };
  }

  const nextContent = `${trimmedContent}${eol}${eol}${CODEX_MANAGED_LINES.join(eol)}${eol}`;
  return { changed: nextContent !== existing, nextContent };
}

async function syncCodexMcp(context: HostAdapterSyncContext): Promise<string[]> {
  const configPath = path.join(context.projectPath, '.codex', 'config.toml');
  const exists = context.view.exists(configPath);
  const existing = exists ? context.view.read(configPath) : null;
  const rendered = renderCodexConfigWithManagedBlock(existing);

  if (!rendered.changed) {
    return [];
  }
  if (rendered.nextContent === null) {
    await context.ops.removeFile(configPath, 'codex');
    return [configPath];
  }
  await context.ops.writeFile(configPath, rendered.nextContent, 'codex');
  return [configPath];
}

async function removeCodexMcp(context: HostAdapterSyncContext): Promise<string[]> {
  const configPath = path.join(context.projectPath, '.codex', 'config.toml');
  if (!context.view.exists(configPath) || context.view.isDirectory(configPath)) {
    return [];
  }

  const existing = context.view.read(configPath);
  const { stripped, hadBlock } = stripManagedCodexBlock(existing);
  if (!hadBlock) {
    return [];
  }

  if (stripped.trim().length === 0) {
    await context.ops.removeFile(configPath, 'codex');
  } else {
    await context.ops.writeFile(configPath, stripped, 'codex');
  }
  return [configPath];
}

function getAntigravityPluginPaths(projectPath: string) {
  const pluginsParentDir = path.join(projectPath, '.agents', 'plugins');
  const pluginDir = path.join(pluginsParentDir, ANTIGRAVITY_PLUGIN_NAME);
  return {
    pluginsParentDir,
    pluginDir,
    pluginJsonPath: path.join(pluginDir, 'plugin.json'),
    mcpConfigPath: path.join(pluginDir, 'mcp_config.json'),
    hooksPath: path.join(pluginDir, 'hooks.json'),
    rulesDir: path.join(pluginDir, 'rules'),
    rulesPath: path.join(pluginDir, 'rules', 'AGENTS.md'),
    markerPath: path.join(pluginDir, ANTIGRAVITY_MANAGED_MARKER),
  };
}

function antigravityHooksContent(): string {
  return `${JSON.stringify(
    {
      hooks: {
        PreToolUse: [
          {
            matcher: 'run_command|mcp_agy-fast_fast_run_checks',
            hooks: [{ type: 'command', command: 'openspec worktree guard-hook' }],
          },
        ],
      },
    },
    null,
    2,
  )}\n`;
}

function antigravityRulesContent(): string {
  return [
    '# OpenSpec worktree policy',
    '',
    'Use `openspec_worktree_add` or `openspec worktree add` to create Git worktrees.',
    '',
    'Do not run bare `git worktree add`; the PreToolUse guard denies it because it bypasses worktree root, change binding, and remote pairing.',
    '',
  ].join('\n');
}

async function syncAntigravityMcp(context: HostAdapterSyncContext): Promise<string[]> {
  const paths = getAntigravityPluginPaths(context.projectPath);
  if (context.view.exists(paths.pluginDir) && !context.view.exists(paths.markerPath)) {
    // Preserve user-owned .agents/plugins/openspec/ lacking OpenSpec's marker.
    return [];
  }

  const desiredFiles: ReadonlyArray<readonly [string, string]> = [
    [paths.pluginJsonPath, `${JSON.stringify({ name: ANTIGRAVITY_PLUGIN_NAME }, null, 2)}\n`],
    [
      paths.mcpConfigPath,
      `${JSON.stringify(
        { mcpServers: { openspec: { command: 'openspec', args: ['mcp'] } } },
        null,
        2
      )}\n`,
    ],
    [paths.hooksPath, antigravityHooksContent()],
    [paths.rulesPath, antigravityRulesContent()],
    [paths.markerPath, ANTIGRAVITY_MANAGED_MARKER_CONTENT],
  ];

  const touched: string[] = [];
  for (const [filePath, desiredContent] of desiredFiles) {
    if (context.view.exists(filePath) && context.view.read(filePath) === desiredContent) {
      continue;
    }
    await context.ops.writeFile(filePath, desiredContent, 'antigravity');
    touched.push(filePath);
  }
  return touched;
}

async function removeAntigravityMcp(context: HostAdapterSyncContext): Promise<string[]> {
  const paths = getAntigravityPluginPaths(context.projectPath);
  if (!context.view.exists(paths.markerPath)) {
    return [];
  }

  const touched: string[] = [];
  for (const filePath of [
    paths.pluginJsonPath,
    paths.mcpConfigPath,
    paths.hooksPath,
    paths.rulesPath,
    paths.markerPath,
  ]) {
    if (context.view.exists(filePath)) {
      await context.ops.removeFile(filePath, 'antigravity');
      touched.push(filePath);
    }
  }

  if (
    context.view.isDirectory(paths.rulesDir) &&
    (context.view.listDirectory?.(paths.rulesDir) ?? []).length === 0
  ) {
    await context.ops.removeEmptyDirectory(paths.rulesDir);
  }
  if (
    context.view.isDirectory(paths.pluginDir) &&
    (context.view.listDirectory?.(paths.pluginDir) ?? []).length === 0
  ) {
    await context.ops.removeEmptyDirectory(paths.pluginDir);
  }
  if (
    context.view.isDirectory(paths.pluginsParentDir) &&
    (context.view.listDirectory?.(paths.pluginsParentDir) ?? []).length === 0
  ) {
    await context.ops.removeEmptyDirectory(paths.pluginsParentDir);
  }

  return touched;
}

/** Project-scoped MCP host configuration adapter for Codex and Antigravity CLI. */
export const mcpHostAdapter: HostAdapterDefinition = {
  id: 'mcp',
  toolIds: ['codex', 'antigravity'],
  mcpHostByToolId: {
    codex: 'codex',
    antigravity: 'antigravity',
  },
  managedPaths: [
    '.codex/config.toml',
    '.agents/plugins/openspec/plugin.json',
    '.agents/plugins/openspec/mcp_config.json',
    '.agents/plugins/openspec/hooks.json',
    '.agents/plugins/openspec/rules/AGENTS.md',
    '.agents/plugins/openspec/.openspec-managed',
  ],
  async sync(context) {
    const touched: string[] = [];
    if (context.matchedTools.includes('codex')) {
      touched.push(...(await syncCodexMcp(context)));
    } else {
      touched.push(...(await removeCodexMcp(context)));
    }

    if (context.matchedTools.includes('antigravity')) {
      touched.push(...(await syncAntigravityMcp(context)));
    } else {
      touched.push(...(await removeAntigravityMcp(context)));
    }
    return touched;
  },
  async remove(context) {
    const touched: string[] = [];
    touched.push(...(await removeCodexMcp(context)));
    touched.push(...(await removeAntigravityMcp(context)));
    return touched;
  },
};
