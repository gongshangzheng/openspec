import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  FSMS_DIR_NAME,
  LEGACY_MODEL_FILENAME,
  LEGACY_MODELS_DIR_NAME,
  applyFsmDeltaToBaseline,
  checkLegacyModelInputs,
  createFsmPromotionTransaction,
  discoverChangeFsmFiles,
  planFsmPromotions,
  renderCleanFsmMermaid,
  resolveSafeModelTargetPath,
  validateChangeFsmFile,
} from '../../src/core/models-apply.js';
import { parseStateMachineModel } from '../../src/core/model/index.js';

const VALID_FULL_FSM = [
  '%% tspec-fsm: mode=full target=change-lifecycle',
  'stateDiagram-v2',
  '    [*] --> Draft : create',
  '    Draft --> Active : propose [valid] / initialize # initial transition',
  '    Active --> Archived : archive [verified] / finalize',
  '    Archived --> [*]',
  '',
].join('\n');

const VALID_DELTA_FSM = [
  '%% tspec-fsm: mode=delta target=change-lifecycle',
  'stateDiagram-v2',
  '%% ADDED',
  '    state "Reviewing" as Reviewing',
  '    Draft --> Reviewing : submit [ready] / lock',
  '    Reviewing --> Active : approve [ok] / unlock',
  '%% MODIFIED',
  '    Active --> Archived : archive [verified] / seal',
  '%% REMOVED',
  '    Draft --> Active : propose [valid]',
  '',
].join('\n');

describe('models-apply (fsms/)', () => {
  let rootDir: string;
  let tspecDir: string;
  let changeDir: string;
  let changeFsmsDir: string;
  let fsmsDir: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-fsms-apply-'));
    tspecDir = path.join(rootDir, 'tspec');
    changeDir = path.join(tspecDir, 'changes', 'sample-change');
    changeFsmsDir = path.join(changeDir, FSMS_DIR_NAME);
    fsmsDir = path.join(tspecDir, FSMS_DIR_NAME);
    await fs.mkdir(changeFsmsDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it('returns empty promotion plan when change directory has no fsms/*.mmd files', async () => {
    const emptyChangeDir = path.join(tspecDir, 'changes', 'empty-change');
    await fs.mkdir(emptyChangeDir, { recursive: true });

    expect(await discoverChangeFsmFiles(emptyChangeDir)).toEqual([]);
    expect(await planFsmPromotions(emptyChangeDir, fsmsDir, { openspecDir: tspecDir })).toEqual([]);
  });

  it('discovers only .mmd files under fsms/ in sorted order', async () => {
    await fs.writeFile(path.join(changeFsmsDir, 'zeta-flow.mmd'), VALID_FULL_FSM, 'utf-8');
    await fs.writeFile(path.join(changeFsmsDir, 'alpha-flow.mmd'), VALID_FULL_FSM, 'utf-8');
    await fs.writeFile(path.join(changeFsmsDir, 'README.md'), 'ignore me\n', 'utf-8');

    const discovered = await discoverChangeFsmFiles(changeDir);
    expect(discovered.map((f) => ({ target: f.target, rel: f.relativePath }))).toEqual([
      { target: 'alpha-flow', rel: path.join(FSMS_DIR_NAME, 'alpha-flow.mmd') },
      { target: 'zeta-flow', rel: path.join(FSMS_DIR_NAME, 'zeta-flow.mmd') },
    ]);
  });

  it('rejects legacy model.mmd and models/ directories in change and planning root', async () => {
    await fs.writeFile(path.join(changeDir, LEGACY_MODEL_FILENAME), 'stateDiagram-v2\n', 'utf-8');
    const legacyFileIssues = await checkLegacyModelInputs(changeDir, fsmsDir);
    expect(legacyFileIssues).toHaveLength(1);
    expect(legacyFileIssues[0]).toMatchObject({ level: 'ERROR', path: LEGACY_MODEL_FILENAME });
    await expect(planFsmPromotions(changeDir, fsmsDir, { openspecDir: tspecDir })).rejects.toThrow(
      /model\.mmd/i
    );
    await fs.rm(path.join(changeDir, LEGACY_MODEL_FILENAME));

    const legacyChangeModels = path.join(changeDir, LEGACY_MODELS_DIR_NAME);
    await fs.mkdir(legacyChangeModels, { recursive: true });
    const legacyGlobalModels = path.join(tspecDir, LEGACY_MODELS_DIR_NAME);
    await fs.mkdir(legacyGlobalModels, { recursive: true });

    const legacyDirIssues = await checkLegacyModelInputs(changeDir, fsmsDir);
    expect(legacyDirIssues.length).toBe(2);
    expect(legacyDirIssues.every((issue) => issue.level === 'ERROR')).toBe(true);
    await expect(planFsmPromotions(changeDir, fsmsDir, { openspecDir: tspecDir })).rejects.toThrow(
      /models\//i
    );
  });

  it('validates delta FSMs against global baseline in memory without modifying disk', async () => {
    await fs.mkdir(fsmsDir, { recursive: true });
    const baselinePath = path.join(fsmsDir, 'change-lifecycle.mmd');
    await fs.writeFile(baselinePath, VALID_FULL_FSM, 'utf-8');

    const result = await validateChangeFsmFile(VALID_DELTA_FSM, {
      filePath: path.join('fsms', 'change-lifecycle.mmd'),
      target: 'change-lifecycle',
      fsmsDir,
      strict: true,
    });

    expect(result.valid).toBe(true);
    expect(result.summary).toEqual({ errors: 0, warnings: 0, info: 0 });
    expect(result.mergedContent).toBeDefined();
    expect(result.mergedContent).toContain('%% tspec-fsm: mode=full target=change-lifecycle');
    expect(result.mergedContent).toContain('Draft --> Reviewing : submit [ready] / lock');
    expect(result.mergedContent).toContain('Active --> Archived : archive [verified] / seal');
    expect(result.mergedContent).not.toContain('%% ADDED');
    expect(result.mergedContent).not.toContain('%% MODIFIED');
    expect(result.mergedContent).not.toContain('%% REMOVED');
    expect(result.mergedContent).not.toContain('Draft --> Active : propose [valid]');
    // Disk baseline must remain completely untouched during validation.
    expect(await fs.readFile(baselinePath, 'utf-8')).toBe(VALID_FULL_FSM);
  });

  it('allows parallel edge WARNING under relaxed validate and blocks under strict mode', async () => {
    await fs.mkdir(fsmsDir, { recursive: true });
    await fs.writeFile(path.join(fsmsDir, 'change-lifecycle.mmd'), VALID_FULL_FSM, 'utf-8');

    const parallelDelta = [
      '%% tspec-fsm: mode=delta target=change-lifecycle',
      'stateDiagram-v2',
      '%% ADDED',
      '    Draft --> Active : force_open [admin] / bypass',
      '',
    ].join('\n');

    const relaxed = await validateChangeFsmFile(parallelDelta, {
      filePath: path.join('fsms', 'change-lifecycle.mmd'),
      target: 'change-lifecycle',
      fsmsDir,
      strict: false,
    });
    expect(relaxed.valid).toBe(true);
    expect(relaxed.summary.warnings).toBe(1);
    expect(relaxed.issues).toContainEqual(
      expect.objectContaining({
        level: 'WARNING',
        message: expect.stringMatching(/parallel transition/i),
      })
    );

    const strict = await validateChangeFsmFile(parallelDelta, {
      filePath: path.join('fsms', 'change-lifecycle.mmd'),
      target: 'change-lifecycle',
      fsmsDir,
      strict: true,
    });
    expect(strict.valid).toBe(false);
  });

  it('blocks delta conflicts, header/filename mismatch, legacy model.mmd filename, and dangling removed state', async () => {
    await fs.mkdir(fsmsDir, { recursive: true });
    await fs.writeFile(path.join(fsmsDir, 'change-lifecycle.mmd'), VALID_FULL_FSM, 'utf-8');

    const mismatch = await validateChangeFsmFile(VALID_FULL_FSM, {
      filePath: path.join('fsms', 'other-name.mmd'),
      target: 'other-name',
      fsmsDir,
    });
    expect(mismatch.valid).toBe(false);
    expect(mismatch.issues).toContainEqual(
      expect.objectContaining({
        level: 'ERROR',
        message: expect.stringMatching(/does not match filename/i),
      })
    );

    const legacyTarget = await validateChangeFsmFile(
      'stateDiagram-v2\n    [*] --> Ready\n    Ready --> [*]\n',
      { filePath: path.join('fsms', 'model.mmd'), target: 'model', fsmsDir }
    );
    expect(legacyTarget.valid).toBe(false);

    const baseParsed = parseStateMachineModel(VALID_FULL_FSM, { filePath: 'base.mmd' }).model;
    const removeReferencedState = parseStateMachineModel(
      [
        '%% tspec-fsm: mode=delta target=change-lifecycle',
        'stateDiagram-v2',
        '%% REMOVED',
        '    state Active',
        '',
      ].join('\n'),
      { filePath: 'delta.mmd' }
    ).model;
    const applied = applyFsmDeltaToBaseline(
      removeReferencedState,
      baseParsed,
      'change-lifecycle',
      'delta.mmd'
    );
    expect(applied.issues).toContainEqual(
      expect.objectContaining({
        level: 'ERROR',
        message: expect.stringMatching(/removed state "Active" is still referenced/i),
      })
    );

    const clean = renderCleanFsmMermaid(baseParsed, 'change-lifecycle');
    expect(clean).toContain('%% tspec-fsm: mode=full target=change-lifecycle');
    expect(clean).not.toMatch(/^%%\s*(ADDED|MODIFIED|REMOVED)\s*$/m);
  });

  it('promotes full FSM to fsms/<target>.mmd and rolls back newly created files and directory', async () => {
    const crlfFsm = VALID_FULL_FSM.replace(/\n/g, '\r\n');
    const sourcePath = path.join(changeFsmsDir, 'change-lifecycle.mmd');
    await fs.writeFile(sourcePath, crlfFsm, 'utf-8');

    const plans = await planFsmPromotions(changeDir, fsmsDir, { openspecDir: tspecDir });
    expect(plans).toHaveLength(1);
    const plan = plans[0];
    expect(plan.target).toBe('change-lifecycle');
    expect(plan.targetPath).toBe(path.join(fsmsDir, 'change-lifecycle.mmd'));
    expect(plan.exists).toBe(false);

    const tx = createFsmPromotionTransaction(plan, { openspecDir: tspecDir });
    await tx.apply();
    expect(tx.applied).toBe(true);
    expect(await fs.readFile(plan.targetPath, 'utf-8')).toBe(crlfFsm);
    expect(await fs.readdir(fsmsDir)).toEqual(['change-lifecycle.mmd']);

    await tx.rollback();
    expect(tx.applied).toBe(false);
    await expect(fs.stat(plan.targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(fsmsDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('promotes delta FSM with delta comments stripped and rolls back to exact previous bytes', async () => {
    await fs.mkdir(fsmsDir, { recursive: true });
    const targetPath = path.join(fsmsDir, 'change-lifecycle.mmd');
    await fs.writeFile(targetPath, VALID_FULL_FSM, 'utf-8');
    await fs.writeFile(path.join(changeFsmsDir, 'change-lifecycle.mmd'), VALID_DELTA_FSM, 'utf-8');

    const plans = await planFsmPromotions(changeDir, fsmsDir, { openspecDir: tspecDir });
    expect(plans).toHaveLength(1);
    const plan = plans[0];
    expect(plan.exists).toBe(true);

    const tx = createFsmPromotionTransaction(plan, { openspecDir: tspecDir });
    await tx.apply();
    const promoted = await fs.readFile(targetPath, 'utf-8');
    expect(promoted).toContain('%% tspec-fsm: mode=full target=change-lifecycle');
    expect(promoted).toContain('Draft --> Reviewing : submit [ready] / lock');
    expect(promoted).toContain('Active --> Archived : archive [verified] / seal');
    expect(promoted).not.toMatch(/^%%\s*(ADDED|MODIFIED|REMOVED)\s*$/m);

    await tx.rollback();
    expect(await fs.readFile(targetPath, 'utf-8')).toBe(VALID_FULL_FSM);
    expect(await fs.readdir(fsmsDir)).toEqual(['change-lifecycle.mmd']);
  });

  it('rejects targets escaping fsms/ including Windows backslashes, traversal, drive prefixes, and legacy model', async () => {
    const winFsmsDir = 'C:\\workspace\\tspec\\fsms';
    expect(
      resolveSafeModelTargetPath(winFsmsDir, 'change-lifecycle', { pathApi: path.win32 })
    ).toBe('C:\\workspace\\tspec\\fsms\\change-lifecycle.mmd');

    const badTargets = [
      '..\\outside',
      '../outside',
      'sub\\nested',
      'sub/nested',
      'C:\\evil\\fsm',
      'D:escape',
      '..',
      'Invalid_Name',
      'model',
      '',
    ];

    for (const badTarget of badTargets) {
      expect(() =>
        resolveSafeModelTargetPath(winFsmsDir, badTarget, { pathApi: path.win32 })
      ).toThrow();
      expect(() => resolveSafeModelTargetPath(fsmsDir, badTarget)).toThrow();
    }

    await fs.writeFile(
      path.join(changeFsmsDir, 'bad-header.mmd'),
      [
        '%% tspec-fsm: mode=full target=..\\outside',
        'stateDiagram-v2',
        '    [*] --> Ready',
        '    Ready --> [*]',
        '',
      ].join('\n'),
      'utf-8'
    );
    await expect(planFsmPromotions(changeDir, fsmsDir, { openspecDir: tspecDir })).rejects.toThrow(
      /invalid/i
    );
    await expect(fs.stat(fsmsDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects symlink targets inside fsms/ pointing outside fsms/ and refuses rollback on concurrent edits', async () => {
    const outsideFile = path.join(rootDir, 'outside.mmd');
    await fs.writeFile(outsideFile, 'outside', 'utf-8');
    await fs.mkdir(fsmsDir, { recursive: true });
    const symlinkTarget = path.join(fsmsDir, 'change-lifecycle.mmd');
    try {
      await fs.symlink(outsideFile, symlinkTarget);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        return;
      }
      throw error;
    }

    await fs.writeFile(path.join(changeFsmsDir, 'change-lifecycle.mmd'), VALID_FULL_FSM, 'utf-8');
    await expect(planFsmPromotions(changeDir, fsmsDir, { openspecDir: tspecDir })).rejects.toThrow();
    expect(await fs.readFile(outsideFile, 'utf-8')).toBe('outside');

    await fs.unlink(symlinkTarget);
    const plans = await planFsmPromotions(changeDir, fsmsDir, { openspecDir: tspecDir });
    const tx = createFsmPromotionTransaction(plans[0], { openspecDir: tspecDir });
    await tx.apply();
    await fs.writeFile(plans[0].targetPath, '%% concurrent edit\n', 'utf-8');

    await expect(tx.rollback()).rejects.toThrow(/concurrent change/i);
    expect(await fs.readFile(plans[0].targetPath, 'utf-8')).toBe('%% concurrent edit\n');
  });
});
