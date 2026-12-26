import { expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { runCLI } from '../helpers/run-cli.js';

it('reads Org tasks from a nested working directory without changing the Markdown workflow', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-journey-'));
  const nested = path.join(root, 'src', 'feature');
  const run = async (args: string[], cwd = nested) => {
    const result = await runCLI([...args, '--json'], { cwd });
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  };
  try {
    const init = await runCLI(['init', '--tools', 'none'], { cwd: root });
    expect(init.exitCode, init.stdout + init.stderr).toBe(0);
    await fs.mkdir(nested, { recursive: true });
    const markdown = (await run(['change', 'new', 'markdown-change', '--clarified', '--schema', 'spec-driven'], root)).change;
    const org = (await run(['change', 'new', 'org-change', '--clarified', '--schema', 'spec-driven-org'], root)).change;
    await fs.writeFile(
      org.metadataPath,
      [
        'schema: spec-driven-org',
        'id: 11111111-1111-4111-8111-111111111111',
        'slug: org-change',
        'state: active',
        'created: 2026-12-03',
        '',
      ].join('\n')
    );
    const markdownTasks = path.join(markdown.path, 'tasks.md');
    await fs.writeFile(markdownTasks, '- [ ] Markdown task\n');
    const orgTasks = path.join(org.path, 'tasks.org');
    const content = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '#+STARTUP: num',
      '* TODO Deployment',
      ':PROPERTIES:',
      ':ID: deploy',
      ':HANDLE: deploy',
      ':END:',
      '** DONE Setup',
      ':PROPERTIES:',
      ':ID: setup',
      ':HANDLE: setup',
      ':END:',
      '*** Criteria',
      'Done.',
      '*** Evidences',
      '**** [PASS] 2026-12-03T00:00:00.000Z Verified',
      ':PROPERTIES:',
      ':ID: 8a125fae-2a01-599e-8082-5dba845a0b04',
      ':SLUG: rec-01',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${computeCriteriaSha256('Done.')}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      'Setup verified.',
      '** TODO Validate',
      ':PROPERTIES:',
      ':ID: validate',
      ':HANDLE: validate',
      ':DEPENDS_ON: setup',
      ':END:',
      'Check ~state~.',
      '*** Criteria',
      'The state is retained.',
      '',
    ].join('\r\n');
    await fs.writeFile(orgTasks, content);

    const target = ['--change', 'org-change'];
    const summary = await run(['task', 'tree', '--depth', '99', ...target]);
    const flattenTree = (nodes: Array<Record<string, unknown>>): Array<Record<string, unknown>> =>
      nodes.flatMap((node) => [
        node,
        ...flattenTree((node.children as Array<Record<string, unknown>> | undefined) ?? []),
      ]);
    expect(
      flattenTree(summary.nodes).map(({ handle, shortId, state }) => [handle, shortId, state])
    ).toEqual([
      ['deploy', 'deploy', 'TODO'],
      ['setup', 'setup', 'DONE'],
      ['validate', 'validate', 'TODO'],
    ]);
    const sourcePath = await fs.realpath(orgTasks);
    expect((await run(['task', 'show', 'id:validate', ...target])).task).toMatchObject({
      id: 'validate',
      sourcePath,
      line: 26,
      description: 'Check ~state~.',
      criteria: 'The state is retained.',
    });
    const groups = (await run(['task', 'next', ...target])).groups;
    expect(groups).toEqual([
      { change: 'org-change', tasks: [{ task: 'validate', title: 'Validate' }] },
    ]);
    expect((await run(['instructions', 'apply', ...target, '--detail', 'state'])).detail.value).toBe('ready');
    expect((await run(['instructions', 'apply', ...target, '--detail', 'next'])).detail.value).toMatchObject({
      state: 'ready',
      id: 'validate',
      taskState: 'TODO',
    });
    expect((await run(['instructions', 'apply', ...target, '--detail', 'progress'])).detail.value).toEqual({
      total: 2,
      complete: 1,
      remaining: 1,
    });

    const changes = (await run(['change', 'list', '--sort', 'name'])).changes;
    expect(changes).toMatchObject([
      { name: 'markdown-change', completedTasks: 0, totalTasks: 1 },
      { name: 'org-change', completedTasks: 1, totalTasks: 2 },
    ]);
    const apply = await run([
      'instructions',
      'apply',
      '--change',
      'markdown-change',
      '--detail',
      'tasks',
    ]);
    expect(apply.detail.value).toEqual([
      expect.objectContaining({ description: 'Markdown task', done: false }),
    ]);
    expect(apply).not.toHaveProperty('next');
    expect(await fs.readFile(markdownTasks, 'utf8')).toBe('- [ ] Markdown task\n');
    expect(await fs.readFile(orgTasks, 'utf8')).toBe(content);
    await expect(fs.stat(path.join(org.path, 'tasks.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}, 60_000);
