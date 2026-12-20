import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  MODEL_FILENAME,
  MODELS_DIR_NAME,
  createModelPromotionTransaction,
  planModelPromotion,
  resolveSafeModelTargetPath,
} from '../../src/core/models-apply.js';

const VALID_PERSISTENT_MODEL = [
  '%% openspec-model: scope=persistent target=change-lifecycle',
  'stateDiagram-v2',
  '  [*] --> Draft : create',
  '  Draft --> Active : propose [valid] / initialize # initial transition',
  '  Active --> Archived : archive [verified] / finalize',
  '  Archived --> [*]',
  '',
].join('\n');

const VALID_EPHEMERAL_MODEL = [
  '%% openspec-model: scope=ephemeral',
  'stateDiagram-v2',
  '  [*] --> Idle : init',
  '  Idle --> Done : finish',
  '  Done --> [*]',
  '',
].join('\n');

const IMPLICIT_EPHEMERAL_MODEL = [
  'stateDiagram-v2',
  '  [*] --> Idle : init',
  '  Idle --> Done : finish',
  '  Done --> [*]',
  '',
].join('\n');

describe('models-apply', () => {
  let rootDir: string;
  let openspecDir: string;
  let changeDir: string;
  let modelsDir: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-models-apply-'));
    openspecDir = path.join(rootDir, 'openspec');
    changeDir = path.join(openspecDir, 'changes', 'sample-change');
    modelsDir = path.join(openspecDir, MODELS_DIR_NAME);
    await fs.mkdir(changeDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it('returns none when change directory has no model.mmd', async () => {
    const plan = await planModelPromotion(changeDir, modelsDir, { openspecDir });
    expect(plan).toEqual({ kind: 'none' });
  });

  it('plans ephemeral models without creating openspec/models/', async () => {
    const modelPath = path.join(changeDir, MODEL_FILENAME);
    await fs.writeFile(modelPath, VALID_EPHEMERAL_MODEL, 'utf-8');
    const explicitPlan = await planModelPromotion(changeDir, modelsDir, { openspecDir });
    expect(explicitPlan).toEqual({
      kind: 'ephemeral',
      sourcePath: modelPath,
      explicit: true,
    });

    await fs.writeFile(modelPath, IMPLICIT_EPHEMERAL_MODEL, 'utf-8');
    const implicitPlan = await planModelPromotion(changeDir, modelsDir, { openspecDir });
    expect(implicitPlan).toEqual({
      kind: 'ephemeral',
      sourcePath: modelPath,
      explicit: false,
    });
    await expect(fs.stat(modelsDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('promotes persistent models to openspec/models/<target>.mmd and rolls back newly created files and directory', async () => {
    const crlfModel = VALID_PERSISTENT_MODEL.replace(/\n/g, '\r\n');
    await fs.writeFile(path.join(changeDir, MODEL_FILENAME), crlfModel, 'utf-8');

    const plan = await planModelPromotion(changeDir, modelsDir, { openspecDir });
    expect(plan.kind).toBe('persistent');
    if (plan.kind !== 'persistent') throw new Error('expected persistent plan');
    expect(plan.target).toBe('change-lifecycle');
    expect(plan.targetPath).toBe(path.join(modelsDir, 'change-lifecycle.mmd'));
    expect(plan.exists).toBe(false);

    const tx = createModelPromotionTransaction(plan, { openspecDir });
    await tx.apply();
    expect(tx.applied).toBe(true);

    const written = await fs.readFile(plan.targetPath, 'utf-8');
    expect(written).toBe(crlfModel);
    expect(await fs.readdir(modelsDir)).toEqual(['change-lifecycle.mmd']);

    await tx.rollback();
    expect(tx.applied).toBe(false);
    await expect(fs.stat(plan.targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(modelsDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('updates an existing persistent model and rolls back to exact previous bytes while keeping models dir', async () => {
    await fs.mkdir(modelsDir, { recursive: true });
    const targetPath = path.join(modelsDir, 'change-lifecycle.mmd');
    const original = [
      '%% openspec-model: scope=persistent target=change-lifecycle',
      'stateDiagram-v2',
      '  [*] --> Draft : start',
      '  Draft --> [*]',
      '',
    ].join('\n');
    await fs.writeFile(targetPath, original, 'utf-8');
    await fs.writeFile(path.join(changeDir, MODEL_FILENAME), VALID_PERSISTENT_MODEL, 'utf-8');

    const plan = await planModelPromotion(changeDir, modelsDir, { openspecDir });
    expect(plan.kind).toBe('persistent');
    if (plan.kind !== 'persistent') throw new Error('expected persistent plan');
    expect(plan.exists).toBe(true);

    const tx = createModelPromotionTransaction(plan, { openspecDir });
    await tx.apply();
    expect(await fs.readFile(targetPath, 'utf-8')).toBe(VALID_PERSISTENT_MODEL);

    await tx.rollback();
    expect(await fs.readFile(targetPath, 'utf-8')).toBe(original);
    expect(await fs.readdir(modelsDir)).toEqual(['change-lifecycle.mmd']);
  });

  it('keeps independent per-file namespaces in openspec/models/ without any global registry file', async () => {
    const authModel = [
      '%% openspec-model: scope=persistent target=auth-flow',
      'stateDiagram-v2',
      '  [*] --> Idle',
      '  Idle --> Failed : reject',
      '  Failed --> [*]',
      '',
    ].join('\n');
    const syncModel = [
      '%% openspec-model: scope=persistent target=sync-flow',
      'stateDiagram-v2',
      '  [*] --> Idle',
      '  Idle --> Failed : timeout',
      '  Failed --> [*]',
      '',
    ].join('\n');

    await fs.writeFile(path.join(changeDir, MODEL_FILENAME), authModel, 'utf-8');
    const authPlan = await planModelPromotion(changeDir, modelsDir, { openspecDir });
    expect(authPlan.kind).toBe('persistent');
    if (authPlan.kind !== 'persistent') throw new Error('expected persistent plan');
    await createModelPromotionTransaction(authPlan, { openspecDir }).apply();

    await fs.writeFile(path.join(changeDir, MODEL_FILENAME), syncModel, 'utf-8');
    const syncPlan = await planModelPromotion(changeDir, modelsDir, { openspecDir });
    expect(syncPlan.kind).toBe('persistent');
    if (syncPlan.kind !== 'persistent') throw new Error('expected persistent plan');
    await createModelPromotionTransaction(syncPlan, { openspecDir }).apply();

    const files = (await fs.readdir(modelsDir)).sort();
    expect(files).toEqual(['auth-flow.mmd', 'sync-flow.mmd']);
    await expect(fs.stat(path.join(modelsDir, 'model.view.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('rejects targets escaping openspec/models/ including Windows backslashes, traversal, and drive prefixes', async () => {
    const winModelsDir = 'C:\\workspace\\openspec\\models';
    expect(
      resolveSafeModelTargetPath(winModelsDir, 'change-lifecycle', { pathApi: path.win32 })
    ).toBe('C:\\workspace\\openspec\\models\\change-lifecycle.mmd');

    const badTargets = [
      '..\\outside',
      '../outside',
      'sub\\nested',
      'sub/nested',
      'C:\\evil\\model',
      'D:escape',
      '..',
      'Invalid_Name',
      '',
    ];

    for (const badTarget of badTargets) {
      expect(() =>
        resolveSafeModelTargetPath(winModelsDir, badTarget, { pathApi: path.win32 })
      ).toThrow();
      expect(() => resolveSafeModelTargetPath(modelsDir, badTarget)).toThrow();
    }

    await fs.writeFile(
      path.join(changeDir, MODEL_FILENAME),
      [
        '%% openspec-model: scope=persistent target=..\\outside',
        'stateDiagram-v2',
        '  [*] --> Ready',
        '  Ready --> [*]',
        '',
      ].join('\n'),
      'utf-8'
    );
    await expect(planModelPromotion(changeDir, modelsDir, { openspecDir })).rejects.toThrow(
      /Invalid/i
    );
    await expect(fs.stat(modelsDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects a symlink target inside openspec/models/ pointing outside openspec/models/', async () => {
    const outsideFile = path.join(rootDir, 'outside.mmd');
    await fs.writeFile(outsideFile, 'outside', 'utf-8');
    await fs.mkdir(modelsDir, { recursive: true });
    const symlinkTarget = path.join(modelsDir, 'change-lifecycle.mmd');
    try {
      await fs.symlink(outsideFile, symlinkTarget);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        return;
      }
      throw error;
    }

    await fs.writeFile(path.join(changeDir, MODEL_FILENAME), VALID_PERSISTENT_MODEL, 'utf-8');
    await expect(planModelPromotion(changeDir, modelsDir, { openspecDir })).rejects.toThrow();
    expect(await fs.readFile(outsideFile, 'utf-8')).toBe('outside');
  });

  it('refuses rollback overwrite if target file was concurrently edited after apply', async () => {
    await fs.writeFile(path.join(changeDir, MODEL_FILENAME), VALID_PERSISTENT_MODEL, 'utf-8');
    const plan = await planModelPromotion(changeDir, modelsDir, { openspecDir });
    if (plan.kind !== 'persistent') throw new Error('expected persistent plan');

    const tx = createModelPromotionTransaction(plan, { openspecDir });
    await tx.apply();
    await fs.writeFile(plan.targetPath, '%% concurrent edit\n', 'utf-8');

    await expect(tx.rollback()).rejects.toThrow(/concurrent change/i);
    expect(await fs.readFile(plan.targetPath, 'utf-8')).toBe('%% concurrent edit\n');
  });
});
