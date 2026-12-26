import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { runCLI } from '../helpers/run-cli.js';

describe('dynamic Org task dependencies through the CLI', () => {
  let cwd: string;
  let sourcePath: string;
  const changeFlags = ['--change', 'dynamic-deps'];

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-dynamic-deps-cli-')));
    const changeDir = path.join(cwd, 'tspec', 'changes', 'dynamic-deps');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(cwd, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf8');
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    sourcePath = path.join(changeDir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('reevaluates direct and tag dependencies across membership states and deduplicates one parent UUID', async () => {
    const content = (
      memberState: string,
      childState: string,
      memberTag: string,
      parentTag: string
    ) => {
      const doneEvidence = (stars: string, criteria: string) => {
        const sha = computeCriteriaSha256(criteria);
        return [
          `${stars} Criteria`,
          criteria,
          `${stars} Evidences`,
          `${stars}* [PASS] 2026-12-03T00:00:00.000Z Verified ${criteria}`,
          ':PROPERTIES:',
          `:ID: 16161616-1616-4616-8616-${sha.slice(0, 12)}`,
          `:SLUG: record-${stars.length}`,
          ':RESULT: pass',
          `:CRITERIA_SHA256: ${sha}`,
          ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
          ':END:',
          'Checks passed',
        ];
      };
      return [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        `* TODO GPU Parent${parentTag ? ` :${parentTag}:` : ''}`,
        ':PROPERTIES:',
        ':ID: gpu-parent',
        ':END:',
        `** ${memberState} GPU Member${memberTag ? ` :${memberTag}:` : ''}`,
        ':PROPERTIES:',
        ':ID: gpu-member',
        ':END:',
        ...(memberState === 'DONE' ? doneEvidence('***', '- GPU member passed') : []),
        `** ${childState} GPU Child`,
        ':PROPERTIES:',
        ':ID: gpu-child',
        ':END:',
        ...(childState === 'DONE' ? doneEvidence('***', '- GPU child passed') : []),
        '* TODO Consumer',
        ':PROPERTIES:',
        ':ID: consumer',
        ':DEPENDS_ON: id:gpu-parent, tag:gpu',
        ':END:',
        '',
      ].join('\n');
    };
    const readRunnable = async () => {
      const result = await runCLI(['task', 'next', '--runnable', ...changeFlags, '--json'], { cwd });
      expect(result.exitCode, result.stderr + result.stdout).toBe(0);
      return JSON.parse(result.stdout).runnable;
    };
    const startableIds = (runnable: { startable: Array<{ id: string }> }) =>
      runnable.startable.map((item) => item.id);

    await fs.writeFile(sourcePath, content('DOING', 'TODO', 'gpu', 'gpu'), 'utf8');
    const executing = await readRunnable();
    expect(startableIds(executing)).toEqual(['gpu-chil']);
    expect(executing.resumable.map((item: { id: string }) => item.id)).toEqual(['gpu-memb']);
    const executingConsumer = executing.blocked.find((item: { id: string }) => item.id === 'consumer');
    expect(executingConsumer?.incomplete).toEqual(['1 (id:gpu-pare)', '1.1 (id:gpu-memb)']);

    await fs.writeFile(sourcePath, content('TODO', 'TODO', 'gpu', 'gpu'), 'utf8');
    const before = await readRunnable();
    expect(before.startable.map((item: { id: string }) => item.id)).toEqual([
      'gpu-memb',
      'gpu-chil',
    ]);
    const beforeConsumer = before.blocked.find((item: { id: string }) => item.id === 'consumer');
    expect(beforeConsumer?.incomplete).toEqual(['1 (id:gpu-pare)', '1.1 (id:gpu-memb)']);
    expect(beforeConsumer?.blockedBy.map((item: { dependencyId: string }) => item.dependencyId))
      .toEqual(['gpu-pare', 'gpu-memb']);

    await fs.writeFile(sourcePath, content('DONE', 'TODO', 'gpu', 'gpu'), 'utf8');
    const memberDone = await readRunnable();
    expect(memberDone.startable.map((item: { id: string }) => item.id)).toEqual(['gpu-chil']);
    expect(memberDone.blocked.map((item: { id: string }) => item.id)).toEqual(['consumer']);
    expect(memberDone.blocked.find((item: { id: string }) => item.id === 'consumer')?.incomplete).toEqual([
      '1 (id:gpu-pare)',
    ]);

    await fs.writeFile(sourcePath, content('DONE', 'DONE', 'gpu', 'gpu'), 'utf8');
    const subtreeDone = await readRunnable();
    expect(startableIds(subtreeDone)).toEqual(['consumer']);

    await fs.writeFile(sourcePath, content('DONE', 'DONE', '', 'gpu'), 'utf8');
    expect(startableIds(await readRunnable())).toEqual(['consumer']);

    await fs.writeFile(sourcePath, content('DONE', 'DONE', '', ''), 'utf8');
    const emptyTag = await readRunnable();
    const consumer = emptyTag.blocked.find((item: { id: string }) => item.id === 'consumer');
    expect(consumer?.blockedBy).toEqual(expect.arrayContaining([
      expect.objectContaining({ dependencyId: 'tag:gpu', reason: 'empty_tag' }),
    ]));
    expect(consumer?.unknown).toEqual([]);
    expect(await fs.readFile(sourcePath, 'utf8')).toContain(':DEPENDS_ON: id:gpu-parent, tag:gpu');
  });
});
