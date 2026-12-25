import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runCLI } from '../helpers/run-cli.js';
import { snapshotDirectory } from '../helpers/fs-snapshot.js';
import { cleanupTempPath } from '../helpers/temp-cleanup.js';

/**
 * `-C <dir>` (alias `--cwd`) names the directory a root-scoped command starts
 * from. Every command that resolves an OpenSpec root must behave exactly as if
 * it had been started inside that directory, and the calling root must stay
 * untouched. These run the real CLI against two sibling roots.
 */

const TIMEOUT_MS = 180_000;

// B-only content, so a command that silently used A cannot produce B's output.
const B_ONLY_SPEC = `#+TITLE: billing

* Purpose

Billing rules only the B root declares.

* Requirements

** Requirement: Billing is charged
The system SHALL charge for usage.

*** Scenario: Charge on use
- *WHEN* usage is recorded
- *THEN* a charge is created
`;

/** Durations are wall-clock noise, not root selection. */
function withoutDurations(text: string): string {
  return text.replace(/"durationMs": \d+/gu, '"durationMs": 0');
}

interface Fixture {
  temp: string;
  a: string;
  b: string;
  env: NodeJS.ProcessEnv;
  aSnapshot: Map<string, string>;
}

async function initRoot(root: string, changeName: string, env: NodeJS.ProcessEnv): Promise<void> {
  await fs.mkdir(root, { recursive: true });
  const init = await runCLI(['init', '--tools', 'none'], { cwd: root, env });
  expect(init.exitCode, init.stdout + init.stderr).toBe(0);
  const created = await runCLI(['change', 'new', changeName, '--clarified', '--json'], { cwd: root, env });
  expect(created.exitCode, created.stdout + created.stderr).toBe(0);
}

describe('openspec -C on every root-scoped command', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-cwd-commands-'));
    const a = path.join(temp, 'a');
    const b = path.join(temp, 'b');
    const env = {
      XDG_CONFIG_HOME: path.join(temp, 'config'),
      XDG_DATA_HOME: path.join(temp, 'data'),
    };
    await initRoot(a, 'alpha', env);
    await initRoot(b, 'beta', env);
    // A project-local schema and a spec exist only in B, so `schemas` and
    // `view` have root-dependent output like the rest of the matrix.
    const schema = await runCLI(
      ['schema', 'init', 'b-only', '--description', 'B only schema', '--artifacts', 'proposal,specs', '--json'],
      { cwd: b, env }
    );
    expect(schema.exitCode, schema.stdout + schema.stderr).toBe(0);
    await fs.mkdir(path.join(b, 'tspec', 'specs', 'billing'), { recursive: true });
    await fs.writeFile(path.join(b, 'tspec', 'specs', 'billing', 'spec.org'), B_ONLY_SPEC);

    fixture = { temp, a, b, env, aSnapshot: snapshotDirectory(a) };
  }, TIMEOUT_MS);

  afterAll(() => {
    cleanupTempPath(fixture?.temp);
  });

  it('resolves each root-scoped command from B exactly as running inside B', async () => {
    const { a, b, env } = fixture;
    // `beta` exists only in B, `b-only`/`billing` only in B: a command that
    // ignored `-C` would answer from A and differ from the in-B run.
    const cases: Array<{ name: string; args: string[] }> = [
      { name: 'change list', args: ['change', 'list', '--json'] },
      { name: 'spec list', args: ['spec', 'list', '--json'] },
      { name: 'change validate', args: ['change', 'validate', '--all', '--json'] },
      { name: 'change show', args: ['change', 'show', 'beta', '--json'] },
      { name: 'sync', args: ['sync', 'beta', '--json'] },
      { name: 'schemas', args: ['schemas', '--json'] },
      { name: 'status', args: ['status', '--change', 'beta', '--json'] },
      { name: 'instructions', args: ['instructions', 'proposal', '--change', 'beta', '--json'] },
      { name: 'doctor', args: ['doctor', '--json'] },
    ];

    for (const entry of cases) {
      const viaFlag = await runCLI([...entry.args, '-C', b], { cwd: a, env });
      const inB = await runCLI(entry.args, { cwd: b, env });
      const inA = await runCLI(entry.args, { cwd: a, env });

      expect(viaFlag.exitCode, `${entry.name} exit ${viaFlag.stdout}${viaFlag.stderr}`).toBe(inB.exitCode);
      expect(withoutDurations(viaFlag.stdout), `${entry.name} stdout`).toBe(withoutDurations(inB.stdout));
      expect(withoutDurations(viaFlag.stderr), `${entry.name} stderr`).toBe(withoutDurations(inB.stderr));
      // The flag has to be what changed the answer.
      expect(
        withoutDurations(inA.stdout) + withoutDurations(inA.stderr),
        `${entry.name} without -C still reads A`
      ).not.toBe(withoutDurations(inB.stdout) + withoutDurations(inB.stderr));
    }

    // The calling root stays byte-identical.
    expect(snapshotDirectory(a)).toEqual(fixture.aSnapshot);
  }, TIMEOUT_MS);

  it('treats --cwd exactly like -C', async () => {
    const { a, b, env } = fixture;
    for (const args of [['change', 'list', '--json'], ['status', '--change', 'beta', '--json'], ['doctor', '--json']]) {
      const short = await runCLI([...args, '-C', b], { cwd: a, env });
      const long = await runCLI([...args, '--cwd', b], { cwd: a, env });
      expect(long.exitCode, `${args.join(' ')} exit`).toBe(short.exitCode);
      expect(withoutDurations(long.stdout), `${args.join(' ')} stdout`).toBe(withoutDurations(short.stdout));
      expect(JSON.parse(long.stdout).root.path).toBe(await fs.realpath(b));
    }
  }, TIMEOUT_MS);

  it('writes through -C: change new and archive land in B, never in A', async () => {
    const { a, b, env } = fixture;

    const created = await runCLI(['change', 'new', 'gamma', '-C', b, '--clarified', '--json'], { cwd: a, env });
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const createdPayload = JSON.parse(created.stdout);
    expect(createdPayload.root).toMatchObject({ path: await fs.realpath(b), source: 'nearest' });
    expect(createdPayload.change.path).toBe(path.join(await fs.realpath(b), 'tspec', 'changes', 'gamma'));
    await expect(fs.access(path.join(b, 'tspec', 'changes', 'gamma'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(a, 'tspec', 'changes', 'gamma'))).rejects.toMatchObject({ code: 'ENOENT' });

    const archived = await runCLI(['archive', 'beta', '--yes', '--no-validate', '--json', '-C', b], { cwd: a, env });
    expect(archived.exitCode, archived.stdout + archived.stderr).toBe(0);
    const archivedPayload = JSON.parse(archived.stdout);
    expect(archivedPayload.archive.change).toBe('beta');
    expect(archivedPayload.root.path).toBe(await fs.realpath(b));
    const archivedDirs = await fs.readdir(path.join(b, 'tspec', 'changes', 'archive'));
    expect(archivedDirs.some((entry) => entry.endsWith('-beta'))).toBe(true);
    await expect(fs.access(path.join(a, 'tspec', 'changes', 'beta'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readdir(path.join(a, 'tspec', 'changes'))).toEqual(['alpha', 'archive']);

    expect(snapshotDirectory(a)).toEqual(fixture.aSnapshot);
  }, TIMEOUT_MS);

  it('rejects a start directory that is not an existing directory, and names a rootless one', async () => {
    const { temp, a, b, env } = fixture;
    const missing = path.join(temp, 'missing');
    const file = path.join(temp, 'plain-file');
    await fs.writeFile(file, 'not a directory');
    const empty = path.join(temp, 'empty');
    await fs.mkdir(empty);

    for (const bad of [missing, file]) {
      const human = await runCLI(['change', 'list', '-C', bad], { cwd: a, env });
      expect(human.exitCode, `change list -C ${bad}`).not.toBe(0);
      expect(human.stdout).toBe('');
      expect(human.stderr).toContain(bad);
      expect(human.stderr).toContain('-C <existing-directory>');

      const json = await runCLI(['change', 'list', '--json', '--cwd', bad], { cwd: a, env });
      expect(json.exitCode).not.toBe(0);
      const payload = JSON.parse(json.stdout);
      // One parseable document on stdout: the rejection happens while the
      // option is parsed, so it carries the diagnostic envelope, not a
      // command-specific null shape.
      expect(payload.status).toHaveLength(1);
      expect(payload.status[0]).toMatchObject({ code: 'invalid_cwd', fix: 'Rerun with -C <existing-directory>.' });
    }

    // A file is rejected before the file itself can be read as a root.
    const viaShow = await runCLI(['change', 'show', 'beta', '-C', file], { cwd: a, env });
    expect(viaShow.exitCode).not.toBe(0);
    expect(viaShow.stdout).toBe('');

    // `-C` never becomes an implicit root, on any command.
    const list = await runCLI(['change', 'list', '--json', '-C', empty], { cwd: a, env });
    expect(list.exitCode).not.toBe(0);
    const listPayload = JSON.parse(list.stdout);
    expect(listPayload.changes).toEqual([]);
    const listDiagnostic = listPayload.status[0];
    expect(listDiagnostic.code).toBe('no_openspec_root');
    expect(listDiagnostic.message).toContain(empty);
    expect(listDiagnostic.fix).toContain('tspec init');

    const archive = await runCLI(['archive', 'beta', '--json', '-C', empty], { cwd: a, env });
    expect(archive.exitCode).not.toBe(0);
    const archivePayload = JSON.parse(archive.stdout);
    expect(archivePayload.archive).toBeNull();
    expect(archivePayload.status[0]).toMatchObject({ code: 'no_openspec_root' });
    expect(archivePayload.status[0].message).toContain(empty);

    const doctor = await runCLI(['doctor', '--json', '-C', empty], { cwd: a, env });
    expect(doctor.exitCode).not.toBe(0);
    const doctorPayload = JSON.parse(doctor.stdout);
    expect(doctorPayload.root).toBeNull();
    expect(doctorPayload.status[0]).toMatchObject({ code: 'no_openspec_root' });

    // Nothing above wrote anything into the calling root.
    expect(snapshotDirectory(a)).toEqual(fixture.aSnapshot);
    expect(snapshotDirectory(b).size).toBeGreaterThan(0);
  }, TIMEOUT_MS);

  it('declares -C in discovery metadata only for commands that accept it', async () => {
    const { a, env } = fixture;
    const discovery = await runCLI(['--help', '--json'], { cwd: a, env });
    expect(discovery.exitCode, discovery.stderr).toBe(0);
    const commands = (
      JSON.parse(discovery.stdout) as { commands: Array<{ path: string[]; options: Array<{ flags: string }> }> }
    ).commands;
    const hasCwd = (commandPath: string): boolean => {
      const entry = commands.find((candidate) => candidate.path.join(' ') === commandPath);
      expect(entry, `${commandPath} discovery entry`).toBeDefined();
      return entry!.options.some((option) => option.flags.includes('-C, --cwd'));
    };
    for (const commandPath of [
      'change list',
      'change show',
      'change new',
      'change validate',
      'spec list',
      'spec show',
      'status',
      'instructions',
      'sync',
      'archive',
      'schemas',
      'doctor',
    ]) {
      expect(hasCwd(commandPath), `${commandPath} -C, --cwd`).toBe(true);
    }
    for (const commandPath of ['version', 'init', 'update']) {
      expect(hasCwd(commandPath), `${commandPath} should not declare -C, --cwd`).toBe(false);
    }

    // A command that cannot use the option rejects it instead of ignoring it.
    const rejected = await runCLI(['version', '-C', a], { cwd: a, env });
    expect(rejected.exitCode).not.toBe(0);
    expect(rejected.stderr).toContain("unknown option '-C'");
  }, TIMEOUT_MS);
});
