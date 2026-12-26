import { expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildChangeSnapshot, readChangeLifecycleMetadata } from '../../src/core/change-metadata/lifecycle.js';
import { OrgTaskPriorityError } from '../../src/core/parsers/org-task-priority.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { selectTaskNextGroups, type VisibleTaskNextChange } from '../../src/commands/task-next-groups.js';

it('groups authorized, lifecycle-eligible candidates without writing files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-next-groups-'));
  try {
    const states = [
      ['alpha', 'active', 1], ['beta', 'active', 2], ['empty', 'active', 3],
      ['hidden', 'active', 4], ['finished', 'completed', 5], ['planning', 'planning', 6],
      ['aborted', 'aborted', 7], ['cancelled', 'cancelled', 8],
      ['waiting', 'active', 9], ['done-dep', 'active', 10],
      ['planning-dep', 'active', 11], ['aborted-dep', 'active', 12], ['cancelled-dep', 'active', 13],
      ['missing-dep', 'active', 14],
    ] as const;
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const depends = new Map([[9, 2], [10, 5], [11, 6], [12, 7], [13, 8], [14, 99]]);
    const inputs = [];
    const visible = new Map<string, VisibleTaskNextChange>();
    const contents = new Map<string, string>();
    for (const [slug, state, number] of states) {
      const dir = path.join(root, slug);
      await fs.mkdir(dir);
      const meta = ['schema: spec-driven-org', `id: ${uuid(number)}`, `slug: ${slug}`, `state: ${state}`, 'created: 2026-01-01', ...(depends.has(number) ? [`depends_on: [${uuid(depends.get(number)!)}]`] : []), ''].join('\n');
      const source = ['#+TSPEC_TASK_MODEL: workflow-v1', `* TODO ${slug} ready`, ':PROPERTIES:', `:ID: ${slug}-ready`, ':HANDLE: shared', ':END:', `* TODO ${slug} hidden`, ':PROPERTIES:', `:ID: ${slug}-hidden`, ':END:', ''].join('\n');
      const metaPath = path.join(dir, '.tspec.yaml');
      const taskPath = path.join(dir, 'tasks.org');
      await fs.writeFile(metaPath, meta);
      await fs.writeFile(taskPath, source);
      contents.set(metaPath, meta);
      contents.set(taskPath, source);
      inputs.push({ changeDir: dir, status: readChangeLifecycleMetadata(dir) });
      if (slug !== 'hidden') visible.set(slug, { doc: parseOrgTasksDocument(source, taskPath), visibleTaskIds: new Set(slug === 'empty' ? [] : [`${slug}-ready`]) });
    }
    const entriesBefore = await Promise.all(states.map(async ([slug]) => [slug, await fs.readdir(path.join(root, slug))] as const));
    const snapshot = buildChangeSnapshot(inputs);
    expect(snapshot.conflicts).toEqual([]);
    const group = (slug: string) => ({ change: slug, tasks: [{ task: 'shared', title: `${slug} ready` }] });
    const expected = [group('alpha'), group('beta'), group('done-dep')];
    const visibleSlugs = new Set(visible.keys());
    const load = async ({ slug }: { slug: string }) => visible.get(slug)!;
    expect(await selectTaskNextGroups(snapshot, visibleSlugs, load)).toEqual(expected);
    expect(await selectTaskNextGroups(snapshot, visibleSlugs, load)).toEqual(expected);
    expect(await selectTaskNextGroups(snapshot, visibleSlugs, load, ['beta', 'empty', 'alpha', 'beta', 'waiting', 'hidden', 'planning'])).toEqual([
      group('beta'), { change: 'empty', tasks: [] }, group('alpha'), group('beta'), { change: 'waiting', tasks: [] },
    ]);
    for (const [file, content] of contents) expect(await fs.readFile(file, 'utf8')).toBe(content);
    for (const [slug, entries] of entriesBefore) expect(await fs.readdir(path.join(root, slug))).toEqual(entries);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('ranks leaf candidates by priority inside each group while preserving group order', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-next-groups-priority-'));
  try {
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const changes = [
      {
        slug: 'alpha',
        number: 1,
        tasks: [
          ['a-low', 'low', 'Alpha low', 'low'],
          ['a-plain', 'plain', 'Alpha plain', undefined],
          ['a-high', 'high', 'Alpha high', 'high'],
        ] as const,
      },
      {
        slug: 'beta',
        number: 2,
        tasks: [
          ['b-plain', 'plain', 'Beta plain', undefined],
          ['b-high', 'high', 'Beta high', 'high'],
        ] as const,
      },
    ];
    const inputs = [];
    const loaded = new Map<string, VisibleTaskNextChange>();
    for (const change of changes) {
      const dir = path.join(root, change.slug);
      await fs.mkdir(dir);
      await fs.writeFile(
        path.join(dir, '.tspec.yaml'),
        ['schema: spec-driven-org', `id: ${uuid(change.number)}`, `slug: ${change.slug}`, 'state: active', 'created: 2026-01-01', ''].join('\n')
      );
      const source = [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        ...change.tasks.flatMap(([id, handle, title, priority]) => [
          `* TODO ${title}`,
          ':PROPERTIES:',
          `:ID: ${id}`,
          `:HANDLE: ${handle}`,
          ...(priority ? [`:PRIORITY: ${priority}`] : []),
          ':END:',
        ]),
        '',
      ].join('\n');
      const taskPath = path.join(dir, 'tasks.org');
      await fs.writeFile(taskPath, source);
      inputs.push({ changeDir: dir, status: readChangeLifecycleMetadata(dir) });
      loaded.set(change.slug, {
        doc: parseOrgTasksDocument(source, taskPath),
        visibleTaskIds: new Set(change.tasks.map(([id]) => id)),
      });
    }
    const snapshot = buildChangeSnapshot(inputs);
    const groups = await selectTaskNextGroups(
      snapshot,
      new Set(['alpha', 'beta']),
      async ({ slug }) => loaded.get(slug)!
    );
    expect(groups).toEqual([
      {
        change: 'alpha',
        tasks: [
          { task: 'high', title: 'Alpha high', priority: 'high' },
          { task: 'plain', title: 'Alpha plain' },
          { task: 'low', title: 'Alpha low', priority: 'low' },
        ],
      },
      {
        change: 'beta',
        tasks: [
          { task: 'high', title: 'Beta high', priority: 'high' },
          { task: 'plain', title: 'Beta plain' },
        ],
      },
    ]);

    const invalidSource = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '* TODO Bad priority',
      ':PROPERTIES:',
      ':ID: bad-priority',
      ':HANDLE: bad-priority',
      ':PRIORITY: urgent',
      ':END:',
      '',
    ].join('\n');
    loaded.set('beta', {
      doc: parseOrgTasksDocument(invalidSource, path.join(root, 'beta', 'tasks.org')),
      visibleTaskIds: new Set(['bad-priority']),
    });
    await expect(
      selectTaskNextGroups(snapshot, new Set(['alpha', 'beta']), async ({ slug }) => loaded.get(slug)!)
    ).rejects.toThrow(OrgTaskPriorityError);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
