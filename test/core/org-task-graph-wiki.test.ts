import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  WIKI_UNAVAILABLE_MESSAGES,
  readWikiCore,
  resolveWikiStartupCore,
  wikiUnavailableMessage,
  type AppCoreFailureReason,
} from '../../src/core/org-task-graph-wiki.js';

const tempRoots: string[] = [];

afterEach(async () => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()!;
    await fs.rm(root, { recursive: true, force: true });
  }
});

async function makeDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `wiki-${label}-`));
  tempRoots.push(dir);
  return dir;
}

async function makeGitRepo(label: string): Promise<string> {
  const repo = await makeDir(label);
  execFileSync('git', ['init', '--quiet', repo]);
  return repo;
}

async function writeContentFile(dir: string, name: string, text: string): Promise<string> {
  const file = path.join(dir, name);
  await fs.writeFile(file, text, 'utf8');
  return file;
}

interface CoreFixtureSpec {
  version?: string;
  versionStdout?: string;
  versionExit?: number;
  designExit?: number;
  schemaVersion?: number;
  coreVersion?: string;
  contentFile?: string;
  contentSha?: string;
  rawOutput?: string;
  marker?: string;
  splitInsideChar?: string;
  slowWritesMs?: number;
}

// A real executable: the candidate file itself is a Node script whose shebang
// is the current Node binary, so no shell participates anywhere in the chain.
async function installCore(dir: string, name: string, spec: CoreFixtureSpec = {}): Promise<string> {
  const versionStdout = spec.versionStdout ?? `hc ${spec.version ?? '9.9.1'}\n`;
  const body = [
    "const crypto = require('node:crypto');",
    "const fs = require('node:fs');",
    "const arg = ['--version', 'design-principles'].find((value) => process.argv.includes(value));",
    ...(spec.marker ? [`fs.appendFileSync(${JSON.stringify(spec.marker)}, arg + String.fromCharCode(10));`] : []),
    "if (arg === '--version') {",
    `  if (${spec.versionExit ?? 0} !== 0) process.exit(${spec.versionExit ?? 0});`,
    `  process.stdout.write(${JSON.stringify(versionStdout)});`,
    '  process.exit(0);',
    '}',
    "if (arg === 'design-principles') {",
    `  if (${spec.designExit ?? 0} !== 0) process.exit(${spec.designExit ?? 0});`,
    ...(spec.rawOutput !== undefined
      ? [`  process.stdout.write(${JSON.stringify(spec.rawOutput)});`]
      : [
          `  const content = fs.readFileSync(${JSON.stringify(spec.contentFile)}, 'utf8');`,
          `  const sha = ${JSON.stringify(spec.contentSha)} ?? crypto.createHash('sha256').update(content, 'utf8').digest('hex');`,
          `  const doc = { schemaVersion: ${JSON.stringify(spec.schemaVersion ?? 1)}, coreVersion: ${JSON.stringify(spec.coreVersion ?? spec.version ?? '9.9.1')}, contentSha256: sha, content };`,
          ...(spec.splitInsideChar === undefined
            ? ['  process.stdout.write(JSON.stringify(doc));']
            : [
                `  const bytes = Buffer.from(JSON.stringify(doc), 'utf8');`,
                `  const probe = Buffer.from(${JSON.stringify(spec.splitInsideChar)}, 'utf8');`,
                '  const at = bytes.indexOf(probe) + 1;',
                '  fs.writeSync(1, bytes.slice(0, at));',
                `  setTimeout(() => { fs.writeSync(1, bytes.slice(at)); process.exit(0); }, ${spec.slowWritesMs ?? 30});`,
                '  return;',
              ]),
        ]),
    '  process.exit(0);',
    '}',
    'process.exit(1);',
  ];
  const file = path.join(dir, name);
  await fs.writeFile(file, [`#!${process.execPath}`, ...body, ''].join('\n'), { mode: 0o755 });
  return file;
}

async function markerInvocations(marker: string): Promise<string[]> {
  try {
    return (await fs.readFile(marker, 'utf8')).split('\n').filter((line) => line !== '');
  } catch {
    return [];
  }
}

function pathEnv(...dirs: string[]): NodeJS.ProcessEnv {
  return { PATH: dirs.join(path.delimiter) };
}

const DOCUMENT_A = '= Design Principles\n\nKeep checks before execution.\n';
const DOCUMENT_B = '= Other Install\n\nA different document body.\n';

interface WorktreeLayout {
  repo: string;
  repoBin: string;
  adjacent: string;
}

// A real Git worktree top plus a sibling install directory outside it.
async function makeLayout(): Promise<WorktreeLayout> {
  const base = await makeDir('layout');
  const repo = path.join(base, 'repo');
  await fs.mkdir(repo);
  execFileSync('git', ['init', '--quiet', repo]);
  const repoBin = path.join(repo, 'tools');
  await fs.mkdir(repoBin, { recursive: true });
  const adjacent = path.join(base, 'adjacent', 'bin');
  await fs.mkdir(adjacent, { recursive: true });
  return { repo, repoBin, adjacent };
}

describe('startup input resolution', () => {
  it('resolves an explicit path with app mode and no status as explicit', () => {
    expect(resolveWikiStartupCore({ torchoCore: '/opt/bin/hc', coreMode: 'app' })).toEqual({
      kind: 'explicit',
      executablePath: '/opt/bin/hc',
    });
  });

  it('resolves an explicit path without any mode as explicit', () => {
    expect(resolveWikiStartupCore({ torchoCore: '/opt/bin/hc' })).toEqual({
      kind: 'explicit',
      executablePath: '/opt/bin/hc',
    });
  });

  it('resolves app mode without a path as app-unavailable with the given reason', () => {
    expect(resolveWikiStartupCore({ coreMode: 'app', coreStatus: 'active_core_not_executable' })).toEqual({
      kind: 'app-unavailable',
      reason: 'active_core_not_executable',
    });
  });

  it('maps a missing app status to active_core_fixed_failed', () => {
    expect(resolveWikiStartupCore({ coreMode: 'app' })).toEqual({
      kind: 'app-unavailable',
      reason: 'active_core_fixed_failed',
    });
  });

  it('maps an unknown app status to active_core_fixed_failed', () => {
    expect(resolveWikiStartupCore({ coreMode: 'app', coreStatus: 'mystery_code' })).toEqual({
      kind: 'app-unavailable',
      reason: 'active_core_fixed_failed',
    });
  });

  it('rejects a startup input carrying both a path and a failure status', () => {
    expect(
      resolveWikiStartupCore({ torchoCore: '/opt/bin/hc', coreMode: 'app', coreStatus: 'active_core_unavailable' })
    ).toEqual({ kind: 'app-unavailable', reason: 'active_core_fixed_failed' });
  });

  it('resolves standalone mode without a path and without app mode', () => {
    expect(resolveWikiStartupCore({})).toEqual({ kind: 'standalone' });
  });
});

describe('unavailable reason copy', () => {
  it('maps each defined reason code to fixed distinct copy', () => {
    const reasons: AppCoreFailureReason[] = [
      'active_core_unavailable',
      'active_core_not_executable',
      'active_core_outside_repository',
      'wsl_guest_path_unsupported',
      'active_core_fixed_failed',
    ];
    const copies = reasons.map((reason) => wikiUnavailableMessage(reason));
    for (const copy of copies) expect(copy).not.toBe('');
    expect(new Set(copies).size).toBe(reasons.length);
    for (const [reason, copy] of Object.entries(WIKI_UNAVAILABLE_MESSAGES)) {
      expect(wikiUnavailableMessage(reason)).toBe(copy);
    }
  });

  it('maps a missing or unknown reason code to the active_core_fixed_failed copy', () => {
    const fixed = wikiUnavailableMessage('active_core_fixed_failed');
    expect(wikiUnavailableMessage('totally_unknown')).toBe(fixed);
    expect(wikiUnavailableMessage('')).toBe(fixed);
    expect(wikiUnavailableMessage('toString')).toBe(fixed);
    expect(wikiUnavailableMessage('constructor')).toBe(fixed);
    expect(wikiUnavailableMessage('__proto__')).toBe(fixed);
  });
});

describe('explicit active core', () => {
  it('selects the explicit candidate and does not read PATH', async () => {
    const { repo, adjacent } = await makeLayout();
    const contentA = await writeContentFile(adjacent, 'a.org', DOCUMENT_A);
    const explicitMarker = path.join(adjacent, 'explicit.marker');
    const pathMarker = path.join(adjacent, 'path.marker');
    const explicitCore = await installCore(adjacent, 'hc', { contentFile: contentA, marker: explicitMarker });
    const pathDir = await makeDir('other-path');
    const contentB = await writeContentFile(pathDir, 'b.org', DOCUMENT_B);
    await installCore(pathDir, 'hc', { contentFile: contentB, marker: pathMarker });

    const result = await readWikiCore({ torchoCore: explicitCore, worktreeTop: repo, env: pathEnv(pathDir) });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') expect(result.content).toBe(DOCUMENT_A);
    expect(await markerInvocations(explicitMarker)).toEqual(['--version', 'design-principles']);
    expect(await markerInvocations(pathMarker)).toEqual([]);
  });

  it('rejects a candidate inside the git worktree top before any execution', async () => {
    const { repo, repoBin } = await makeLayout();
    const marker = path.join(repoBin, 'inside.marker');
    await installCore(repoBin, 'hc', { marker });
    const adjacent = await makeDir('adjacent-plain');
    const content = await writeContentFile(adjacent, 'ok.org', DOCUMENT_A);
    await installCore(adjacent, 'hc', { contentFile: content });

    const result = await readWikiCore({ torchoCore: path.join(repoBin, 'hc'), cwd: repo });
    expect(result).toEqual({ status: 'unavailable', reason: 'active_core_outside_repository' });
    expect(await markerInvocations(marker)).toEqual([]);
  });

  it('rejects a symlink resolving inside the git worktree top before any execution', async () => {
    const { repo, repoBin, adjacent } = await makeLayout();
    const target = await installCore(repoBin, 'hc', { marker: path.join(repoBin, 'inside.marker') });
    const link = path.join(adjacent, 'hc');
    await fs.symlink(target, link);

    const result = await readWikiCore({ torchoCore: link, worktreeTop: repo });
    expect(result).toEqual({ status: 'unavailable', reason: 'active_core_outside_repository' });
    expect(await markerInvocations(path.join(repoBin, 'inside.marker'))).toEqual([]);
  });

  it('accepts an adjacent sibling install outside the worktree top', async () => {
    const { repo, adjacent } = await makeLayout();
    const content = await writeContentFile(adjacent, 'a.org', DOCUMENT_A);
    const core = await installCore(adjacent, 'herdr-core', { contentFile: content });

    const result = await readWikiCore({ torchoCore: core, worktreeTop: repo });
    expect(result.status).toBe('ready');
  });

  it('rejects a relative explicit path without execution', async () => {
    const pathDir = await makeDir('unused-path');
    const marker = path.join(pathDir, 'unused.marker');
    await installCore(pathDir, 'hc', { marker });
    const result = await readWikiCore({ torchoCore: 'bin/hc', env: pathEnv(pathDir) });
    expect(result).toEqual({ status: 'unavailable', reason: 'active_core_unavailable' });
    expect(await markerInvocations(marker)).toEqual([]);
  });

  it('rejects a WSL guest path without execution', async () => {
    const pathDir = await makeDir('unused-path');
    const marker = path.join(pathDir, 'unused.marker');
    await installCore(pathDir, 'hc', { marker });
    for (const guestPath of [
      '\\\\wsl.localhost\\Ubuntu\\usr\\bin\\hc',
      '\\\\wsl$\\Ubuntu\\usr\\bin\\hc',
      '//wsl.localhost/Ubuntu/usr/bin/hc',
      '\\\\WSL$\\Ubuntu\\usr\\bin\\herdr-core.exe',
    ]) {
      const result = await readWikiCore({ torchoCore: guestPath, env: pathEnv(pathDir) });
      expect(result).toEqual({ status: 'unavailable', reason: 'wsl_guest_path_unsupported' });
    }
    expect(await markerInvocations(marker)).toEqual([]);
  });

  it('does not fall back to PATH when the explicit candidate is not executable', async () => {
    const { adjacent } = await makeLayout();
    const pathDir = await makeDir('valid-path');
    const content = await writeContentFile(pathDir, 'b.org', DOCUMENT_B);
    const pathMarker = path.join(pathDir, 'path.marker');
    await installCore(pathDir, 'hc', { contentFile: content, marker: pathMarker });
    const inert = path.join(adjacent, 'hc');
    await fs.writeFile(inert, '#!/bin/sh\nexit 0\n', { mode: 0o644 });

    const result = await readWikiCore({ torchoCore: inert, worktreeTop: null, env: pathEnv(pathDir) });
    expect(result).toEqual({ status: 'unavailable', reason: 'active_core_not_executable' });
    expect(await markerInvocations(pathMarker)).toEqual([]);
  });

  it('does not fall back to PATH when identity validation fails', async () => {
    const { adjacent } = await makeLayout();
    const marker = path.join(adjacent, 'bad.marker');
    await installCore(adjacent, 'hc', { versionExit: 1, marker });
    const pathDir = await makeDir('valid-path');
    const content = await writeContentFile(pathDir, 'b.org', DOCUMENT_B);
    const pathMarker = path.join(pathDir, 'path.marker');
    await installCore(pathDir, 'hc', { contentFile: content, marker: pathMarker });

    const result = await readWikiCore({ torchoCore: path.join(adjacent, 'hc'), worktreeTop: null, env: pathEnv(pathDir) });
    expect(result).toEqual({ status: 'unavailable', reason: 'active_core_unavailable' });
    expect(await markerInvocations(marker)).toEqual(['--version']);
    expect(await markerInvocations(pathMarker)).toEqual([]);
  });

  it('does not fall back to PATH when the version banner is not hc or lacks a version', async () => {
    const { adjacent } = await makeLayout();
    await installCore(adjacent, 'hc', { versionStdout: 'core 9.9.1\n' });
    const result = await readWikiCore({ torchoCore: path.join(adjacent, 'hc'), worktreeTop: null, env: pathEnv() });
    expect(result).toEqual({ status: 'unavailable', reason: 'active_core_unavailable' });
    await installCore(adjacent, 'hc', { versionStdout: 'hc   \n' });
    const blank = await readWikiCore({ torchoCore: path.join(adjacent, 'hc'), worktreeTop: null, env: pathEnv() });
    expect(blank).toEqual({ status: 'unavailable', reason: 'active_core_unavailable' });
  });

  it('reads updated content and version in place and reports unavailable after removal', async () => {
    const { adjacent } = await makeLayout();
    const contentFile = await writeContentFile(adjacent, 'live.org', DOCUMENT_A);
    const core = await installCore(adjacent, 'herdr-core', { version: '2.0.0', coreVersion: '2.0.0', contentFile });
    const first = await readWikiCore({ torchoCore: core, worktreeTop: null });
    expect(first).toMatchObject({ status: 'ready', coreVersion: '2.0.0', content: DOCUMENT_A });

    await fs.writeFile(contentFile, DOCUMENT_B, 'utf8');
    await installCore(adjacent, 'herdr-core', { version: '2.1.0', coreVersion: '2.1.0', contentFile });
    const second = await readWikiCore({ torchoCore: core, worktreeTop: null });
    expect(second).toMatchObject({ status: 'ready', coreVersion: '2.1.0', content: DOCUMENT_B });

    await fs.rm(core);
    const removed = await readWikiCore({ torchoCore: core, worktreeTop: null });
    expect(removed).toEqual({ status: 'unavailable', reason: 'active_core_unavailable' });
  });
});

describe('standalone PATH resolution', () => {
  it('skips empty and relative PATH entries and never executes worktree-local candidates', async () => {
    const { repo, repoBin, adjacent } = await makeLayout();
    const worktreeMarker = path.join(repoBin, 'inside.marker');
    await installCore(repoBin, 'herdr-core', { marker: worktreeMarker });
    const content = await writeContentFile(adjacent, 'a.org', DOCUMENT_A);
    const okMarker = path.join(adjacent, 'ok.marker');
    await installCore(adjacent, 'hc', { contentFile: content, marker: okMarker });

    const env = pathEnv('', 'relative-dir', repoBin, adjacent);
    const result = await readWikiCore({ env, worktreeTop: repo });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') expect(result.content).toBe(DOCUMENT_A);
    expect(await markerInvocations(worktreeMarker)).toEqual([]);
    expect(await markerInvocations(okMarker)).toEqual(['--version', 'design-principles']);
  });

  it('skips an absolute worktree candidate and continues to a later PATH entry', async () => {
    const { repo, repoBin, adjacent } = await makeLayout();
    const worktreeMarker = path.join(repoBin, 'inside.marker');
    await installCore(repoBin, 'hc', { marker: worktreeMarker });
    const content = await writeContentFile(adjacent, 'a.org', DOCUMENT_A);
    const okMarker = path.join(adjacent, 'ok.marker');
    await installCore(adjacent, 'herdr-core', { contentFile: content, marker: okMarker });

    const result = await readWikiCore({ env: pathEnv(repoBin, adjacent), worktreeTop: repo });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') expect(result.content).toBe(DOCUMENT_A);
    expect(await markerInvocations(worktreeMarker)).toEqual([]);
    expect(await markerInvocations(okMarker)).toEqual(['--version', 'design-principles']);
  });

  it('reports outside-repository when only a worktree candidate exists on PATH', async () => {
    const { repo, repoBin } = await makeLayout();
    const marker = path.join(repoBin, 'inside.marker');
    await installCore(repoBin, 'hc', { marker });
    const result = await readWikiCore({ env: pathEnv(repoBin), worktreeTop: repo });
    expect(result).toEqual({ status: 'unavailable', reason: 'active_core_outside_repository' });
    expect(await markerInvocations(marker)).toEqual([]);
  });

  it('preserves outside-repository when only herdr-core exists inside the worktree', async () => {
    const { repo, repoBin } = await makeLayout();
    const marker = path.join(repoBin, 'herdr-inside.marker');
    await installCore(repoBin, 'herdr-core', { marker });
    const result = await readWikiCore({ env: pathEnv(repoBin), worktreeTop: repo });
    expect(result).toEqual({ status: 'unavailable', reason: 'active_core_outside_repository' });
    expect(await markerInvocations(marker)).toEqual([]);
  });

  it('skips a PATH symlink pointing into the worktree and reports outside-repository when alone', async () => {
    const { repo, repoBin, adjacent } = await makeLayout();
    const targetMarker = path.join(repoBin, 'sym-inside.marker');
    const target = await installCore(repoBin, 'herdr-core', { marker: targetMarker });
    const linkDir = await makeDir('sym-path');
    await fs.symlink(target, path.join(linkDir, 'herdr-core'));

    const alone = await readWikiCore({ env: pathEnv(linkDir), worktreeTop: repo });
    expect(alone).toEqual({ status: 'unavailable', reason: 'active_core_outside_repository' });
    expect(await markerInvocations(targetMarker)).toEqual([]);

    const content = await writeContentFile(adjacent, 'outside.org', DOCUMENT_A);
    const outsideMarker = path.join(adjacent, 'outside.marker');
    await installCore(adjacent, 'herdr-core', { contentFile: content, marker: outsideMarker });
    const withFallback = await readWikiCore({ env: pathEnv(linkDir, adjacent), worktreeTop: repo });
    expect(withFallback.status).toBe('ready');
    if (withFallback.status === 'ready') expect(withFallback.content).toBe(DOCUMENT_A);
    expect(await markerInvocations(targetMarker)).toEqual([]);
    expect(await markerInvocations(outsideMarker)).toEqual(['--version', 'design-principles']);
  });

  it('detects worktree top from a nested cwd and accepts a sibling directory outside it', async () => {
    const { repo, repoBin, adjacent } = await makeLayout();
    const nestedCwd = path.join(repo, 'packages', 'sub');
    await fs.mkdir(nestedCwd, { recursive: true });
    const insideMarker = path.join(repoBin, 'nested.marker');
    await installCore(repoBin, 'herdr-core', { marker: insideMarker });
    const rejected = await readWikiCore({ env: pathEnv(repoBin), cwd: nestedCwd });
    expect(rejected).toEqual({ status: 'unavailable', reason: 'active_core_outside_repository' });
    expect(await markerInvocations(insideMarker)).toEqual([]);

    const content = await writeContentFile(adjacent, 'sibling.org', DOCUMENT_A);
    await installCore(adjacent, 'herdr-core', { contentFile: content });
    const accepted = await readWikiCore({ env: pathEnv(repoBin, adjacent), cwd: nestedCwd });
    expect(accepted.status).toBe('ready');
    expect(await markerInvocations(insideMarker)).toEqual([]);
  });

  it('skips a non-executable candidate on PATH and reports not_executable when alone', async () => {
    const badDir = await makeDir('nonexec-path');
    const inert = path.join(badDir, 'herdr-core');
    await fs.writeFile(inert, '#!/bin/sh\nexit 0\n', { mode: 0o644 });
    const alone = await readWikiCore({ env: pathEnv(badDir), worktreeTop: null });
    expect(alone).toEqual({ status: 'unavailable', reason: 'active_core_not_executable' });

    const goodDir = await makeDir('exec-path');
    const content = await writeContentFile(goodDir, 'doc.org', DOCUMENT_B);
    await installCore(goodDir, 'hc', { contentFile: content });
    const skipped = await readWikiCore({ env: pathEnv(badDir, goodDir), worktreeTop: null });
    expect(skipped.status).toBe('ready');
    if (skipped.status === 'ready') expect(skipped.content).toBe(DOCUMENT_B);
  });

  it('skips an invalid early candidate and continues the search', async () => {
    const dirA = await makeDir('invalid-core');
    const badMarker = path.join(dirA, 'bad.marker');
    await installCore(dirA, 'herdr-core', { versionExit: 2, marker: badMarker });
    const dirB = await makeDir('valid-core');
    const content = await writeContentFile(dirB, 'b.org', DOCUMENT_B);
    const okMarker = path.join(dirB, 'ok.marker');
    await installCore(dirB, 'hc', { contentFile: content, marker: okMarker });

    const result = await readWikiCore({ env: pathEnv(dirA, dirB), worktreeTop: null });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') expect(result.content).toBe(DOCUMENT_B);
    expect(await markerInvocations(badMarker)).toEqual(['--version']);
    expect(await markerInvocations(okMarker)).toEqual(['--version', 'design-principles']);
  });

  it('prefers herdr-core over hc inside the same directory', async () => {
    const dir = await makeDir('both-cores');
    const contentA = await writeContentFile(dir, 'a.org', DOCUMENT_A);
    const herdrMarker = path.join(dir, 'herdr.marker');
    await installCore(dir, 'herdr-core', { contentFile: contentA, marker: herdrMarker });
    const contentB = await writeContentFile(dir, 'b.org', DOCUMENT_B);
    const hcMarker = path.join(dir, 'hc.marker');
    await installCore(dir, 'hc', { contentFile: contentB, marker: hcMarker });

    const result = await readWikiCore({ env: pathEnv(dir), worktreeTop: null });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') expect(result.content).toBe(DOCUMENT_A);
    expect(await markerInvocations(herdrMarker)).toEqual(['--version', 'design-principles']);
    expect(await markerInvocations(hcMarker)).toEqual([]);
  });

  it('continues to hc when herdr-core in the same directory fails identity validation', async () => {
    const dir = await makeDir('mixed-cores');
    await installCore(dir, 'herdr-core', { versionExit: 1 });
    const content = await writeContentFile(dir, 'b.org', DOCUMENT_B);
    await installCore(dir, 'hc', { contentFile: content });

    const result = await readWikiCore({ env: pathEnv(dir), worktreeTop: null });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') expect(result.content).toBe(DOCUMENT_B);
  });

  it('supports a herdr-core-only install', async () => {
    const dir = await makeDir('herdr-only');
    const content = await writeContentFile(dir, 'a.org', DOCUMENT_A);
    await installCore(dir, 'herdr-core', { contentFile: content });
    const result = await readWikiCore({ env: pathEnv(dir), worktreeTop: null });
    expect(result.status).toBe('ready');
  });

  it('executes a candidate whose directory name contains shell metacharacters', async () => {
    const base = await makeDir('shell-safe');
    const dir = path.join(base, `dir's "quoted" $path`);
    await fs.mkdir(dir, { recursive: true });
    const content = await writeContentFile(dir, 'a.org', DOCUMENT_A);
    await installCore(dir, 'hc', { contentFile: content });
    const result = await readWikiCore({ env: pathEnv(dir), worktreeTop: null });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') expect(result.content).toBe(DOCUMENT_A);
  });

  it('reports unavailable when no absolute PATH entry holds a core', async () => {
    const result = await readWikiCore({ env: pathEnv('', 'relative-dir'), worktreeTop: null });
    expect(result).toEqual({ status: 'unavailable', reason: 'active_core_unavailable' });
  });
});

describe('content reading and validation', () => {
  it('returns ready with schema version, core version and matching content sha', async () => {
    const dir = await makeDir('ready-core');
    const content = await writeContentFile(dir, 'doc.org', DOCUMENT_A);
    await installCore(dir, 'hc', { contentFile: content, version: '1.2.3', coreVersion: '1.2.3' });
    const result = await readWikiCore({ torchoCore: path.join(dir, 'hc'), worktreeTop: null });
    expect(result).toEqual({
      status: 'ready',
      schemaVersion: 1,
      coreVersion: '1.2.3',
      contentSha256: (await import('node:crypto')).createHash('sha256').update(DOCUMENT_A, 'utf8').digest('hex'),
      content: DOCUMENT_A,
    });
  });

  it('does not cache content between reads', async () => {
    const dir = await makeDir('no-cache');
    const contentFile = await writeContentFile(dir, 'doc.org', DOCUMENT_A);
    const core = await installCore(dir, 'hc', { contentFile });
    const first = await readWikiCore({ torchoCore: core, worktreeTop: null });
    expect(first.status).toBe('ready');
    await fs.writeFile(contentFile, DOCUMENT_B, 'utf8');
    const second = await readWikiCore({ torchoCore: core, worktreeTop: null });
    expect(second.status).toBe('ready');
    if (second.status === 'ready') expect(second.content).toBe(DOCUMENT_B);
  });

  it('maps a failed design-principles run to a read failure without content', async () => {
    const dir = await makeDir('read-fail');
    const marker = path.join(dir, 'run.marker');
    await installCore(dir, 'hc', { designExit: 3, marker });
    const result = await readWikiCore({ torchoCore: path.join(dir, 'hc'), worktreeTop: null });
    expect(result).toEqual({ status: 'unavailable', reason: 'design_principles_read_failed' });
    expect(await markerInvocations(marker)).toEqual(['--version', 'design-principles']);
  });

  it('maps non-JSON output to invalid output', async () => {
    const dir = await makeDir('bad-json');
    await installCore(dir, 'hc', { rawOutput: 'not json at all' });
    const result = await readWikiCore({ torchoCore: path.join(dir, 'hc'), worktreeTop: null });
    expect(result).toEqual({ status: 'unavailable', reason: 'design_principles_invalid_output' });
  });

  it('maps incomplete output fields to invalid output', async () => {
    const dir = await makeDir('missing-fields');
    for (const payload of [
      { schemaVersion: 1, coreVersion: '9.9.1', contentSha256: '0'.repeat(64) },
      { schemaVersion: 1.5, coreVersion: '9.9.1', contentSha256: '0'.repeat(64), content: 'x' },
      { schemaVersion: 1, coreVersion: '9.9.1', contentSha256: 'A'.repeat(64), content: 'x' },
    ]) {
      await installCore(dir, 'hc', { rawOutput: JSON.stringify(payload) });
      const result = await readWikiCore({ torchoCore: path.join(dir, 'hc'), worktreeTop: null });
      expect(result).toEqual({ status: 'unavailable', reason: 'design_principles_invalid_output' });
    }
  });

  it('preserves exact CRLF bytes and matching sha256 when reading documents', async () => {
    const dir = await makeDir('crlf-doc');
    const crlf = '= Design Principles\r\n\r\nLine one.\r\nLine two.\r\n';
    const content = await writeContentFile(dir, 'crlf.org', crlf);
    const core = await installCore(dir, 'hc', { contentFile: content, version: '3.0.0', coreVersion: '3.0.0' });
    const result = await readWikiCore({ torchoCore: core, worktreeTop: null });
    expect(result).toEqual({
      status: 'ready',
      schemaVersion: 1,
      coreVersion: '3.0.0',
      contentSha256: createHash('sha256').update(crlf, 'utf8').digest('hex'),
      content: crlf,
    });
  });

  it('reports schema mismatch without declaredCoreVersion when output omits coreVersion', async () => {
    const dir = await makeDir('schema-2-no-ver');
    await installCore(dir, 'hc', {
      rawOutput: JSON.stringify({ schemaVersion: 2, contentSha256: '0'.repeat(64), content: 'hidden' }),
    });
    const result = await readWikiCore({ torchoCore: path.join(dir, 'hc'), worktreeTop: null });
    expect(result).toEqual({
      status: 'version-mismatch',
      receivedSchemaVersion: 2,
      supportedSchemaVersion: 1,
      binaryVersion: '9.9.1',
    });
    expect('declaredCoreVersion' in result).toBe(false);
    expect('content' in result).toBe(false);
  });

  it('maps a content checksum mismatch to the checksum reason without content', async () => {
    const dir = await makeDir('bad-sha');
    const content = await writeContentFile(dir, 'doc.org', DOCUMENT_A);
    await installCore(dir, 'hc', { contentFile: content, contentSha: '0'.repeat(64) });
    const result = await readWikiCore({ torchoCore: path.join(dir, 'hc'), worktreeTop: null });
    expect(result).toEqual({ status: 'unavailable', reason: 'design_principles_checksum_mismatch' });
  });

  it('reports version mismatch for an unsupported contract version without content', async () => {
    const dir = await makeDir('schema-2');
    const content = await writeContentFile(dir, 'doc.org', DOCUMENT_A);
    await installCore(dir, 'hc', { contentFile: content, schemaVersion: 2 });
    const result = await readWikiCore({ torchoCore: path.join(dir, 'hc'), worktreeTop: null });
    expect(result).toEqual({
      status: 'version-mismatch',
      receivedSchemaVersion: 2,
      supportedSchemaVersion: 1,
      binaryVersion: '9.9.1',
      declaredCoreVersion: '9.9.1',
    });
    expect('content' in result).toBe(false);
  });

  it('reports version mismatch when the output core version differs from the binary', async () => {
    const dir = await makeDir('version-drift');
    const content = await writeContentFile(dir, 'doc.org', DOCUMENT_A);
    await installCore(dir, 'hc', { version: '0.1.23', coreVersion: '0.1.22', contentFile: content });
    const result = await readWikiCore({ torchoCore: path.join(dir, 'hc'), worktreeTop: null });
    expect(result).toEqual({
      status: 'version-mismatch',
      receivedSchemaVersion: 1,
      supportedSchemaVersion: 1,
      binaryVersion: '0.1.23',
      declaredCoreVersion: '0.1.22',
    });
    expect('content' in result).toBe(false);
  });
});

describe('app mode', () => {
  it('does not read PATH in app mode without an explicit path', async () => {
    const dir = await makeDir('app-path');
    const content = await writeContentFile(dir, 'a.org', DOCUMENT_A);
    const marker = path.join(dir, 'app.marker');
    await installCore(dir, 'hc', { contentFile: content, marker });
    const result = await readWikiCore({
      coreMode: 'app',
      coreStatus: 'active_core_unavailable',
      env: pathEnv(dir),
      worktreeTop: null,
    });
    expect(result).toEqual({ status: 'unavailable', reason: 'active_core_unavailable' });
    expect(await markerInvocations(marker)).toEqual([]);
  });

  it('maps every app reason code, missing and unknown values to fixed results', async () => {
    const reasons: AppCoreFailureReason[] = [
      'active_core_unavailable',
      'active_core_not_executable',
      'active_core_outside_repository',
      'wsl_guest_path_unsupported',
    ];
    for (const reason of reasons) {
      const result = await readWikiCore({ coreMode: 'app', coreStatus: reason, env: pathEnv(), worktreeTop: null });
      expect(result).toEqual({ status: 'unavailable', reason });
    }
    const missing = await readWikiCore({ coreMode: 'app', env: pathEnv(), worktreeTop: null });
    expect(missing).toEqual({ status: 'unavailable', reason: 'active_core_fixed_failed' });
    const unknown = await readWikiCore({ coreMode: 'app', coreStatus: 'zzz', env: pathEnv(), worktreeTop: null });
    expect(unknown).toEqual({ status: 'unavailable', reason: 'active_core_fixed_failed' });
  });

  it('rejects a path plus status startup input before executing any candidate', async () => {
    const dir = await makeDir('contradiction');
    const content = await writeContentFile(dir, 'a.org', DOCUMENT_A);
    const marker = path.join(dir, 'never.marker');
    await installCore(dir, 'hc', { contentFile: content, marker });
    const result = await readWikiCore({
      torchoCore: path.join(dir, 'hc'),
      coreMode: 'app',
      coreStatus: 'active_core_unavailable',
      env: pathEnv(dir),
      worktreeTop: null,
    });
    expect(result).toEqual({ status: 'unavailable', reason: 'active_core_fixed_failed' });
    expect(await markerInvocations(marker)).toEqual([]);
  });
});

describe('non-git checkout', () => {
  it('has no worktree boundary outside a Git checkout', async () => {
    const plain = await makeDir('plain');
    const coreBin = path.join(plain, 'corebin');
    await fs.mkdir(coreBin, { recursive: true });
    const content = await writeContentFile(coreBin, 'a.org', DOCUMENT_A);
    const core = await installCore(coreBin, 'hc', { contentFile: content });

    const explicit = await readWikiCore({ torchoCore: core, cwd: plain });
    expect(explicit.status).toBe('ready');

    const discovered = await readWikiCore({ env: pathEnv(coreBin), cwd: plain });
    expect(discovered.status).toBe('ready');
    if (discovered.status === 'ready') expect(discovered.content).toBe(DOCUMENT_A);
  });
});

describe('multi-byte output split across stdout chunks', () => {
  it('preserves a multi-byte character split across two timed writes with its checksum', async () => {
    const dir = await makeDir('split-utf8');
    const text = DOCUMENT_B + '状态机\n';
    const content = await writeContentFile(dir, 'doc.org', text);
    const core = await installCore(dir, 'hc', {
      contentFile: content,
      splitInsideChar: '状',
      slowWritesMs: 30,
    });
    const result = await readWikiCore({ torchoCore: core, worktreeTop: null });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    expect(result.content).toBe(text);
    expect(result.contentSha256).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
  });

  it('keeps ready output intact when a later multi-byte character is split', async () => {
    const dir = await makeDir('slow-utf8');
    const text = 'ascii head 実 tail confirmation\n';
    const content = await writeContentFile(dir, 'doc.org', text);
    const core = await installCore(dir, 'hc', {
      contentFile: content,
      splitInsideChar: '実',
      slowWritesMs: 40,
    });
    const result = await readWikiCore({ torchoCore: core, worktreeTop: null });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    expect(result.content).toBe(text);
    expect(result.contentSha256).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
  });
});
