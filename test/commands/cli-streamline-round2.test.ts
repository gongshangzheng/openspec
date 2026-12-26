import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

const DELTA = '* ADDED Requirements\n** Requirement: Login\nSystem SHALL login.\n*** Scenario: ok\n- *WHEN* user logs in\n- *THEN* succeed\n';
const SPEC = '* Purpose\nAuth behavior description that is long enough for validation.\n* Requirements\n** Requirement: Login\nSystem SHALL login.\n*** Scenario: ok\n- *WHEN* user logs in\n- *THEN* succeed\n';

describe('streamlined CLI domains', () => {
  let root: string;
  let temp: string;

  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-round2-'));
    root = path.join(temp, 'project');
    fs.mkdirSync(path.join(root, 'tspec', 'changes', 'demo', 'specs', 'auth'), { recursive: true });
    fs.mkdirSync(path.join(root, 'tspec', 'specs', 'auth'), { recursive: true });
    fs.mkdirSync(path.join(root, 'tspec', 'fsms'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
    fs.writeFileSync(
      path.join(root, 'tspec', 'changes', 'demo', '.tspec.yaml'),
      'schema: spec-driven-org\nid: 11111111-1111-4111-8111-111111111111\nslug: demo\nstate: active\ncreated: 2026-12-26\n'
    );
    fs.writeFileSync(path.join(root, 'tspec', 'changes', 'demo', 'proposal.org'), '#+TITLE: Demo\n* Why\nBecause reasons that are long enough for validation.\n* What Changes\n- auth\n');
    fs.writeFileSync(path.join(root, 'tspec', 'changes', 'demo', 'specs', 'auth', 'spec.org'), DELTA);
    fs.writeFileSync(path.join(root, 'tspec', 'specs', 'auth', 'spec.org'), SPEC);
    fs.writeFileSync(path.join(root, 'tspec', 'fsms', 'order.mmd'), 'stateDiagram-v2\n  [*] --> Draft : create\n');
  });

  afterEach(() => {
    fs.rmSync(temp, { recursive: true, force: true });
  });

  it('removes the top-level commands and legacy feature commands', async () => {
    for (const command of ['list', 'show', 'validate', 'context', 'view', 'completion', 'store', 'mcp']) {
      const result = await runCLI([command], { cwd: root });
      expect(result.exitCode, command).not.toBe(0);
      expect(result.stderr + result.stdout, command).toContain(`unknown command '${command}'`);
    }
  });

  it('lists, shows, and validates changes under the change domain', async () => {
    const list = await runCLI(['change', 'list', '--json'], { cwd: root });
    expect(list.exitCode, list.stderr).toBe(0);
    expect(JSON.parse(list.stdout).changes.map((c: { name: string }) => c.name)).toEqual(['demo']);

    const show = await runCLI(['change', 'show', 'demo', '--json'], { cwd: root });
    expect(show.exitCode, show.stderr).toBe(0);
    expect(JSON.parse(show.stdout).changes[0].change).toBe('demo');

    const validate = await runCLI(['change', 'validate', 'demo', '--json'], { cwd: root });
    expect(validate.exitCode, validate.stderr).toBe(0);
    expect(JSON.parse(validate.stdout).items[0]).toMatchObject({ id: 'demo', type: 'change', valid: true });

    const rejected = await runCLI(['change', 'list', '--specs', '--json'], { cwd: root });
    expect(rejected.exitCode).not.toBe(0);
    expect(rejected.stdout).toContain('unknown_option');
  });

  it('lists, shows, validates, and searches specs under the spec domain', async () => {
    const list = await runCLI(['spec', 'list', '--json'], { cwd: root });
    expect(list.exitCode, list.stderr).toBe(0);
    expect(JSON.parse(list.stdout)[0]).toMatchObject({ id: 'auth' });

    const show = await runCLI(['spec', 'show', 'auth', '--json'], { cwd: root });
    expect(show.exitCode, show.stderr).toBe(0);
    expect(JSON.parse(show.stdout).id).toBe('auth');

    const validate = await runCLI(['spec', 'validate', 'auth', '--json'], { cwd: root });
    expect(validate.exitCode, validate.stderr).toBe(0);
    expect(JSON.parse(validate.stdout).items[0]).toMatchObject({ id: 'auth', type: 'spec', valid: true });

    const search = await runCLI(['spec', 'search', 'login', '--json'], { cwd: root });
    expect(search.exitCode, search.stderr).toBe(0);
    expect(JSON.parse(search.stdout)[0].id).toBe('auth');
  });

  it('lists and shows FSMs under the fsm domain', async () => {
    const list = await runCLI(['fsm', 'list', '--json', '-C', root], { cwd: temp });
    expect(list.exitCode, list.stderr).toBe(0);
    expect(JSON.parse(list.stdout).map((f: { name: string }) => f.name)).toEqual(['order']);
  });

  it('merges working context into doctor without a context command', async () => {
    const doctor = await runCLI(['doctor', '--json'], { cwd: root });
    expect(doctor.exitCode, doctor.stderr).toBe(0);
    const payload = JSON.parse(doctor.stdout);
    expect(payload.root.path).toBe(fs.realpathSync(root));
    expect(payload.workingSet.root.path).toBe(fs.realpathSync(root));
    expect(payload.workingSet.members).toEqual([]);
  });
});
