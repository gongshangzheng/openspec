import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  isValidModelTarget,
  parseStateMachineModel,
  resolvePersistentModelPath,
  type PathContainmentApi,
} from './model/index.js';
import { FileSystemUtils } from '../utils/file-system.js';

export const MODEL_FILENAME = 'model.mmd';
export const MODELS_DIR_NAME = 'models';

const TRANSIENT_RENAME_DELAYS_MS = [15, 30, 60] as const;

export interface ResolveModelTargetOptions {
  pathApi?: PathContainmentApi;
  openspecDir?: string;
}

export type ModelPromotionPlan =
  | {
      kind: 'none';
    }
  | {
      kind: 'ephemeral';
      sourcePath: string;
      explicit: boolean;
    }
  | {
      kind: 'persistent';
      sourcePath: string;
      target: string;
      targetPath: string;
      modelsDir: string;
      exists: boolean;
      content: Buffer;
      sourceSha256: string;
    };

export interface PlanModelPromotionOptions {
  openspecDir?: string;
  pathApi?: PathContainmentApi;
}

export interface ModelPromotionSnapshot {
  targetPath: string;
  modelsDir: string;
  existed: boolean;
  createdModelsDir: boolean;
  previousContent?: Buffer;
  previousMode?: number;
  writtenContent: Buffer;
}

export interface ModelPromotionTransaction {
  readonly plan: Extract<ModelPromotionPlan, { kind: 'persistent' }>;
  readonly applied: boolean;
  readonly snapshot?: ModelPromotionSnapshot;
  apply: () => Promise<ModelPromotionSnapshot>;
  rollback: () => Promise<void>;
}

function isErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      const transient = isErrorCode(error, 'EPERM') || isErrorCode(error, 'EBUSY');
      if (!transient || attempt >= TRANSIENT_RENAME_DELAYS_MS.length) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, TRANSIENT_RENAME_DELAYS_MS[attempt]));
    }
  }
}

async function writeFileAtomically(
  targetPath: string,
  content: Buffer,
  mode?: number
): Promise<void> {
  const dir = path.dirname(targetPath);
  const tempPath = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    const handle = await fs.open(tempPath, 'wx', mode ?? 0o666);
    try {
      await handle.writeFile(content);
      if (mode !== undefined) {
        await handle.chmod(mode).catch(() => undefined);
      }
      await handle.sync().catch(() => undefined);
    } finally {
      await handle.close().catch(() => undefined);
    }
    await renameWithRetry(tempPath, targetPath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function resolveSafeModelTargetPath(
  modelsDir: string,
  target: string,
  options?: ResolveModelTargetOptions
): string {
  if (options?.pathApi === undefined && options?.openspecDir !== undefined) {
    FileSystemUtils.assertPathWithinAllowingLinkedLeaf(options.openspecDir, modelsDir);
  }
  return resolvePersistentModelPath(modelsDir, target, options?.pathApi);
}

export async function planModelPromotion(
  changeDir: string,
  modelsDir: string,
  options?: PlanModelPromotionOptions
): Promise<ModelPromotionPlan> {
  const sourcePath = path.join(changeDir, MODEL_FILENAME);
  let sourceStat;
  try {
    sourceStat = await fs.lstat(sourcePath);
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) {
      return { kind: 'none' };
    }
    throw error;
  }

  FileSystemUtils.assertPathWithin(changeDir, sourcePath);
  const resolvedSourceStat = sourceStat.isSymbolicLink() ? await fs.stat(sourcePath) : sourceStat;
  if (!resolvedSourceStat.isFile()) {
    throw new Error(`Expected "${sourcePath}" to be a regular file.`);
  }

  const content = await fs.readFile(sourcePath);
  const parsed = parseStateMachineModel(content.toString('utf-8'), { filePath: sourcePath });
  const { metadata } = parsed.model;

  if (metadata.scope === 'persistent') {
    if (!metadata.target) {
      throw new Error(
        `Persistent model "${sourcePath}" is missing required "target=<kebab-id>" metadata.`
      );
    }

    const targetPath = resolveSafeModelTargetPath(modelsDir, metadata.target, {
      pathApi: options?.pathApi,
      openspecDir: options?.openspecDir,
    });

    let exists = false;
    if (options?.pathApi === undefined) {
      try {
        const targetStat = await fs.lstat(targetPath);
        if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
          throw new Error(`Refusing to overwrite non-regular file at ${targetPath}.`);
        }
        exists = true;
      } catch (error) {
        if (!isErrorCode(error, 'ENOENT')) {
          throw error;
        }
      }
    }

    const activePath = options?.pathApi ?? path;
    return {
      kind: 'persistent',
      sourcePath,
      target: metadata.target,
      targetPath,
      modelsDir: activePath.resolve(modelsDir),
      exists,
      content,
      sourceSha256: sha256Hex(content),
    };
  }

  if (metadata.target !== undefined && !isValidModelTarget(metadata.target)) {
    throw new Error(
      `Invalid model target "${metadata.target}" in "${sourcePath}": must be kebab-case without path separators or traversal segments.`
    );
  }

  return {
    kind: 'ephemeral',
    sourcePath,
    explicit: metadata.explicit,
  };
}

export function createModelPromotionTransaction(
  plan: Extract<ModelPromotionPlan, { kind: 'persistent' }>,
  options?: { openspecDir?: string }
): ModelPromotionTransaction {
  let applied = false;
  let snapshot: ModelPromotionSnapshot | undefined;

  return {
    plan,
    get applied() {
      return applied;
    },
    get snapshot() {
      return snapshot;
    },
    async apply(): Promise<ModelPromotionSnapshot> {
      if (applied && snapshot) {
        return snapshot;
      }

      const verifiedTarget = resolveSafeModelTargetPath(plan.modelsDir, plan.target, {
        openspecDir: options?.openspecDir,
      });
      if (verifiedTarget !== plan.targetPath) {
        throw new Error(
          `Persistent model target path changed unexpectedly: expected ${plan.targetPath}, got ${verifiedTarget}.`
        );
      }

      const currentSourceBytes = await fs.readFile(plan.sourcePath);
      if (sha256Hex(currentSourceBytes) !== plan.sourceSha256) {
        throw new Error(
          `Model file "${plan.sourcePath}" changed before archive could promote it.`
        );
      }

      let modelsDirExisted = true;
      try {
        await fs.lstat(plan.modelsDir);
        const resolvedModelsStat = await fs.stat(plan.modelsDir);
        if (!resolvedModelsStat.isDirectory()) {
          throw new Error(`Models path is not a directory: ${plan.modelsDir}`);
        }
      } catch (error) {
        if (isErrorCode(error, 'ENOENT')) {
          modelsDirExisted = false;
        } else {
          throw error;
        }
      }

      let existed = false;
      let previousContent: Buffer | undefined;
      let previousMode: number | undefined;
      if (modelsDirExisted) {
        try {
          const targetStat = await fs.lstat(plan.targetPath);
          if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
            throw new Error(`Refusing to overwrite non-regular file at ${plan.targetPath}.`);
          }
          existed = true;
          previousContent = await fs.readFile(plan.targetPath);
          previousMode = targetStat.mode & 0o7777;
        } catch (error) {
          if (!isErrorCode(error, 'ENOENT')) {
            throw error;
          }
        }
      }

      const createdModelsDir = !modelsDirExisted;
      if (createdModelsDir) {
        await fs.mkdir(plan.modelsDir, { recursive: true });
      }

      try {
        await writeFileAtomically(plan.targetPath, plan.content, previousMode);
      } catch (error) {
        if (createdModelsDir) {
          await fs.rmdir(plan.modelsDir).catch(() => undefined);
        }
        throw error;
      }

      snapshot = {
        targetPath: plan.targetPath,
        modelsDir: plan.modelsDir,
        existed,
        createdModelsDir,
        ...(previousContent !== undefined ? { previousContent } : {}),
        ...(previousMode !== undefined ? { previousMode } : {}),
        writtenContent: plan.content,
      };
      applied = true;
      return snapshot;
    },

    async rollback(): Promise<void> {
      if (!applied || !snapshot) {
        return;
      }

      const currentSnapshot = snapshot;
      let currentStat;
      try {
        currentStat = await fs.lstat(currentSnapshot.targetPath);
      } catch (error) {
        if (isErrorCode(error, 'ENOENT')) {
          if (currentSnapshot.existed && currentSnapshot.previousContent !== undefined) {
            await fs.mkdir(path.dirname(currentSnapshot.targetPath), { recursive: true });
            await writeFileAtomically(
              currentSnapshot.targetPath,
              currentSnapshot.previousContent,
              currentSnapshot.previousMode
            );
          } else if (currentSnapshot.createdModelsDir) {
            await fs.rmdir(currentSnapshot.modelsDir).catch(() => undefined);
          }
          applied = false;
          return;
        }
        throw error;
      }

      if (currentStat.isSymbolicLink() || !currentStat.isFile()) {
        throw new Error(
          `Model promotion rollback would overwrite a concurrent change at ${currentSnapshot.targetPath}.`
        );
      }

      const currentBytes = await fs.readFile(currentSnapshot.targetPath);
      if (
        currentSnapshot.existed &&
        currentSnapshot.previousContent !== undefined &&
        currentBytes.equals(currentSnapshot.previousContent)
      ) {
        applied = false;
        return;
      }

      if (!currentBytes.equals(currentSnapshot.writtenContent)) {
        throw new Error(
          `Model promotion rollback would overwrite a concurrent change at ${currentSnapshot.targetPath}.`
        );
      }

      if (currentSnapshot.existed && currentSnapshot.previousContent !== undefined) {
        await writeFileAtomically(
          currentSnapshot.targetPath,
          currentSnapshot.previousContent,
          currentSnapshot.previousMode
        );
      } else {
        await fs.rm(currentSnapshot.targetPath, { force: true });
        if (currentSnapshot.createdModelsDir) {
          await fs.rmdir(currentSnapshot.modelsDir).catch(() => undefined);
        }
      }

      applied = false;
    },
  };
}
