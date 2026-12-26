import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  getOrgTaskGraphChanges,
  selectInitialOrgTaskGraphChange,
} from '../../src/core/org-task-graph-changes.js';
import { loadProjectedOrgTaskGraph } from '../../src/core/org-task-graph.js';

const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-graph-changes-'));
  tempRoots.push(root);
  const changes = path.join(root, 'tspec', 'changes');
  await fs.mkdir(changes, { recursive: true });
  await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
  return root;
}

async function makeOrgChange(root: string, name: string): Promise<void> {
  const dir = path.join(root, 'tspec', 'changes', name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, '.openspec.yaml'), 'schema: spec-driven-org\n');
  await fs.writeFile(path.join(dir, 'tasks.org'), [
    '#+TITLE: Tasks',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED ABORTED',
    '* DONE delivered task',
    ':PROPERTIES:',
    ':ID: task-delivered',
    ':END:',
    '*** Criteria',
    '- accepted',
    '*** Evidences',
    '**** [PASS] Verification record',
    ':PROPERTIES:',
    ':ID: 12121212-1212-4212-8212-121212121212',
    ':SLUG: rec-accepted',
    ':RESULT: pass',
    ':END:',
    'Verified.',
    '* TODO open task',
    ':PROPERTIES:',
    ':ID: task-open',
    ':END:',
    '*** Criteria',
    '- pending',
    '',
  ].join('\n'));
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe('org task graph changes registry', () => {
  it('sorts change names and reports graph summary counts from real tasks.org data', async () => {
    const root = await makeRoot();
    await makeOrgChange(root, 'z-last');
    await makeOrgChange(root, 'a-first');
    const names = ['z-last', 'a-first'];
    const loadGraph = (changeDir: string, sourcePath: string) =>
      loadProjectedOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });

    const first = await getOrgTaskGraphChanges(root, names, loadGraph);
    const second = await getOrgTaskGraphChanges(root, names, loadGraph);

    expect(first).toEqual(second);
    expect(first.map(({ name }) => name)).toEqual(['a-first', 'z-last']);
    expect(first).toMatchObject([
      { name: 'a-first', status: 'ready', leafCount: 2 },
      { name: 'z-last', status: 'ready', leafCount: 2 },
    ]);
    expect(first[0].deliveredLeafCount).toBeGreaterThanOrEqual(0);
    expect(first[0].closedLeafCount).toBeGreaterThanOrEqual(first[0].deliveredLeafCount ?? 0);
  });

  it('keeps unsupported, missing-manifest and individually unparseable changes in the list', async () => {
    const root = await makeRoot();
    await makeOrgChange(root, 'a-valid');
    const markdown = path.join(root, 'tspec', 'changes', 'b-markdown');
    await fs.mkdir(markdown, { recursive: true });
    await fs.writeFile(path.join(markdown, '.openspec.yaml'), 'schema: spec-driven\n');
    const missing = path.join(root, 'tspec', 'changes', 'c-missing');
    await fs.mkdir(missing, { recursive: true });
    await fs.writeFile(path.join(missing, '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.mkdir(path.join(root, 'tspec', 'changes', 'd-broken'), { recursive: true });
    await fs.writeFile(path.join(root, 'tspec', 'changes', 'd-broken', '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(root, 'tspec', 'changes', 'd-broken', 'tasks.org'), 'not a valid task model\n');
    const loadGraph = (changeDir: string, sourcePath: string) =>
      loadProjectedOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });

    const records = await getOrgTaskGraphChanges(
      root,
      ['d-broken', 'c-missing', 'b-markdown', 'a-valid'],
      loadGraph
    );

    expect(records.map(({ name }) => name)).toEqual(['a-valid', 'b-markdown', 'c-missing', 'd-broken']);
    expect(records[1]).toMatchObject({ name: 'b-markdown', status: 'unsupported', reason: expect.any(String) });
    expect(records[2]).toMatchObject({ name: 'c-missing', status: 'invalid', reason: expect.any(String) });
    expect(records[3]).toMatchObject({ name: 'd-broken', status: 'invalid', reason: expect.any(String) });
    expect(records[0].status).toBe('ready');
  });

  it('prefers an explicit change and otherwise selects only a unique containing change directory', () => {
    const root = path.join(path.sep, 'tmp', 'planning-root');
    const changesDir = path.join(root, 'tspec', 'changes');
    const changes = [
      { name: 'alpha', status: 'ready' as const, changeDir: path.join(changesDir, 'alpha') },
      { name: 'beta', status: 'ready' as const, changeDir: path.join(changesDir, 'beta') },
    ];

    expect(selectInitialOrgTaskGraphChange(root, changes, { requestedChange: 'beta' })).toBe('beta');
    expect(selectInitialOrgTaskGraphChange(root, changes, { cwd: path.join(changes[0].changeDir, 'nested') })).toBe('alpha');
    expect(selectInitialOrgTaskGraphChange(root, changes, { cwd: root })).toBeUndefined();
    expect(selectInitialOrgTaskGraphChange(root, changes, { cwd: changesDir })).toBeUndefined();
    expect(selectInitialOrgTaskGraphChange(root, changes, { cwd: path.join(changes[0].changeDir, 'nested') })).toBe('alpha');
    expect(selectInitialOrgTaskGraphChange(root, changes, { cwd: changesDir })).toBeUndefined();
  });
});
