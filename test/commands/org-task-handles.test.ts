import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { runCLI } from '../helpers/run-cli.js';

vi.setConfig({ testTimeout: 30000 });

const HEADER = [
  '#+TITLE: Handle Contract Tasks',
  '#+STARTUP: num',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
  '',
].join('\n');

const SEED_UUID = '11111111-1111-4111-8111-111111111111';
const LEGACY_UUID = '22222222-2222-4222-8222-222222222222';
const SECOND_UUID = '33333333-3333-4333-8333-333333333333';

function uuidSuffix(id: string): string {
  return id.replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 8);
}

describe('persistent :HANDLE: generation, atomic disambiguation, and migration', () => {
  let workspace: string;

  async function writeFile(relativePath: string, content: string): Promise<string> {
    const filePath = path.join(workspace, relativePath);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, 'utf-8');
    return filePath;
  }

  async function seedChange(slug: string, changeUuid: string, tasksContent: string): Promise<string> {
    await writeFile(
      path.join('tspec', 'changes', slug, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        `id: ${changeUuid}`,
        `slug: ${slug}`,
        'state: active',
        'created: 2026-01-01',
        '',
      ].join('\n')
    );
    return writeFile(path.join('tspec', 'changes', slug, 'tasks.org'), tasksContent);
  }

  async function cli(args: string[]) {
    return runCLI(args, { cwd: workspace });
  }

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-handles-'));
    await writeFile(
      path.join('tspec', 'config.yaml'),
      ['schema: spec-driven-org', ''].join('\n')
    );
  });

  afterEach(async () => {
    await fs.rm(workspace, { recursive: true, force: true });
  });

  it('creates and edits Change-unique handles with UUID-derived collision suffixes and preserves handles across renames', async () => {
    const alphaTasks = await seedChange(
      'alpha',
      '00000000-0000-4000-8000-000000000001',
      `${HEADER}* TODO Seed Task\n:PROPERTIES:\n:ID: ${SEED_UUID}\n:HANDLE: seed-task\n:END:\n`
    );
    const betaTasks = await seedChange(
      'beta',
      '00000000-0000-4000-8000-000000000002',
      `${HEADER}`
    );

    const first = await cli([
      'task', 'create', '--change', 'alpha', '--after', `id:${SEED_UUID}`,
      '--handle', 'parser-timeout', '--title', 'Parser Timeout', '--json',
    ]);
    expect(first.exitCode, first.stdout + first.stderr).toBe(0);
    const firstJson = JSON.parse(first.stdout);
    expect(firstJson.details.handle).toBe('parser-timeout');

    const second = await cli([
      'task', 'create', '--change', 'alpha', '--after', `id:${SEED_UUID}`,
      '--handle', 'parser-timeout', '--title', 'Second Parser Timeout', '--json',
    ]);
    expect(second.exitCode, second.stdout + second.stderr).toBe(0);
    const secondJson = JSON.parse(second.stdout);
    expect(secondJson.details.handle).toBe(`parser-timeout-${uuidSuffix(secondJson.details.orgId)}`);

    const otherChange = await cli([
      'task', 'create', '--change', 'beta', '--id', '1',
      '--handle', 'parser-timeout', '--title', 'Parser Timeout In Beta', '--json',
    ]);
    expect(otherChange.exitCode, otherChange.stdout + otherChange.stderr).toBe(0);
    expect(JSON.parse(otherChange.stdout).details.handle).toBe('parser-timeout');

    const idempotentEdit = await cli([
      'task', 'edit', `id:${firstJson.details.orgId}`, '--change', 'alpha',
      '--handle', 'parser-timeout', '--json',
    ]);
    expect(idempotentEdit.exitCode, idempotentEdit.stdout + idempotentEdit.stderr).toBe(0);
    expect(JSON.parse(idempotentEdit.stdout).details.handle).toBe('parser-timeout');

    const conflictingEdit = await cli([
      'task', 'edit', `id:${SEED_UUID}`, '--change', 'alpha',
      '--handle', 'parser-timeout', '--json',
    ]);
    expect(conflictingEdit.exitCode, conflictingEdit.stdout + conflictingEdit.stderr).toBe(0);
    expect(JSON.parse(conflictingEdit.stdout).details.handle).toBe(`parser-timeout-${uuidSuffix(SEED_UUID)}`);

    const rename = await cli([
      'task', 'edit', `id:${firstJson.details.orgId}`, '--change', 'alpha',
      '--title', 'Renamed Parser Timeout', '--json',
    ]);
    expect(rename.exitCode, rename.stdout + rename.stderr).toBe(0);

    const invalidCreate = await cli([
      'task', 'create', '--change', 'beta', '--after', `id:${JSON.parse(otherChange.stdout).details.orgId}`,
      '--handle', 'invalid handle', '--title', 'Bad', '--json',
    ]);
    expect(invalidCreate.exitCode).toBe(1);
    expect(JSON.parse(invalidCreate.stdout).status[0].code).toBe('invalid_handle');

    const invalidEdit = await cli([
      'task', 'edit', 'parser-timeout', '--change', 'beta',
      '--handle', 'bad.slug', '--json',
    ]);
    expect(invalidEdit.exitCode).toBe(1);
    expect(JSON.parse(invalidEdit.stdout).status[0].code).toBe('invalid_handle');

    const alphaDoc = parseOrgTasksDocument(await fs.readFile(alphaTasks, 'utf-8'), alphaTasks);
    const alphaHandles = alphaDoc.tasks.map(({ task }) => task.handle);
    expect(new Set(alphaHandles).size).toBe(alphaHandles.length);
    expect(alphaDoc.tasks.find(({ task }) => task.id === firstJson.details.orgId)?.task.handle).toBe('parser-timeout');

    const betaDoc = parseOrgTasksDocument(await fs.readFile(betaTasks, 'utf-8'), betaTasks);
    expect(betaDoc.tasks.map(({ task }) => task.handle)).toEqual(['parser-timeout']);
  });

  it('fails closed when :HANDLE: is missing without falling back or writing, then migrates explicitly and idempotently', async () => {
    const legacyContent = [
      HEADER.trimEnd(),
      '* TODO Legacy Alpha',
      ':PROPERTIES:',
      `:ID: ${LEGACY_UUID}`,
      ':END:',
      '* TODO Legacy Alpha',
      ':PROPERTIES:',
      `:ID: ${SECOND_UUID}`,
      ':END:',
      '* TODO Already Named',
      ':PROPERTIES:',
      `:ID: ${SEED_UUID}`,
      ':HANDLE: keep-me',
      ':END:',
      '',
    ].join('\n');
    const tasksPath = await seedChange('legacy', '00000000-0000-4000-8000-000000000003', legacyContent);

    const treeFail = await cli(['task', 'tree', '--change', 'legacy']);
    expect(treeFail.exitCode).toBe(1);
    expect(treeFail.stdout + treeFail.stderr).toContain(LEGACY_UUID);
    expect(treeFail.stdout + treeFail.stderr).toContain(':HANDLE:');
    expect(treeFail.stdout + treeFail.stderr).toContain('tspec task migrate-handles --change <name>');

    const showFail = await cli(['task', 'show', `id:${LEGACY_UUID}`, '--change', 'legacy', '--json']);
    expect(showFail.exitCode).toBe(1);
    expect(showFail.stdout + showFail.stderr).toContain(LEGACY_UUID);
    expect(showFail.stdout + showFail.stderr).toContain(':HANDLE:');
    expect(showFail.stdout + showFail.stderr).toContain('tspec task migrate-handles --change <name>');

    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(legacyContent);

    const migrate = await cli(['task', 'migrate-handles', '--change', 'legacy', '--json']);
    expect(migrate.exitCode, migrate.stdout + migrate.stderr).toBe(0);
    const migrateJson = JSON.parse(migrate.stdout);
    expect(migrateJson.applied).toBe(true);
    expect(migrateJson.changed).toBe(true);
    expect(migrateJson.migrated).toEqual([
      { id: LEGACY_UUID, handle: 'legacy-alpha', title: 'Legacy Alpha' },
      { id: SECOND_UUID, handle: `legacy-alpha-${uuidSuffix(SECOND_UUID)}`, title: 'Legacy Alpha' },
    ]);

    const rerun = await cli(['task', 'migrate-handles', '--change', 'legacy', '--json']);
    expect(rerun.exitCode, rerun.stdout + rerun.stderr).toBe(0);
    expect(JSON.parse(rerun.stdout)).toMatchObject({ applied: false, changed: false, migrated: [] });

    const treeOk = await cli(['task', 'tree', '--change', 'legacy', '--json']);
    expect(treeOk.exitCode, treeOk.stdout + treeOk.stderr).toBe(0);
    const treeJson = JSON.parse(treeOk.stdout);
    expect(treeJson.nodes.map((node: { handle: string }) => node.handle)).toEqual([
      'legacy-alpha',
      `legacy-alpha-${uuidSuffix(SECOND_UUID)}`,
      'keep-me',
    ]);

    const showOk = await cli(['task', 'show', 'legacy-alpha', '--change', 'legacy', '--json']);
    expect(showOk.exitCode, showOk.stdout + showOk.stderr).toBe(0);
    expect(JSON.parse(showOk.stdout).task.handle).toBe('legacy-alpha');
  });

  it('atomically disambiguates concurrent create and edit requests claiming the same handle', async () => {
    const createTasksPath = await seedChange(
      'race-create',
      '00000000-0000-4000-8000-000000000004',
      `${HEADER}* TODO Anchor\n:PROPERTIES:\n:ID: ${SEED_UUID}\n:HANDLE: anchor\n:END:\n`
    );

    const [createA, createB] = await Promise.all([
      cli([
        'task', 'create', '--change', 'race-create', '--after', `id:${SEED_UUID}`,
        '--handle', 'parser-timeout', '--title', 'Contestant A', '--json',
      ]),
      cli([
        'task', 'create', '--change', 'race-create', '--after', `id:${SEED_UUID}`,
        '--handle', 'parser-timeout', '--title', 'Contestant B', '--json',
      ]),
    ]);
    expect(createA.exitCode, createA.stdout + createA.stderr).toBe(0);
    expect(createB.exitCode, createB.stdout + createB.stderr).toBe(0);

    const createDoc = parseOrgTasksDocument(await fs.readFile(createTasksPath, 'utf-8'), createTasksPath);
    const createdTasks = createDoc.tasks.filter(({ task }) => task.id !== SEED_UUID).map(({ task }) => task);
    expect(createdTasks).toHaveLength(2);
    expect(new Set(createdTasks.map((task) => task.handle)).size).toBe(2);
    const exactWinner = createdTasks.find((task) => task.handle === 'parser-timeout');
    const disambiguated = createdTasks.find((task) => task.handle !== 'parser-timeout');
    expect(exactWinner).toBeDefined();
    expect(disambiguated?.handle).toBe(`parser-timeout-${uuidSuffix(disambiguated!.id)}`);

    const editTasksPath = await seedChange(
      'race-edit',
      '00000000-0000-4000-8000-000000000005',
      [
        HEADER.trimEnd(),
        '* TODO Task A',
        ':PROPERTIES:',
        `:ID: ${LEGACY_UUID}`,
        ':HANDLE: task-a',
        ':END:',
        '* TODO Task B',
        ':PROPERTIES:',
        `:ID: ${SECOND_UUID}`,
        ':HANDLE: task-b',
        ':END:',
        '',
      ].join('\n')
    );

    const [editA, editB] = await Promise.all([
      cli(['task', 'edit', `id:${LEGACY_UUID}`, '--change', 'race-edit', '--handle', 'shared-handle', '--json']),
      cli(['task', 'edit', `id:${SECOND_UUID}`, '--change', 'race-edit', '--handle', 'shared-handle', '--json']),
    ]);
    expect(editA.exitCode, editA.stdout + editA.stderr).toBe(0);
    expect(editB.exitCode, editB.stdout + editB.stderr).toBe(0);

    const editDoc = parseOrgTasksDocument(await fs.readFile(editTasksPath, 'utf-8'), editTasksPath);
    const editedTasks = editDoc.tasks.map(({ task }) => task);
    expect(new Set(editedTasks.map((task) => task.handle)).size).toBe(2);
    const editWinner = editedTasks.find((task) => task.handle === 'shared-handle');
    const editLoser = editedTasks.find((task) => task.handle !== 'shared-handle');
    expect(editWinner).toBeDefined();
    expect(editLoser?.handle).toBe(`shared-handle-${uuidSuffix(editLoser!.id)}`);
  });
});
