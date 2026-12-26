import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { readOrgTasksReadiness } from '../../src/utils/task-progress.js';
import { runCLI } from '../helpers/run-cli.js';

describe('dynamic dependencies in archive readiness', () => {
  let cwd: string;
  let changeDir: string;
  let tasksPath: string;

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-dynamic-archive-')));
    changeDir = path.join(cwd, 'tspec', 'changes', 'dynamic-archive');
    tasksPath = path.join(changeDir, 'tasks.org');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(cwd, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\nskip_specs: true\n');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('reevaluates delivery and graph diagnostics after tag membership changes', async () => {
    const criteria = '- Verified work';
    const evidence = (seq: number) => [
      '** Criteria',
      criteria,
      '** Evidences',
      '*** [PASS] 2026-12-03T00:00:00.000Z Verified',
      ':PROPERTIES:',
      `:ID: 77777777-7777-4777-8777-77777777770${seq}`,
      `:SLUG: rec-0${seq}`,
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${computeCriteriaSha256(criteria)}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      'Checks passed',
    ];
    const baseline = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Member A :pool:',
      ':PROPERTIES:',
      ':ID: member-a',
      ':HANDLE: member-a',
      ':END:',
      ...evidence(1),
      '* DONE Consumer',
      ':PROPERTIES:',
      ':ID: consumer',
      ':HANDLE: consumer',
      ':DEPENDS_ON: tag:pool',
      ':END:',
      ...evidence(2),
      '',
    ].join('\n');
    const addedMember = `${baseline}* TODO Member B :pool:\n:PROPERTIES:\n:ID: member-b\n:HANDLE: member-b\n:END:\n`;
    const mixedCycle = addedMember.replace(':ID: member-b\n:HANDLE: member-b\n:END:', ':ID: member-b\n:HANDLE: member-b\n:DEPENDS_ON: id:consumer\n:END:');
    const archiveDir = path.join(cwd, 'tspec', 'changes', 'archive');
    const check = async (content: string) => {
      await fs.writeFile(tasksPath, content);
      const before = await fs.readFile(tasksPath);
      const validation = await runCLI(['change', 'validate', 'dynamic-archive', '--strict', '--no-cache', '--json'], { cwd });
      const readiness = await readOrgTasksReadiness(changeDir, cwd, 'spec-driven-org');
      const readyCli = await runCLI(['task', 'ready', '--change', 'dynamic-archive', '--json'], { cwd });
      expect(await fs.readFile(tasksPath)).toEqual(before);
      await expect(fs.stat(changeDir)).resolves.toBeDefined();
      await expect(fs.stat(archiveDir)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(readiness.missing).toBe(false);
      if (readiness.missing) throw new Error('expected task readiness');
      return { validation, readiness: readiness.readiness, readyCli };
    };

    const before = await check(baseline);
    expect(before.validation.exitCode, before.validation.stdout + before.validation.stderr).toBe(0);
    expect(before.readiness.ready).toBe(true);
    expect(before.readyCli.exitCode).toBe(0);
    expect(JSON.parse(before.readyCli.stdout).ready).toBe(true);

    const added = await check(addedMember);
    expect(added.validation.exitCode, added.validation.stdout + added.validation.stderr).toBe(0);
    expect(added.readiness.ready).toBe(false);
    expect(added.readyCli.exitCode).toBe(1);
    expect(JSON.parse(added.readyCli.stdout).ready).toBe(false);
    expect(JSON.stringify(added.readiness.issues)).toContain('member-b');
    expect(JSON.stringify(added.readiness.issues)).toContain('consumer');

    const cyclic = await check(mixedCycle);
    expect(cyclic.validation.exitCode).toBe(1);
    expect(cyclic.validation.stdout).toContain('Dependency cycle');
    expect(cyclic.validation.stdout).toContain('tag_depends_on');
    expect(cyclic.validation.stdout).toContain('depends_on');
    expect(cyclic.readiness.ready).toBe(false);
    expect(cyclic.readyCli.exitCode).toBe(1);
    expect(JSON.parse(cyclic.readyCli.stdout).ready).toBe(false);
    expect(JSON.stringify(cyclic.readiness.issues)).toContain('consumer');
  });
});
