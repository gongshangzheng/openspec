import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// These cases spawn the OpenSpec CLI for most assertions; the suite default of 10s
// is too tight on a slow volume and produces false reds. A hang still surfaces, later.
vi.setConfig({ testTimeout: 60_000 });

import { promises as fs } from 'node:fs';
import { realpathSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ORG_TASK_GRAPH_FILENAME,
  computeOrgTaskSourceSha256,
  resolveOrgTaskGraphPaths,
  validatePersistedOrgTaskGraph,
} from '../../src/core/org-task-graph-store.js';
import { runCLI } from '../helpers/run-cli.js';

describe('tspec task evidence, done, reopen, and ready CLI commands', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;

  const initialSource = [
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
    '* TODO Build',
    ':PROPERTIES:',
    ':ID: build',
    ':END:',
    '** TODO Core parser',
    ':PROPERTIES:',
    ':ID: parser',
    ':DRIVER: driver-1',
    ':END:',
    'Implement parser',
    '*** Criteria',
    'Parser unit tests pass.',
    '',
    '** TODO CLI integration',
    ':PROPERTIES:',
    ':ID: cli',
    ':DRIVER: driver-2',
    ':DEPENDS_ON: parser',
    ':END:',
    'Wire CLI flags',
    '*** Criteria',
    'CLI tests pass.',
    '',
  ].join('\n');

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-task-ev-cmd-'));
    changeDir = path.join(cwd, 'tspec', 'changes', 'demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000001',
        'slug: demo',
        'state: active',
        'created: 2026-01-01',
        '',
      ].join('\n')
    );
    sourcePath = path.join(changeDir, 'tasks.org');
    await fs.writeFile(sourcePath, initialSource, 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('requires a native leaf to start, submit to VERIFY, and pass independent acceptance', async () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
      '* TODO Work',
      ':PROPERTIES:',
      ':ID: work',
      ':DRIVER: driver-1',
      ':END:',
      '** Criteria',
      'Current criteria',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, source);
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    const accept = () => run(['accept', 'id:work', '--recorder', 'tester-1']);
    expect(JSON.parse((await accept()).stdout).status[0].code).toBe('task_not_verify');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(source);
    expect((await run(['start', 'id:work'])).exitCode).toBe(0);
    const started = await fs.readFile(sourcePath, 'utf8');
    expect(JSON.parse((await accept()).stdout).status[0].code).toBe('task_not_verify');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(started);
    expect((await run(['submit', 'id:work'])).exitCode).toBe(0);
    const completed = await accept();
    expect(completed.exitCode, completed.stdout + completed.stderr).toBe(0);
    const content = await fs.readFile(sourcePath, 'utf8');
    expect(content).toContain('* DONE Work\n');
    expect(content).toContain(':RECORDER: tester-1');
  });

  it('derives parent delivery purely from leaf outcomes and rejects parent evidence or acceptance', async () => {
    const fixture = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
      '* DOING Parent', ':PROPERTIES:', ':ID: parent', ':END:',
      '** CANCELLED Optional work', ':PROPERTIES:', ':ID: optional', ':END:', '*** Cancellation', 'Not needed.',
      '** DOING Required work', ':PROPERTIES:', ':ID: required', ':DRIVER: driver-1', ':END:', '*** Criteria', 'Required passes', '',
    ].join('\n');
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    await fs.writeFile(sourcePath, fixture);
    expect(JSON.parse((await run(['evidence', 'id:parent', '--result', 'pass', '--body', 'No'])).stdout).status[0].code).toBe('parent_task_no_evidence');
    expect(JSON.parse((await run(['accept', 'id:parent', '--recorder', 'tester-1'])).stdout).status[0].code).toBe('parent_task_not_acceptable');
    expect((await run(['submit', 'id:required'])).exitCode).toBe(0);
    expect((await run(['accept', 'id:required', '--recorder', 'tester-1'])).exitCode).toBe(0);
    expect(JSON.parse((await run(['ready'])).stdout)).toMatchObject({ ready: true, verifiedDoneCount: 1 });
  });

  it('reopens delivered ancestors when reopening a child and blocks downstream until re-verified', async () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
      '* TODO Parent', ':PROPERTIES:', ':ID: parent', ':HANDLE: parent', ':END:',
      '** DOING Child', ':PROPERTIES:', ':ID: child', ':HANDLE: child', ':DRIVER: driver-1', ':END:', '*** Criteria', 'Child works',
      '* TODO Downstream', ':PROPERTIES:', ':ID: downstream', ':HANDLE: downstream', ':DEPENDS_ON: parent', ':END:', '',
    ].join('\n');
    await fs.writeFile(sourcePath, source);
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    expect((await run(['submit', 'id:child'])).exitCode).toBe(0);
    expect((await run(['accept', 'id:child', '--recorder', 'tester-1'])).exitCode).toBe(0);
    const reopen = await run(['reopen', 'id:child', '--reason', 'Need to revise child']);
    expect(reopen.exitCode, reopen.stderr + reopen.stdout).toBe(0);
    expect(JSON.parse(reopen.stdout).details).toMatchObject({ dependentTaskIds: ['downstream'] });
    const revised = await fs.readFile(sourcePath, 'utf8');
    expect(revised).toMatch(/^\*\* TODO Child/m);
    expect(revised).toContain('* TODO Downstream\n:PROPERTIES:\n:ID: downstream\n:HANDLE: downstream\n:DEPENDS_ON: parent');
    expect(JSON.parse((await run(['next'])).stdout).groups).toEqual([
      { change: 'demo', tasks: [{ task: 'child', title: 'Child' }] },
    ]);
    const blockedDownstream = await run(['start', 'id:downstream']);
    expect(blockedDownstream.exitCode).toBe(1);
    expect(JSON.parse(blockedDownstream.stdout).status[0].code).toBe('unsatisfied_dependency');
    expect((await run(['start', 'id:child'])).exitCode).toBe(0);
    expect((await run(['submit', 'id:child'])).exitCode).toBe(0);
    expect((await run(['accept', 'id:child', '--recorder', 'tester-1'])).exitCode).toBe(0);
    expect(JSON.parse((await run(['next'])).stdout).groups).toEqual([
      { change: 'demo', tasks: [{ task: 'downstream', title: 'Downstream' }] },
    ]);
  }, 30_000);

  it('reports raw DONE, verified DONE, cancelled, and closed counts separately for native tasks', async () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
      '* DOING Deliver', ':PROPERTIES:', ':ID: deliver', ':HANDLE: deliver', ':DRIVER: driver-1', ':END:', '** Criteria', 'Works',
      '* TODO Skip', ':PROPERTIES:', ':ID: skip', ':HANDLE: skip', ':END:',
      '* TODO Pending', ':PROPERTIES:', ':ID: pending', ':HANDLE: pending', ':END:', '',
    ].join('\n');
    await fs.writeFile(sourcePath, source);
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    expect((await run(['submit', 'id:deliver'])).exitCode).toBe(0);
    expect((await run(['accept', 'id:deliver', '--recorder', 'tester-1'])).exitCode).toBe(0);
    expect((await run(['cancel', 'id:skip', '--reason', 'Not required'])).exitCode).toBe(0);
    const ready = await run(['ready']);
    expect(ready.exitCode).toBe(1);
    const expected = {
      doneCount: 1,
      verifiedDoneCount: 1,
      cancelledCount: 1,
      abortedCount: 0,
      closedCount: 2,
    };
    expect(JSON.parse(ready.stdout)).toMatchObject(expected);
    for (const action of ['current', 'graph']) {
      const removed = await run([action]);
      expect(removed.exitCode).toBe(1);
      expect(removed.stdout).toContain('unknown command');
    }
    const listWithoutId = await run(['list']);
    expect(listWithoutId.exitCode).toBe(1);
    expect(JSON.parse(listWithoutId.stdout).status[0].code).toBe('missing_argument');
    const changes = await runCLI(['change', 'list', '--json'], { cwd });
    expect(JSON.parse(changes.stdout).changes).toContainEqual(expect.objectContaining({ name: 'demo', completedTasks: 2, totalTasks: 3 }));
  });

  it('supports evidence, submit/accept (including second-accept rejection), reopen with downstream warning, and ready exit codes in text and JSON', async () => {
    // Initially ready fails with exit 1.
    const initialReady = await runCLI(['task', 'ready', '--change', 'demo', '--json'], { cwd });
    expect(initialReady.exitCode).toBe(1);
    const initialJson = JSON.parse(initialReady.stdout);
    expect(initialJson.ready).toBe(false);
    expect(initialJson.total).toBe(2);
    expect(initialJson.doneCount).toBe(0);
    expect(initialJson.verifiedDoneCount).toBe(0);

    // Partial evidence still blocks done.
    expect((await runCLI(['task', 'start', 'id:parser', '--change', 'demo'], { cwd })).exitCode).toBe(0);
    const partialRes = await runCLI(
      [
        'task',
        'evidence',
        'id:parser',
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

    const blockedAccept = await runCLI(
      ['task', 'accept', 'id:parser', '--change', 'demo', '--recorder', 'tester-1', '--json'],
      { cwd }
    );
    expect(blockedAccept.exitCode).toBe(1);
    expect(JSON.parse(blockedAccept.stdout).status[0].code).toBe('task_not_verify');

    // Pass evidence then done for 1.1 and 1.2.
    expect(
      (
        await runCLI(
          [
            'task',
            'evidence',
            'id:parser',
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

    expect((await runCLI(['task', 'submit', 'id:parser', '--change', 'demo'], { cwd })).exitCode).toBe(0);
    const done1 = await runCLI(
      [
        'task',
        'accept',
        'id:parser',
        '--change',
        'demo',
        '--recorder',
        'tester-1',
        '--recorded-at',
        '2026-11-29T12:01:30.000Z',
        '--json',
      ],
      { cwd }
    );
    expect(done1.exitCode).toBe(0);
    expect(JSON.parse(done1.stdout).changed).toBe(true);

    // A second accept on the DONE leaf is rejected without rewriting it.
    const secondAccept = await runCLI(
      ['task', 'accept', 'id:parser', '--change', 'demo', '--recorder', 'tester-1', '--json'],
      { cwd }
    );
    expect(secondAccept.exitCode).toBe(1);
    expect(JSON.parse(secondAccept.stdout).status[0].code).toBe('task_not_verify');

    expect((await runCLI(['task', 'start', 'id:cli', '--change', 'demo'], { cwd })).exitCode).toBe(0);
    expect(
      (
        await runCLI(
          [
            'task',
            'evidence',
            'id:cli',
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
    expect((await runCLI(['task', 'submit', 'id:cli', '--change', 'demo'], { cwd })).exitCode).toBe(0);
    expect(
      (await runCLI(['task', 'accept', 'id:cli', '--change', 'demo', '--recorder', 'tester-2'], { cwd }))
        .exitCode
    ).toBe(0);

    const readyText = await runCLI(['task', 'ready', '--change', 'demo'], { cwd });
    expect(readyText.exitCode).toBe(0);
    expect(readyText.stdout).toContain('Ready: yes (2/2 verified DONE; raw DONE: 2');

    // Edit criteria on 1.1 -> stale evidence detected by both ready and done.
    expect(
      (
        await runCLI(
          ['task', 'edit', 'id:parser', '--change', 'demo', '--criteria', 'Parser unit + edge tests pass.'],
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

    const staleAccept = await runCLI(
      ['task', 'accept', 'id:parser', '--change', 'demo', '--recorder', 'tester-1', '--json'],
      { cwd }
    );
    expect(staleAccept.exitCode).toBe(1);
    expect(JSON.parse(staleAccept.stdout).status[0].code).toBe('task_not_verify');

    // Refresh pass evidence on 1.1 so it is delivered before testing reopen downstream impact.
    expect(
      (
        await runCLI(
          [
            'task',
            'evidence',
            'id:parser',
            '--change',
            'demo',
            '--result',
            'pass',
            '--body',
            'Fresh verification before reopen',
            '--recorded-at',
            '2026-11-29T12:03:00.000Z',
          ],
          { cwd }
        )
      ).exitCode
    ).toBe(0);

    // Reopen 1.1 -> flips to TODO, appends [REOPENED], warns about 1.2 (id:cli).
    const reopenRes = await runCLI(
      [
        'task',
        'reopen',
        'id:parser',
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
    expect(reopenJson.details.dependentTaskIds).toEqual(['cli']);
    expect(reopenJson.summary).toContain('cli');

    // Reopen on already TODO task fails.
    const reopenAgain = await runCLI(['task', 'reopen', 'id:parser', '--change', 'demo'], { cwd });
    expect(reopenAgain.exitCode).toBe(1);
  });

  it('rejects non-Org changes', async () => {
    const mdDir = path.join(cwd, 'tspec', 'changes', 'md-change');
    await fs.mkdir(mdDir, { recursive: true });
    await fs.writeFile(path.join(mdDir, '.tspec.yaml'), 'schema: spec-driven\n');
    await fs.writeFile(path.join(mdDir, 'tasks.md'), '- [ ] MD task\n');

    const mdReady = await runCLI(['task', 'ready', '--change', 'md-change'], { cwd });
    expect(mdReady.exitCode).toBe(1);
    expect(mdReady.stderr + mdReady.stdout).toContain('does not use the Org workflow');
  });
});

describe('org-task-evidence (workflow-v1 leaf-only evidence and done)', () => {
  let cwd: string;
  let tasksFile: string;
  const leafModelHeader = [
    '#+TITLE: Leaf Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
    '',
  ].join('\n');

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-leaf-ev-cmd-'));
    const changeDir = path.join(cwd, 'tspec', 'changes', 'leaf-ev');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000002',
        'slug: leaf-ev',
        'state: active',
        'created: 2026-01-01',
        '',
      ].join('\n')
    );
    tasksFile = path.join(changeDir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('rejects parent evidence and acceptance while preserving BOM+CRLF and rejecting non-VERIFY leaves', async () => {
    const bomCrlf =
      '\uFEFF' +
      [
        '#+TITLE: Leaf Tasks',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
        '',
        '* TODO Parent Scope',
        ':PROPERTIES:',
        ':ID: parent-1',
        ':END:',
        '** DOING Child Leaf',
        ':PROPERTIES:',
        ':ID: child-1',
        ':DRIVER: driver-1',
        ':END:',
        '*** Criteria',
        '- Current leaf check',
        '',
      ].join('\r\n');
    const rawBytes = Buffer.from(bomCrlf, 'utf-8');
    await fs.writeFile(tasksFile, rawBytes);

    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'leaf-ev', '--json'], { cwd });

    const parentEv = await run([
      'evidence',
      'id:parent-1',
      '--result',
      'pass',
      '--body',
      'No parent evidence',
    ]);
    expect(parentEv.exitCode).toBe(1);
    expect(JSON.parse(parentEv.stdout).status[0].code).toBe('parent_task_no_evidence');

    const parentAccept = await run(['accept', 'id:parent-1', '--recorder', 'tester-1']);
    expect(parentAccept.exitCode).toBe(1);
    expect(JSON.parse(parentAccept.stdout).status[0].code).toBe('parent_task_not_acceptable');
    expect(Buffer.compare(await fs.readFile(tasksFile), rawBytes)).toBe(0);

    const notVerifyAccept = await run(['accept', 'id:child-1', '--recorder', 'tester-1']);
    expect(notVerifyAccept.exitCode).toBe(1);
    expect(JSON.parse(notVerifyAccept.stdout).status[0].code).toBe('task_not_verify');
    expect(Buffer.compare(await fs.readFile(tasksFile), rawBytes)).toBe(0);
  }, 20_000);

  it('appends leaf evidence, rejects blocked acceptance, and materializes ancestor headings', async () => {
    const content = [
      leafModelHeader,
      '* DONE Upstream Unverified',
      ':PROPERTIES:',
      ':ID: upstream-1',
      ':HANDLE: upstream-1',
      ':END:',
      '** Criteria',
      '- Upstream check',
      '* TODO Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-1',
      ':HANDLE: parent-1',
      ':DEPENDS_ON: upstream-1',
      ':END:',
      '** DOING Child Leaf',
      ':PROPERTIES:',
      ':ID: child-1',
      ':HANDLE: child-1',
      ':DRIVER: driver-1',
      ':END:',
      '*** Criteria',
      '- Leaf passes v1',
      '*** Evidences',
      '**** [FAIL] Earlier failure',
      ':PROPERTIES:',
      ':ID: 3f215294-68ff-5241-a068-25d3096ce1ee',
      ':SLUG: rec-01',
      ':RESULT: fail',
      ':CRITERIA_SHA256: old',
      ':RECORDED_AT: 2026-12-02T09:00:00Z',
      ':END:',
      'Keep history',
      '* TODO Downstream Waiting On Parent',
      ':PROPERTIES:',
      ':ID: down-1',
      ':HANDLE: down-1',
      ':DEPENDS_ON: parent-1',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(tasksFile, content, 'utf-8');
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'leaf-ev', '--json'], { cwd });

    // Appending pass evidence on leaf preserves history; submission moves it to VERIFY, but acceptance is blocked because ancestor depends on unverified upstream-1.
    expect(
      (await run(['evidence', 'id:child-1', '--result', 'pass', '--body', 'Leaf verified v1'])).exitCode
    ).toBe(0);
    expect((await run(['submit', 'id:child-1'])).exitCode).toBe(0);
    const blockedAccept = await run(['accept', 'id:child-1', '--recorder', 'tester-1']);
    expect(blockedAccept.exitCode).toBe(1);
    expect(JSON.parse(blockedAccept.stdout).status[0].code).toBe('unsatisfied_dependency');

    // Verify upstream-1, then accept child-1 -> derives parent-1 delivery and materializes its title.
    expect(
      (await run(['evidence', 'id:upstream-1', '--result', 'pass', '--body', 'Upstream verified'])).exitCode
    ).toBe(0);
    const doneRes = await run(['accept', 'id:child-1', '--recorder', 'tester-1']);
    expect(doneRes.exitCode, doneRes.stderr + doneRes.stdout).toBe(0);
    expect(JSON.parse(doneRes.stdout).details.deliveredAncestors).toEqual(['parent-1']);

    const afterDone = await fs.readFile(tasksFile, 'utf-8');
    expect(afterDone).toContain('* DONE Parent Scope\n');
    expect(afterDone).toContain('Keep history');
    expect(afterDone).toContain('Leaf verified v1');

    // Downstream waiting on parent-1 becomes ready cleanly.
    const nextAfter = await run(['next']);
    expect(nextAfter.exitCode).toBe(0);
    expect(JSON.parse(nextAfter.stdout).groups).toEqual([
      { change: 'leaf-ev', tasks: [{ task: 'down-1', title: 'Downstream Waiting On Parent' }] },
    ]);
  }, 25_000);
});

describe('org-task-evidence (workflow-v1 reopen)', () => {
  let cwd: string;
  let tasksFile: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-leaf-reopen-cmd-'));
    const changeDir = path.join(cwd, 'tspec', 'changes', 'leaf-reopen');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n');
    tasksFile = path.join(changeDir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('rejects parent/non-DONE/stale-preview reopen and re-evaluates ancestor delivery & downstream blocks via CLI', async () => {
    const content =
      '\uFEFF' +
      [
        '#+TITLE: Leaf Tasks',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
        '',
        '* DONE Parent Scope',
        ':PROPERTIES:',
        ':ID: parent-1',
        ':END:',
        '** DOING Work Leaf',
        ':PROPERTIES:',
        ':ID: leaf-1',
        ':DRIVER: driver-1',
        ':END:',
        '*** Criteria',
        '- Verify leaf-1',
        '* TODO Downstream Dependent',
        ':PROPERTIES:',
        ':ID: down-1',
        ':DEPENDS_ON: parent-1',
        ':END:',
        '',
      ].join('\r\n');
    await fs.writeFile(tasksFile, Buffer.from(content, 'utf-8'));

    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'leaf-reopen', '--json'], { cwd });

    // Deliver leaf-1 properly via evidence, submit, and independent acceptance first.
    expect((await run(['evidence', 'id:leaf-1', '--result', 'pass', '--body', 'Initial pass'])).exitCode).toBe(0);
    expect((await run(['submit', 'id:leaf-1'])).exitCode).toBe(0);
    expect((await run(['accept', 'id:leaf-1', '--recorder', 'tester-1'])).exitCode).toBe(0);

    const beforeReopenBytes = await fs.readFile(tasksFile);

    // Reject parent reopen, non-DONE reopen, and stale preview hash without modifying disk.
    const parentReopen = await run(['reopen', 'id:parent-1']);
    expect(parentReopen.exitCode).toBe(1);
    expect(JSON.parse(parentReopen.stdout).status[0].code).toBe('parent_task_not_reopenable');

    const todoReopen = await run(['reopen', 'id:down-1']);
    expect(todoReopen.exitCode).toBe(1);
    expect(JSON.parse(todoReopen.stdout).status[0].code).toBe('task_not_done');

    const staleReopen = await run(['reopen', '1.1', '--preview-hash', '0'.repeat(64)]);
    expect(staleReopen.exitCode).toBe(1);
    expect(JSON.parse(staleReopen.stdout).status[0].code).toBe('preview_hash_mismatch');
    expect(Buffer.compare(await fs.readFile(tasksFile), beforeReopenBytes)).toBe(0);

    // Real reopen via preview + commit resets leaf-1 -> TODO, appends reopened record, preserves BOM+CRLF & parent heading.
    const preview = await run(['reopen', '1.1', '--reason', 'Regression found', '--preview']);
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    const previewHash = JSON.parse(preview.stdout).previewHash as string;

    const reopened = await run(['reopen', '1.1', '--reason', 'Regression found', '--preview-hash', previewHash]);
    expect(reopened.exitCode, reopened.stderr + reopened.stdout).toBe(0);
    const reopenedJson = JSON.parse(reopened.stdout);
    expect(reopenedJson.details).toMatchObject({
      taskId: 'leaf-1',
      state: 'TODO',
      invalidatedAncestors: ['parent-1'],
      dependentTaskIds: ['down-1'],
    });

    const afterText = await fs.readFile(tasksFile, 'utf-8');
    expect(afterText.startsWith('\uFEFF')).toBe(true);
    expect(afterText).toContain('\r\n');
    expect(afterText).toContain('* TODO Parent Scope\r\n');
    expect(afterText).toContain('** TODO Work Leaf\r\n');
    expect(afterText).toContain('Initial pass');
    expect(afterText).toContain('Regression found');

    // Downstream down-1 is now blocked from starting, and leaf-1 requires fresh pass evidence before re-completing.
    const blockedDown = await run(['start', 'id:down-1']);
    expect(blockedDown.exitCode).toBe(1);
    expect(JSON.parse(blockedDown.stdout).status[0].code).toBe('unsatisfied_dependency');

    expect((await run(['start', 'id:leaf-1'])).exitCode).toBe(0);
    const acceptBlocked = await run(['accept', 'id:leaf-1', '--recorder', 'tester-1']);
    expect(acceptBlocked.exitCode).toBe(1);
    expect(JSON.parse(acceptBlocked.stdout).status[0].code).toBe('task_not_verify');

    expect((await run(['evidence', 'id:leaf-1', '--result', 'pass', '--body', 'Fixed regression'])).exitCode).toBe(0);
    expect((await run(['submit', 'id:leaf-1'])).exitCode).toBe(0);
    expect((await run(['accept', 'id:leaf-1', '--recorder', 'tester-1'])).exitCode).toBe(0);
  }, 30_000);

  it('atomically reopens and continues into DOING with start guidance when prerequisites hold, and rejects cleanly when blocked or stale', async () => {
    const content =
      '\uFEFF' +
      [
        '#+TITLE: Leaf Tasks',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
        '',
        '* DONE Upstream Prereq',
        ':PROPERTIES:',
        ':ID: up-1',
        ':END:',
        '** Criteria',
        '- Upstream check',
        '* DONE Parent Scope',
        ':PROPERTIES:',
        ':ID: parent-1',
        ':DEPENDS_ON: up-1',
        ':END:',
        '** DOING Work Leaf',
        ':PROPERTIES:',
        ':ID: leaf-1',
        ':DRIVER: driver-1',
        ':END:',
        '*** Criteria',
        '- Verify leaf-1',
        '* TODO Downstream Dependent',
        ':PROPERTIES:',
        ':ID: down-1',
        ':DEPENDS_ON: parent-1',
        ':END:',
        '',
      ].join('\r\n');
    await fs.writeFile(tasksFile, Buffer.from(content, 'utf-8'));

    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'leaf-reopen', '--json'], { cwd });

    // Deliver upstream and leaf-1 first.
    expect((await run(['evidence', 'id:up-1', '--result', 'pass', '--body', 'Upstream pass'])).exitCode).toBe(0);
    expect((await run(['evidence', 'id:leaf-1', '--result', 'pass', '--body', 'Leaf initial pass'])).exitCode).toBe(0);
    expect((await run(['submit', 'id:leaf-1'])).exitCode).toBe(0);
    expect((await run(['accept', 'id:leaf-1', '--recorder', 'tester-1'])).exitCode).toBe(0);

    // Position-based reopen --continue preview emits no guidance and leaves disk intact.
    const beforePreviewBytes = await fs.readFile(tasksFile);
    const preview = await run(['reopen', '2.1', '--continue', '--reason', 'Atomic rework', '--preview']);
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    const previewJson = JSON.parse(preview.stdout);
    expect(previewJson.details.state).toBe('DOING');
    expect(previewJson.details.guidance).toBeUndefined();
    expect(Buffer.compare(await fs.readFile(tasksFile), beforePreviewBytes)).toBe(0);

    // Cross-mode or stale preview hash rejects without downgrading to TODO or writing a record.
    const stale = await run([
      'reopen',
      '2.1',
      '--continue',
      '--reason',
      'Atomic rework',
      '--preview-hash',
      '0'.repeat(64),
    ]);
    expect(stale.exitCode).toBe(1);
    expect(JSON.parse(stale.stdout).status[0].code).toBe('preview_hash_mismatch');
    expect(Buffer.compare(await fs.readFile(tasksFile), beforePreviewBytes)).toBe(0);

    // Valid commit via --preview-hash atomically sets DOING + reopened record and emits start guidance.
    const continued = await run([
      'reopen',
      '2.1',
      '--continue',
      '--reason',
      'Atomic rework',
      '--preview-hash',
      previewJson.previewHash,
    ]);
    expect(continued.exitCode, continued.stderr + continued.stdout).toBe(0);
    const continuedJson = JSON.parse(continued.stdout);
    expect(continuedJson.details).toMatchObject({
      taskId: 'leaf-1',
      state: 'DOING',
      continue: true,
      guidance: { code: 'review_task_granularity' },
      invalidatedAncestors: ['parent-1'],
      dependentTaskIds: ['down-1'],
    });

    const afterContinueText = await fs.readFile(tasksFile, 'utf-8');
    expect(afterContinueText.startsWith('\uFEFF')).toBe(true);
    expect(afterContinueText).toContain('\r\n');
    expect(afterContinueText).toContain('** DOING Work Leaf\r\n');
    expect(afterContinueText).toContain('Atomic rework');

    // A reopened DOING leaf cannot be accepted until it is submitted to VERIFY again.
    const blockedAccept = await run(['accept', 'id:leaf-1', '--recorder', 'tester-1']);
    expect(blockedAccept.exitCode).toBe(1);
    expect(JSON.parse(blockedAccept.stdout).status[0].code).toBe('task_not_verify');

    // Re-deliver leaf-1, then reopen upstream so ancestor prerequisite fails; reopen --continue must reject whole op.
    expect((await run(['evidence', 'id:leaf-1', '--result', 'pass', '--body', 'Fresh pass'])).exitCode).toBe(0);
    expect((await run(['submit', 'id:leaf-1'])).exitCode).toBe(0);
    expect((await run(['accept', 'id:leaf-1', '--recorder', 'tester-1'])).exitCode).toBe(0);
    expect((await run(['reopen', 'id:up-1', '--reason', 'Break upstream'])).exitCode).toBe(0);

    const beforeBlockedBytes = await fs.readFile(tasksFile);
    const rejected = await run(['reopen', 'id:leaf-1', '--continue', '--reason', 'Should fail atomically']);
    expect(rejected.exitCode).toBe(1);
    expect(JSON.parse(rejected.stdout).status[0].code).toBe('unsatisfied_dependency');
    expect(Buffer.compare(await fs.readFile(tasksFile), beforeBlockedBytes)).toBe(0);
  }, 35_000);

  it('reopens and cancels ABORTED leaves, emits start guidance once, and re-evaluates downstream gates', async () => {
    const content = [
      '#+TITLE: Leaf Tasks',
      '#+STARTUP: num',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
      '',
      '* TODO Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-1',
      ':END:',
      '** TODO Retry Leaf',
      ':PROPERTIES:',
      ':ID: retry-1',
      ':END:',
      '** TODO Give Up Leaf',
      ':PROPERTIES:',
      ':ID: giveup-1',
      ':END:',
      '* TODO Downstream Retry',
      ':PROPERTIES:',
      ':ID: down-retry',
      ':DEPENDS_ON: retry-1',
      ':END:',
      '* TODO Downstream Give Up',
      ':PROPERTIES:',
      ':ID: down-giveup',
      ':DEPENDS_ON: giveup-1',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(tasksFile, content, 'utf-8');

    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'leaf-reopen', '--json'], { cwd });
    const guidanceMessage = 'Confirm leaf scope and criteria; split/insert tasks if needed';

    expect((await run(['abort', 'id:retry-1', '--reason', 'Upstream API removed'])).exitCode).toBe(0);
    expect((await run(['abort', 'id:giveup-1', '--reason', 'Upstream API removed'])).exitCode).toBe(0);
    expect(await fs.readFile(tasksFile, 'utf-8')).toContain('* WAITING Parent Scope\n');

    for (const downstream of ['down-retry', 'down-giveup']) {
      const blocked = await run(['start', `id:${downstream}`]);
      expect(blocked.exitCode).toBe(1);
      expect(JSON.parse(blocked.stdout).status[0].code).toBe('unsatisfied_dependency');
    }

    const reopened = await run(['reopen', 'id:retry-1', '--reason', 'Retry after fix']);
    expect(reopened.exitCode, reopened.stderr + reopened.stdout).toBe(0);
    const reopenedJson = JSON.parse(reopened.stdout);
    expect(reopenedJson.details).toMatchObject({
      taskId: 'retry-1',
      state: 'DOING',
      guidance: { code: 'review_task_granularity' },
    });
    expect(reopenedJson.details.continue).toBeUndefined();
    expect(reopened.stdout.match(new RegExp(guidanceMessage, 'g'))).toHaveLength(1);
    expect(await fs.readFile(tasksFile, 'utf-8')).toContain('* WAITING Parent Scope\n');

    const stillBlocked = await run(['start', 'id:down-retry']);
    expect(stillBlocked.exitCode).toBe(1);
    expect(JSON.parse(stillBlocked.stdout).status[0].code).toBe('unsatisfied_dependency');

    const cancelled = await run(['cancel', 'id:giveup-1', '--reason', 'Feature dropped']);
    expect(cancelled.exitCode, cancelled.stderr + cancelled.stdout).toBe(0);
    expect(JSON.parse(cancelled.stdout).details).toMatchObject({
      taskId: 'giveup-1',
      state: 'CANCELLED',
    });
    const afterCancelText = await fs.readFile(tasksFile, 'utf-8');
    expect(afterCancelText).toContain('** CANCELLED Give Up Leaf\n');
    expect(afterCancelText).toContain('Upstream API removed');
    expect(afterCancelText).toContain('Cancelled at: ');
    expect(afterCancelText).toContain('Feature dropped');
    expect(afterCancelText.match(/\*\*\* Cancellation/g)).toHaveLength(2);
    expect(afterCancelText).toContain('* DOING Parent Scope\n');

    const released = await run(['start', 'id:down-giveup']);
    expect(released.exitCode, released.stderr + released.stdout).toBe(0);

    expect((await run(['abort', 'id:retry-1', '--reason', 'Retry also failed'])).exitCode).toBe(0);
    expect(await fs.readFile(tasksFile, 'utf-8')).toContain('* WAITING Parent Scope\n');
    expect((await run(['start', 'id:down-retry'])).exitCode).toBe(1);

    const continued = await run(['reopen', 'id:retry-1', '--continue', '--reason', 'Second retry']);
    expect(continued.exitCode, continued.stderr + continued.stdout).toBe(0);
    const continuedJson = JSON.parse(continued.stdout);
    expect(continuedJson.details).toMatchObject({
      taskId: 'retry-1',
      state: 'DOING',
      continue: true,
      guidance: { code: 'review_task_granularity' },
    });
    expect(continued.stdout.match(new RegExp(guidanceMessage, 'g'))).toHaveLength(1);
    const afterContinueText = await fs.readFile(tasksFile, 'utf-8');
    expect(afterContinueText).toContain('** DOING Retry Leaf\n');
    expect(afterContinueText).toContain('Aborted at: ');
    expect(afterContinueText.match(/\*\*\* Cancellation/g)).toHaveLength(2);
    expect((await run(['start', 'id:down-retry'])).exitCode).toBe(1);

    // A reopened leaf still carries its historical Cancellation section; cancelling it
    // again must append to that section instead of failing as already cancelled.
    const cancelledAfterReopen = await run(['cancel', 'id:retry-1', '--reason', 'Abandon after retry']);
    expect(cancelledAfterReopen.exitCode, cancelledAfterReopen.stderr + cancelledAfterReopen.stdout).toBe(0);
    expect(JSON.parse(cancelledAfterReopen.stdout).details).toMatchObject({
      taskId: 'retry-1',
      state: 'CANCELLED',
    });
    const afterReopenCancelText = await fs.readFile(tasksFile, 'utf-8');
    expect(afterReopenCancelText).toContain('** CANCELLED Retry Leaf\n');
    expect(afterReopenCancelText).toContain('* DONE Parent Scope\n');
    expect(afterReopenCancelText.match(/\*\*\* Cancellation/g)).toHaveLength(2);
    expect(afterReopenCancelText).toContain('Retry also failed');
    expect(afterReopenCancelText).toContain('Abandon after retry');
    expect((await run(['start', 'id:down-retry'])).exitCode).toBe(0);
  }, 35_000);
});

describe('CLI status and evidence mutations refresh persisted task-graph.json', () => {
  let cwd: string;
  let changeDir: string;
  let tasksFile: string;
  let graphFile: string;

  beforeEach(async () => {
    cwd = realpathSync.native(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-status-graph-cli-')));
    changeDir = path.join(cwd, 'tspec', 'changes', 'status-graph');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000004',
        'slug: status-graph',
        'state: active',
        'created: 2026-01-01',
        '',
      ].join('\n')
    );
    tasksFile = path.join(changeDir, 'tasks.org');
    graphFile = path.join(changeDir, ORG_TASK_GRAPH_FILENAME);

    await fs.writeFile(
      tasksFile,
      [
        '#+TITLE: Status Graph CLI Tasks',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
        '',
        '* TODO Parent Scope',
        ':PROPERTIES:',
        ':ID: p1',
        ':HANDLE: p1',
        ':END:',
        '** TODO First Leaf',
        ':PROPERTIES:',
        ':ID: a1',
        ':HANDLE: a1',
        ':DRIVER: driver-1',
        ':END:',
        '*** Criteria',
        '- Pass a1 checks',
        '* TODO Downstream Leaf',
        ':PROPERTIES:',
        ':ID: b1',
        ':HANDLE: b1',
        ':DEPENDS_ON: p1',
        ':END:',
        '*** Criteria',
        '- Runs after p1 delivery',
        '* TODO Optional Branch',
        ':PROPERTIES:',
        ':ID: p2',
        ':HANDLE: p2',
        ':END:',
        '** TODO Cancellable Leaf',
        ':PROPERTIES:',
        ':ID: c1',
        ':HANDLE: c1',
        ':END:',
        '*** Criteria',
        '- May be cancelled',
        '* TODO Waiting On Optional',
        ':PROPERTIES:',
        ':ID: d1',
        ':HANDLE: d1',
        ':DEPENDS_ON: p2',
        ':END:',
        '*** Criteria',
        '- Needs p2 delivery',
        '',
      ].join('\n'),
      'utf-8'
    );
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  const assertDiskGraphMatches = async () => {
    const rawSource = await fs.readFile(tasksFile);
    const sourceSha = computeOrgTaskSourceSha256(rawSource);
    const cachedGraphFile = resolveOrgTaskGraphPaths(changeDir, 'tasks.org', {
      sourceSha256: sourceSha,
    }).graphPath;
    const rawGraph = await fs.readFile(cachedGraphFile, 'utf-8');
    const validated = validatePersistedOrgTaskGraph(rawGraph, {
      sourcePath: 'tasks.org',
      sourceSha256: sourceSha,
    });
    expect(validated.valid).toBe(true);
    if (!validated.valid) throw new Error(validated.message);
    expect((await fs.readdir(changeDir)).sort()).toEqual([
      '.tspec.yaml',
      'tasks.org',
    ]);
    return { sourceSha, rawGraph, graph: validated.graph, cachedGraphFile };
  };

  it('refreshes task-graph.json across next --start, start, evidence, submit, accept, reopen, reopen --continue, and cancel while leaving preview non-writing', async () => {
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'status-graph', '--json'], { cwd });

    // Preview on start does not create task-graph.json.
    const startPreview = await run(['start', 'id:a1', '--preview']);
    expect(startPreview.exitCode).toBe(0);
    await expect(fs.stat(graphFile)).rejects.toMatchObject({ code: 'ENOENT' });

    // 1. next --start -> starts a1 and creates matching task-graph.json.
    const nextStart = await run(['next', '--start']);
    expect(nextStart.exitCode, nextStart.stderr + nextStart.stdout).toBe(0);
    const nextStartJson = JSON.parse(nextStart.stdout);
    expect(nextStartJson.applied).toBe(true);
    const afterNextStart = await assertDiskGraphMatches();
    expect(nextStartJson.graph).toMatchObject({
      sourcePath: 'tasks.org',
      sourceSha256: afterNextStart.sourceSha,
      status: 'refreshed',
      persisted: true,
    });
    expect(afterNextStart.graph.nodes.find((n) => n.taskId === 'a1')?.state).toBe('DOING');

    // 2. evidence (fail) keeps heading DOING and updates graph hash & evidence summary without body prose leakage.
    const evFailPreview = await run([
      'evidence',
      'id:a1',
      '--result',
      'fail',
      '--body',
      'CLI_PROSE_SECRET_FAIL',
      '--preview',
    ]);
    expect(evFailPreview.exitCode).toBe(0);
    expect((await fs.readFile(tasksFile)).equals(Buffer.from(await fs.readFile(tasksFile)))).toBe(true);
    expect(computeOrgTaskSourceSha256(await fs.readFile(tasksFile))).toBe(afterNextStart.sourceSha);

    const evFail = await run(['evidence', 'id:a1', '--result', 'fail', '--body', 'CLI_PROSE_SECRET_FAIL']);
    expect(evFail.exitCode, evFail.stderr + evFail.stdout).toBe(0);
    const evFailJson = JSON.parse(evFail.stdout);
    const afterEvFail = await assertDiskGraphMatches();
    expect(afterEvFail.sourceSha).not.toBe(afterNextStart.sourceSha);
    expect(evFailJson.graph).toMatchObject({
      status: 'refreshed',
      persisted: true,
      sourceSha256: afterEvFail.sourceSha,
    });
    expect(afterEvFail.graph.nodes.find((n) => n.taskId === 'a1')).toMatchObject({
      state: 'DOING',
      delivery: {
        evidence: {
          status: 'latest_not_pass',
          validPass: false,
          recordCount: 1,
          latestResult: 'fail',
        },
      },
    });
    expect(afterEvFail.rawGraph).not.toContain('CLI_PROSE_SECRET_FAIL');

    // 3. evidence (pass) refreshes hash & verified_pass.
    const evPass = await run(['evidence', 'id:a1', '--result', 'pass', '--body', 'CLI_PROSE_SECRET_PASS']);
    expect(evPass.exitCode).toBe(0);
    const afterEvPass = await assertDiskGraphMatches();
    expect(afterEvPass.sourceSha).not.toBe(afterEvFail.sourceSha);
    expect(afterEvPass.graph.nodes.find((n) => n.taskId === 'a1')).toMatchObject({
      state: 'DOING',
      delivery: {
        evidence: {
          status: 'verified_pass',
          validPass: true,
          recordCount: 2,
          latestResult: 'pass',
        },
      },
    });
    expect(afterEvPass.rawGraph).not.toContain('CLI_PROSE_SECRET_PASS');

    // 4. submit moves to VERIFY and accept refreshes delivery & unblocks downstream b1.
    expect((await run(['submit', 'id:a1'])).exitCode).toBe(0);
    const afterSubmit = await assertDiskGraphMatches();
    expect(afterSubmit.graph.nodes.find((n) => n.taskId === 'a1')?.state).toBe('VERIFY');
    const acceptPreview = await run(['accept', 'id:a1', '--recorder', 'tester-1', '--preview']);
    expect(acceptPreview.exitCode).toBe(0);
    expect(computeOrgTaskSourceSha256(await fs.readFile(tasksFile))).toBe(afterSubmit.sourceSha);

    const doneRes = await run(['accept', 'id:a1', '--recorder', 'tester-1']);
    expect(doneRes.exitCode).toBe(0);
    const doneJson = JSON.parse(doneRes.stdout);
    const afterDone = await assertDiskGraphMatches();
    expect(doneJson.graph.sourceSha256).toBe(afterDone.sourceSha);
    expect(afterDone.graph.nodes.find((n) => n.taskId === 'p1')?.delivery.delivered).toBe(true);
    expect(afterDone.graph.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(true);

    const nextReadyB1 = JSON.parse((await run(['next'])).stdout);
    expect(nextReadyB1.groups).toEqual([
      {
        change: 'status-graph',
        tasks: [
          { task: 'b1', title: 'Downstream Leaf' },
          { task: 'c1', title: 'Cancellable Leaf' },
        ],
      },
    ]);

    // 5. reopen resets a1 -> TODO, revokes p1 delivery, blocks b1, and updates task-graph.json.
    const reopenPreview = await run(['reopen', 'id:a1', '--reason', 'Regression', '--preview']);
    expect(reopenPreview.exitCode).toBe(0);
    expect(computeOrgTaskSourceSha256(await fs.readFile(tasksFile))).toBe(afterDone.sourceSha);

    const reopenRes = await run(['reopen', 'id:a1', '--reason', 'Regression']);
    expect(reopenRes.exitCode).toBe(0);
    const reopenJson = JSON.parse(reopenRes.stdout);
    const afterReopen = await assertDiskGraphMatches();
    expect(reopenJson.graph.sourceSha256).toBe(afterReopen.sourceSha);
    expect(afterReopen.graph.nodes.find((n) => n.taskId === 'a1')?.state).toBe('TODO');
    expect(afterReopen.graph.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(false);

    // b1 is no longer ready while a1 is reopened.
    const readyAfterReopen = JSON.parse((await run(['ready'])).stdout);
    expect(readyAfterReopen.ready).toBe(false);

    // 6. start + fresh pass + submit + accept restores downstream readiness cleanly.
    const restart = await run(['start', 'id:a1']);
    expect(restart.exitCode).toBe(0);
    const afterRestart = await assertDiskGraphMatches();
    expect(afterRestart.graph.nodes.find((n) => n.taskId === 'a1')?.state).toBe('DOING');

    expect((await run(['evidence', 'id:a1', '--result', 'pass', '--body', 'Fixed'])).exitCode).toBe(0);
    expect((await run(['submit', 'id:a1'])).exitCode).toBe(0);
    expect((await run(['accept', 'id:a1', '--recorder', 'tester-1'])).exitCode).toBe(0);
    const afterRecover = await assertDiskGraphMatches();
    expect(afterRecover.graph.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(true);

    // 7. reopen --continue atomically sets DOING + reopened record and updates one matching graph snapshot.
    const contPreview = await run(['reopen', 'id:a1', '--continue', '--reason', 'Atomic pass two', '--preview']);
    expect(contPreview.exitCode).toBe(0);
    expect(computeOrgTaskSourceSha256(await fs.readFile(tasksFile))).toBe(afterRecover.sourceSha);

    const contRes = await run(['reopen', 'id:a1', '--continue', '--reason', 'Atomic pass two']);
    expect(contRes.exitCode).toBe(0);
    const contJson = JSON.parse(contRes.stdout);
    const afterCont = await assertDiskGraphMatches();
    expect(contJson.graph).toMatchObject({
      sourcePath: 'tasks.org',
      sourceSha256: afterCont.sourceSha,
      status: 'refreshed',
      persisted: true,
    });
    expect(await fs.realpath(contJson.graph.path)).toBe(await fs.realpath(afterCont.cachedGraphFile));
    expect(afterCont.graph.nodes.find((n) => n.taskId === 'a1')).toMatchObject({
      state: 'DOING',
      delivery: {
        evidence: { latestResult: 'reopened', validPass: false },
      },
    });
    expect(afterCont.graph.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(false);

    // 8. cancel marks leaf closed-not-delivered and blocks downstream d1 cleanly.
    const cancelPreview = await run(['cancel', 'id:c1', '--reason', 'Dropped scope', '--preview']);
    expect(cancelPreview.exitCode).toBe(0);
    expect(computeOrgTaskSourceSha256(await fs.readFile(tasksFile))).toBe(afterCont.sourceSha);

    const cancelRes = await run(['cancel', 'id:c1', '--reason', 'Dropped scope']);
    expect(cancelRes.exitCode).toBe(0);
    const cancelJson = JSON.parse(cancelRes.stdout);
    const afterCancel = await assertDiskGraphMatches();
    expect(cancelJson.graph.sourceSha256).toBe(afterCancel.sourceSha);
    expect(afterCancel.graph.nodes.find((n) => n.taskId === 'c1')?.delivery).toMatchObject({
      closed: true,
      delivered: false,
      cancelled: true,
    });
    expect(afterCancel.graph.nodes.find((n) => n.taskId === 'p2')?.delivery).toMatchObject({
      closed: true,
      delivered: false,
    });
    expect(afterCancel.graph.nodes.find((n) => n.taskId === 'd1')?.entry.ready).toBe(true);
  }, 40_000);
});
