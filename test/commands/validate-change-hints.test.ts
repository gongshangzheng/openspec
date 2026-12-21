import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

describe('change validation failure hints', () => {
  let temp: string;
  let root: string;

  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-validate-hint-'));
    root = path.join(temp, 'project');
    fs.mkdirSync(path.join(root, 'tspec', 'changes', 'bad', 'specs', 'auth'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
    fs.writeFileSync(
      path.join(root, 'tspec', 'changes', 'bad', 'proposal.org'),
      '#+TITLE: Bad\n* Why\nBecause reasons long enough for validation.\n* What Changes\n- auth\n'
    );
    fs.writeFileSync(
      path.join(root, 'tspec', 'changes', 'bad', 'specs', 'auth', 'spec.org'),
      '* ADDED Requirements\n** Requirement: Broken\nSystem SHALL do it.\n'
    );
  });

  afterEach(() => {
    fs.rmSync(temp, { recursive: true, force: true });
  });

  it('prints the failing source path with line number and the FSM delta header hint', async () => {
    const result = await runCLI(['change', 'validate', 'bad'], { cwd: root });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Failure source: auth/spec.org:2');
    expect(result.stderr).toContain('fsms/*.mmd');
    expect(result.stderr).toContain('%% ADDED/MODIFIED/REMOVED');
  });
});
