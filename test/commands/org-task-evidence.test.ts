import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

describe('openspec task evidence, done, reopen, and ready CLI commands', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;

  const initialSource = [
    '* Build',
    '** TODO Core parser',
    ':PROPERTIES:',
    ':TASK_ID: 1.1',
    ':END:',
    '*** 描述',
    'Implement parser',
    '*** 验收标准',
    'Parser unit tests pass.',
    '',
    '** TODO CLI integration',
    ':PROPERTIES:',
    ':TASK_ID: 1.2',
    ':DEPENDS_ON: 1.1',
    ':END:',
    '*** 描述',
    'Wire CLI flags',
    '*** 验收标准',
    'CLI tests pass.',
    '',
  ].join('\n');

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-task-ev-cmd-'));
    changeDir = path.join(cwd, 'openspec', 'changes', 'demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    sourcePath = path.join(changeDir, 'tasks.org');
    await fs.writeFile(sourcePath, initialSource, 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('requires a native leaf to start and pass its current acceptance criteria before completion', async () => {
    const source = '* TODO Work\n:PROPERTIES:\n:ID: work\n:END:\n** Acceptance Criteria\nCurrent criteria\n';
    await fs.writeFile(sourcePath, source);
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    const done = () => run(['done', 'id:work']);
    expect(JSON.parse((await done()).stdout).status[0].code).toBe('task_not_doing');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(source);
    expect((await run(['start', 'id:work'])).exitCode).toBe(0);
    const started = await fs.readFile(sourcePath, 'utf8');
    expect(JSON.parse((await done()).stdout).status[0].code).toBe('missing_evidence');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(started);
    expect((await run(['evidence', 'id:work', '--result', 'pass', '--body', 'Tested current behavior'])).exitCode).toBe(0);
    const completed = await done();
    expect(completed.exitCode, completed.stdout + completed.stderr).toBe(0);
    expect((await fs.readFile(sourcePath, 'utf8')).startsWith('* DONE Work\n')).toBe(true);
  });

  it('rolls up valid child outcomes without inventing parent evidence', async () => {
    const fixture = (parentCriteria: string) => [
      '* DOING Parent', ':PROPERTIES:', ':ID: parent', ':END:',
      ...(parentCriteria ? ['** Acceptance Criteria', parentCriteria] : []),
      '** CANCELLED Optional work', ':PROPERTIES:', ':ID: optional', ':END:', '*** Cancellation', 'Not needed.',
      '** DOING Required work', ':PROPERTIES:', ':ID: required', ':END:', '*** Acceptance Criteria', 'Required passes', '',
    ].join('\n');
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    async function completeChild() {
      expect((await run(['evidence', 'id:required', '--result', 'pass', '--body', 'Actual result'])).exitCode).toBe(0);
      expect((await run(['done', 'id:required'])).exitCode).toBe(0);
    }
    await fs.writeFile(sourcePath, fixture(''));
    await completeChild();
    const done = await fs.readFile(sourcePath, 'utf8');
    expect(done).toMatch(/^\* DONE Parent\n:PROPERTIES:\n:ID: parent\n:END:\n\*\* CANCELLED/);
    expect(JSON.parse((await run(['ready'])).stdout).tasks.find((task: { taskId: string }) => task.taskId === 'parent')).toMatchObject({ ready: true, records: [] });
    await fs.writeFile(sourcePath, fixture('Overall passes'));
    await completeChild();
    expect((await fs.readFile(sourcePath, 'utf8')).startsWith('* DOING Parent')).toBe(true);
    expect(JSON.parse((await run(['done', 'id:parent'])).stdout).status[0].code).toBe('missing_evidence');
    await fs.writeFile(sourcePath, fixture('').replace('** DOING Required work', '** CANCELLED Required work') + '*** Cancellation\nAlso not needed.\n');
    expect(JSON.parse((await run(['done', 'id:parent'])).stdout).status[0].code).toBe('unfinished_children');
  });

  it('reopens completed ancestors and invalidates their independent acceptance after reopening a child', async () => {
    const source = [
      '* DOING Parent', ':PROPERTIES:', ':ID: parent', ':END:', '** Acceptance Criteria', 'Whole result works',
      '** DOING Child', ':PROPERTIES:', ':ID: child', ':END:', '*** Acceptance Criteria', 'Child works',
      '* TODO Downstream', ':PROPERTIES:', ':ID: downstream', ':DEPENDS_ON: parent', ':END:', '',
    ].join('\n');
    await fs.writeFile(sourcePath, source);
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    async function verify(id: string, body: string) {
      expect((await run(['evidence', `id:${id}`, '--result', 'pass', '--body', body])).exitCode).toBe(0);
      expect((await run(['done', `id:${id}`])).exitCode).toBe(0);
    }
    await verify('child', 'Original child check');
    await verify('parent', 'Original independent check');
    const reopen = await run(['reopen', 'id:child', '--reason', 'Need to revise child']);
    expect(reopen.exitCode, reopen.stderr + reopen.stdout).toBe(0);
    expect(JSON.parse(reopen.stdout).details).toMatchObject({ reopenedAncestors: ['parent'], dependentTaskIds: ['downstream'] });
    const revised = await fs.readFile(sourcePath, 'utf8');
    expect(revised).toMatch(/^\* DOING Parent/m);
    expect(revised).toMatch(/^\*\* TODO Child/m);
    expect(revised).toContain('Original independent check');
    expect(revised).toContain('* TODO Downstream\n:PROPERTIES:\n:ID: downstream\n:DEPENDS_ON: parent');
    expect((await run(['start', 'id:child'])).exitCode).toBe(0);
    await verify('child', 'Revised child check');
    expect(JSON.parse((await run(['done', 'id:parent'])).stdout).status[0].code).toBe('latest_evidence_not_pass');
    await verify('parent', 'Revised independent check');
    expect((await fs.readFile(sourcePath, 'utf8')).startsWith('* DONE Parent')).toBe(true);
  });

  it('reports raw DONE, verified DONE, cancelled, and closed counts separately for native tasks', async () => {
    const source = [
      '* DOING Deliver', ':PROPERTIES:', ':ID: deliver', ':END:', '** Acceptance Criteria', 'Works',
      '* TODO Skip', ':PROPERTIES:', ':ID: skip', ':END:',
      '* TODO Pending', ':PROPERTIES:', ':ID: pending', ':END:', '',
    ].join('\n');
    await fs.writeFile(sourcePath, source);
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    expect((await run(['evidence', 'id:deliver', '--result', 'pass', '--body', 'Validated'])).exitCode).toBe(0);
    expect((await run(['done', 'id:deliver'])).exitCode).toBe(0);
    expect((await run(['cancel', 'id:skip', '--reason', 'Not required'])).exitCode).toBe(0);
    const ready = await run(['ready']);
    expect(ready.exitCode).toBe(1);
    const expected = { doneCount: 1, verifiedDoneCount: 1, cancelledCount: 1, closedCount: 2 };
    expect(JSON.parse(ready.stdout)).toMatchObject(expected);
    expect(JSON.parse((await run(['list'])).stdout).progress).toEqual(expected);
    const changes = await runCLI(['list', '--json'], { cwd });
    expect(JSON.parse(changes.stdout).changes).toContainEqual(expect.objectContaining({ name: 'demo', completedTasks: 2, totalTasks: 3 }));
    await fs.writeFile(sourcePath, initialSource);
    expect(JSON.parse((await run(['ready'])).stdout)).not.toHaveProperty('cancelledCount');
    expect(JSON.parse((await run(['list'])).stdout)).not.toHaveProperty('progress');
  });

  it('supports evidence, done (including idempotent and stale rejection), reopen with downstream warning, and ready exit codes in text and JSON', async () => {
    // Initially ready fails with exit 1.
    const initialReady = await runCLI(['task', 'ready', '--change', 'demo', '--json'], { cwd });
    expect(initialReady.exitCode).toBe(1);
    const initialJson = JSON.parse(initialReady.stdout);
    expect(initialJson.ready).toBe(false);
    expect(initialJson.total).toBe(2);
    expect(initialJson.doneCount).toBe(0);
    expect(initialJson.verifiedDoneCount).toBe(0);

    // Partial evidence still blocks done.
    const partialRes = await runCLI(
      [
        'task',
        'evidence',
        '1.1',
        '--change',
        'demo',
        '--result',
        'partial',
        '--body',
        'Half verified',
        '--recorded-at',
        '2026-11-29T12:00:00.000Z',
        '--json',
      ],
      { cwd }
    );
    expect(partialRes.exitCode, partialRes.stderr + partialRes.stdout).toBe(0);
    expect(JSON.parse(partialRes.stdout).applied).toBe(true);

    const blockedDone = await runCLI(['task', 'done', '1.1', '--change', 'demo', '--json'], { cwd });
    expect(blockedDone.exitCode).toBe(1);
    expect(JSON.parse(blockedDone.stdout).status[0].code).toBe('latest_evidence_not_pass');

    // Pass evidence then done for 1.1 and 1.2.
    expect(
      (
        await runCLI(
          [
            'task',
            'evidence',
            '1.1',
            '--change',
            'demo',
            '--result',
            'pass',
            '--body',
            'All parser tests passed',
            '--summary',
            'Parser green',
            '--recorded-at',
            '2026-11-29T12:01:00.000Z',
          ],
          { cwd }
        )
      ).exitCode
    ).toBe(0);

    const done1 = await runCLI(['task', 'done', '1.1', '--change', 'demo', '--json'], { cwd });
    expect(done1.exitCode).toBe(0);
    expect(JSON.parse(done1.stdout).changed).toBe(true);

    // Idempotent done on 1.1 returns changed: false.
    const idempotentDone1 = await runCLI(['task', 'done', '1.1', '--change', 'demo', '--json'], {
      cwd,
    });
    expect(idempotentDone1.exitCode).toBe(0);
    expect(JSON.parse(idempotentDone1.stdout).changed).toBe(false);
    expect(JSON.parse(idempotentDone1.stdout).applied).toBe(false);

    expect(
      (
        await runCLI(
          [
            'task',
            'evidence',
            '1.2',
            '--change',
            'demo',
            '--result',
            'pass',
            '--body',
            'CLI green',
            '--recorded-at',
            '2026-11-29T12:02:00.000Z',
          ],
          { cwd }
        )
      ).exitCode
    ).toBe(0);
    expect((await runCLI(['task', 'done', '1.2', '--change', 'demo'], { cwd })).exitCode).toBe(0);

    const readyText = await runCLI(['task', 'ready', '--change', 'demo'], { cwd });
    expect(readyText.exitCode).toBe(0);
    expect(readyText.stdout).toContain('Ready: yes (2/2 verified DONE; raw DONE: 2)');

    // Edit criteria on 1.1 -> stale evidence detected by both ready and done.
    expect(
      (
        await runCLI(
          ['task', 'edit', '1.1', '--change', 'demo', '--criteria', 'Parser unit + edge tests pass.'],
          { cwd }
        )
      ).exitCode
    ).toBe(0);

    const staleReady = await runCLI(['task', 'ready', '--change', 'demo', '--json'], { cwd });
    expect(staleReady.exitCode).toBe(1);
    const staleJson = JSON.parse(staleReady.stdout);
    expect(staleJson.doneCount).toBe(2);
    expect(staleJson.verifiedDoneCount).toBe(0);
    expect(staleJson.issues.map((i: { code: string }) => i.code)).toEqual([
      'stale_evidence',
      'unsatisfied_dependency',
    ]);

    const staleDone = await runCLI(['task', 'done', '1.1', '--change', 'demo', '--json'], { cwd });
    expect(staleDone.exitCode).toBe(1);
    expect(JSON.parse(staleDone.stdout).status[0].code).toBe('stale_evidence');

    // Reopen 1.1 -> flips to TODO, appends [REOPENED], warns about 1.2.
    const reopenRes = await runCLI(
      [
        'task',
        'reopen',
        '1.1',
        '--change',
        'demo',
        '--reason',
        'Need edge-case check',
        '--recorded-at',
        '2026-11-29T12:05:00.000Z',
        '--json',
      ],
      { cwd }
    );
    expect(reopenRes.exitCode).toBe(0);
    const reopenJson = JSON.parse(reopenRes.stdout);
    expect(reopenJson.details.dependentTaskIds).toEqual(['1.2']);
    expect(reopenJson.summary).toContain('1.2');

    // Reopen on already TODO task fails.
    const reopenAgain = await runCLI(['task', 'reopen', '1.1', '--change', 'demo'], { cwd });
    expect(reopenAgain.exitCode).toBe(1);
  });

  it('rejects non-Org changes and supports --store targeting', async () => {
    const mdDir = path.join(cwd, 'openspec', 'changes', 'md-change');
    await fs.mkdir(mdDir, { recursive: true });
    await fs.writeFile(path.join(mdDir, '.openspec.yaml'), 'schema: spec-driven\n');
    await fs.writeFile(path.join(mdDir, 'tasks.md'), '- [ ] MD task\n');

    const mdReady = await runCLI(['task', 'ready', '--change', 'md-change'], { cwd });
    expect(mdReady.exitCode).toBe(1);
    expect(mdReady.stderr + mdReady.stdout).toContain('does not use the Org workflow');

    const storeRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-ev-store-'));
    const xdgConfig = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-ev-cfg-'));
    const xdgData = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-ev-data-'));
    const outsideCwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-ev-out-'));
    const env = { XDG_CONFIG_HOME: xdgConfig, XDG_DATA_HOME: xdgData };

    try {
      expect(
        (
          await runCLI(['store', 'setup', 'org-store', '--path', storeRoot, '--no-init-git', '--json'], {
            cwd: outsideCwd,
            env,
          })
        ).exitCode
      ).toBe(0);
      const storeChange = JSON.parse(
        (
          await runCLI(
            ['new', 'change', 'stored', '--schema', 'spec-driven-org', '--store', 'org-store', '--json'],
            { cwd: outsideCwd, env }
          )
        ).stdout
      ).change;
      await fs.writeFile(
        path.join(storeChange.path, 'tasks.org'),
        [
          '* Build',
          '** TODO Store task',
          ':PROPERTIES:',
          ':TASK_ID: 1.1',
          ':END:',
          '*** 验收标准',
          'Store check passes.',
          '',
        ].join('\n'),
        'utf-8'
      );

      expect(
        (
          await runCLI(
            [
              'task',
              'evidence',
              '1.1',
              '--change',
              'stored',
              '--store',
              'org-store',
              '--result',
              'pass',
              '--body',
              'ok',
            ],
            { cwd: outsideCwd, env }
          )
        ).exitCode
      ).toBe(0);
      expect(
        (
          await runCLI(['task', 'done', '1.1', '--change', 'stored', '--store', 'org-store'], {
            cwd: outsideCwd,
            env,
          })
        ).exitCode
      ).toBe(0);
      const storeReady = await runCLI(
        ['task', 'ready', '--change', 'stored', '--store', 'org-store', '--json'],
        { cwd: outsideCwd, env }
      );
      expect(storeReady.exitCode).toBe(0);
      expect(JSON.parse(storeReady.stdout).ready).toBe(true);
      expect(JSON.parse(storeReady.stdout).root.store_id).toBe('org-store');
    } finally {
      await fs.rm(storeRoot, { recursive: true, force: true });
      await fs.rm(xdgConfig, { recursive: true, force: true });
      await fs.rm(xdgData, { recursive: true, force: true });
      await fs.rm(outsideCwd, { recursive: true, force: true });
    }
  });
});
