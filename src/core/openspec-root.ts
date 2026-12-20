import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { FileSystemUtils } from '../utils/file-system.js';
import { serializeConfig } from './config-prompts.js';
import { getDefaultSchema } from './global-config.js';
import {
  formatLegacyOpenSpecError,
  hasLegacyOpenSpecDir,
  resolvePlanningDir,
  resolvePlanningRootPath,
  TSPEC_DIR_NAME,
  type PlanningDirOverrideOptions,
} from './project-dir.js';
import {
  makeStoreDiagnostic,
  type StoreDiagnostic,
} from './store/errors.js';

export const OPENSPEC_ROOT_DIR = TSPEC_DIR_NAME;
export const OPENSPEC_CONFIG_YAML = `${TSPEC_DIR_NAME}/config.yaml`;
export const OPENSPEC_CONFIG_YML = `${TSPEC_DIR_NAME}/config.yml`;
export const OPENSPEC_SPECS_DIR = `${TSPEC_DIR_NAME}/specs`;
export const OPENSPEC_CHANGES_DIR = `${TSPEC_DIR_NAME}/changes`;
export const OPENSPEC_ARCHIVE_DIR = `${TSPEC_DIR_NAME}/changes/archive`;
export const DEFAULT_OPENSPEC_SCHEMA = 'spec-driven-org';
export const DIRECTORY_ANCHOR_FILE_NAME = '.gitkeep';

// Git cannot track empty directories, so setup anchors otherwise-empty
// conventional store directories for teammates who clone the repo later.
export const ANCHORED_OPENSPEC_DIRS = [OPENSPEC_SPECS_DIR, OPENSPEC_ARCHIVE_DIR] as const;

type PathKind = 'missing' | 'directory' | 'file' | 'other';

export interface CreatedPathLedgerEntry {
  relativePath: string;
  absolutePath: string;
  kind: 'directory' | 'file';
}

export interface OpenSpecRootInspection {
  present: boolean | null;
  config: {
    present: boolean | null;
    path?: string;
  };
  specs: {
    present: boolean | null;
  };
  changes: {
    present: boolean | null;
  };
  archive: {
    present: boolean | null;
  };
  healthy: boolean;
  diagnostics: StoreDiagnostic[];
}

export interface EnsureOpenSpecRootResult {
  inspection: OpenSpecRootInspection;
  createdArtifacts: string[];
  createdPaths: CreatedPathLedgerEntry[];
}

async function pathKind(targetPath: string): Promise<PathKind> {
  try {
    const stat = await fs.stat(targetPath);
    if (stat.isDirectory()) return 'directory';
    if (stat.isFile()) return 'file';
    return 'other';
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as NodeJS.ErrnoException).code === 'ENOENT'
    ) {
      return 'missing';
    }

    throw error;
  }
}

function relativeArtifact(relativePath: string, kind: CreatedPathLedgerEntry['kind']): string {
  const normalized = FileSystemUtils.toPosixPath(relativePath);
  return kind === 'directory' ? `${normalized}/` : normalized;
}

function unresolvedInspection(): OpenSpecRootInspection {
  return {
    present: null,
    config: { present: null },
    specs: { present: null },
    changes: { present: null },
    archive: { present: null },
    healthy: false,
    diagnostics: [],
  };
}

function missingDirectoryDiagnostic(
  code: string,
  message: string,
  target: string
): StoreDiagnostic {
  return makeStoreDiagnostic('error', code, message, { target });
}

type OptionalPlanningDirectoryKey = 'specs' | 'changes' | 'archive';

async function inspectOptionalPlanningDirectory(
  inspection: OpenSpecRootInspection,
  storeRoot: string,
  key: OptionalPlanningDirectoryKey,
  relativePath: string,
  notDirectoryCode: string,
  target: string
): Promise<PathKind> {
  const kind = await pathKind(path.join(storeRoot, relativePath));
  inspection[key] = { present: kind === 'directory' };
  if (kind === 'directory' || kind === 'missing') return kind;

  inspection.diagnostics.push(missingDirectoryDiagnostic(
    notDirectoryCode,
    `${relativePath}/ exists but is not a directory.`,
    target
  ));
  return kind;
}

export async function inspectOpenSpecRoot(
  storeRoot: string,
  options: PlanningDirOverrideOptions = {}
): Promise<OpenSpecRootInspection> {
  const planningDir = resolvePlanningDir(options);
  const planningRoot = resolvePlanningRootPath(storeRoot, { overrideDir: planningDir });
  const planningDisplayDir = FileSystemUtils.toPosixPath(planningDir);
  const configYamlRel = path.join(planningDir, 'config.yaml');
  const configYmlRel = path.join(planningDir, 'config.yml');
  const specsRel = path.join(planningDir, 'specs');
  const changesRel = path.join(planningDir, 'changes');
  const archiveRel = path.join(planningDir, 'changes', 'archive');
  const rootKind = await pathKind(storeRoot);
  const inspection = unresolvedInspection();

  if (rootKind === 'missing') {
    inspection.diagnostics.push(missingDirectoryDiagnostic(
      'openspec_store_root_missing',
      'Store root does not exist.',
      'store.root'
    ));
    return inspection;
  }

  if (rootKind !== 'directory') {
    inspection.diagnostics.push(missingDirectoryDiagnostic(
      'openspec_store_root_not_directory',
      'Store root is not a directory.',
      'store.root'
    ));
    return inspection;
  }

  const planningKind = await pathKind(planningRoot);
  inspection.present = planningKind === 'directory';

  if (planningKind === 'missing') {
    if (hasLegacyOpenSpecDir(storeRoot, planningDir)) {
      inspection.diagnostics.push(missingDirectoryDiagnostic(
        'legacy_openspec_dir',
        formatLegacyOpenSpecError(storeRoot, planningDir),
        'tspec.root'
      ));
    } else {
      inspection.diagnostics.push(missingDirectoryDiagnostic(
        'openspec_root_missing',
        `Missing ${planningDisplayDir}/ directory.`,
        'openspec.root'
      ));
    }
    return inspection;
  }

  if (planningKind !== 'directory') {
    inspection.diagnostics.push(missingDirectoryDiagnostic(
      'openspec_root_not_directory',
      `${planningDisplayDir}/ exists but is not a directory.`,
      'openspec.root'
    ));
    return inspection;
  }

  const configYamlKind = await pathKind(path.join(storeRoot, configYamlRel));
  const configYmlKind = await pathKind(path.join(storeRoot, configYmlRel));
  if (configYamlKind === 'file') {
    inspection.config = { present: true, path: FileSystemUtils.toPosixPath(configYamlRel) };
  } else if (configYmlKind === 'file') {
    inspection.config = { present: true, path: FileSystemUtils.toPosixPath(configYmlRel) };
  } else {
    inspection.config = { present: false };
    if (configYamlKind !== 'missing' || configYmlKind !== 'missing') {
      inspection.diagnostics.push(missingDirectoryDiagnostic(
        'openspec_config_not_file',
        'tspec config path exists but is not a file.',
        'openspec.config'
      ));
    } else {
      inspection.diagnostics.push(missingDirectoryDiagnostic(
        'openspec_config_missing',
        `Missing ${planningDisplayDir}/config.yaml or ${planningDisplayDir}/config.yml.`,
        'openspec.config'
      ));
    }
  }

  await inspectOptionalPlanningDirectory(
    inspection,
    storeRoot,
    'specs',
    specsRel,
    'openspec_specs_not_directory',
    'openspec.specs'
  );
  const changesKind = await inspectOptionalPlanningDirectory(
    inspection,
    storeRoot,
    'changes',
    changesRel,
    'openspec_changes_not_directory',
    'openspec.changes'
  );
  if (changesKind === 'directory') {
    await inspectOptionalPlanningDirectory(
      inspection,
      storeRoot,
      'archive',
      archiveRel,
      'openspec_archive_not_directory',
      'openspec.archive'
    );
  } else {
    inspection.archive = { present: false };
  }

  inspection.healthy =
    inspection.present === true &&
    inspection.config.present === true &&
    inspection.diagnostics.length === 0;

  return inspection;
}

async function ensureDirectory(
  storeRoot: string,
  relativePath: string,
  ledger: CreatedPathLedgerEntry[]
): Promise<void> {
  const absolutePath = path.join(storeRoot, relativePath);
  const kind = await pathKind(absolutePath);

  if (kind === 'directory') return;
  if (kind !== 'missing') {
    throw new Error(`${relativePath}/ exists but is not a directory.`);
  }

  await fs.mkdir(absolutePath, { recursive: true });
  ledger.push({
    relativePath: relativeArtifact(relativePath, 'directory'),
    absolutePath,
    kind: 'directory',
  });
}

async function ensureDefaultConfig(
  storeRoot: string,
  planningDir: string,
  ledger: CreatedPathLedgerEntry[]
): Promise<void> {
  const configYamlRel = path.join(planningDir, 'config.yaml');
  const configYmlRel = path.join(planningDir, 'config.yml');
  const configYamlPath = path.join(storeRoot, configYamlRel);
  const configYmlPath = path.join(storeRoot, configYmlRel);
  const yamlKind = await pathKind(configYamlPath);
  const ymlKind = await pathKind(configYmlPath);

  if (yamlKind === 'file' || ymlKind === 'file') return;
  if (yamlKind !== 'missing' || ymlKind !== 'missing') {
    throw new Error('tspec config path exists but is not a file.');
  }

  await FileSystemUtils.writeFile(
    configYamlPath,
    serializeConfig({ schema: getDefaultSchema() })
  );
  ledger.push({
    relativePath: relativeArtifact(configYamlRel, 'file'),
    absolutePath: configYamlPath,
    kind: 'file',
  });
}

export async function ensureDirectoryAnchor(
  storeRoot: string,
  relativeDir: string,
  ledger: CreatedPathLedgerEntry[] = []
): Promise<void> {
  const directory = path.join(storeRoot, relativeDir);
  if ((await fs.readdir(directory)).length > 0) return;

  const relativePath = `${relativeDir}/${DIRECTORY_ANCHOR_FILE_NAME}`;
  const absolutePath = path.join(directory, DIRECTORY_ANCHOR_FILE_NAME);
  try {
    // A file or symlink may appear after readdir. Never replace or follow it.
    await fs.writeFile(absolutePath, '', { encoding: 'utf-8', flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
    throw error;
  }
  ledger.push({
    relativePath: relativeArtifact(relativePath, 'file'),
    absolutePath,
    kind: 'file',
  });
}

export interface EnsureOpenSpecRootOptions extends PlanningDirOverrideOptions {
  anchorEmptyDirectories?: boolean;
}

export async function ensureOpenSpecRoot(
  storeRoot: string,
  options: EnsureOpenSpecRootOptions = {}
): Promise<EnsureOpenSpecRootResult> {
  const planningDir = resolvePlanningDir(
    options.overrideDir !== undefined ? { overrideDir: options.overrideDir } : {}
  );
  resolvePlanningRootPath(storeRoot, { overrideDir: planningDir });
  const specsRel = path.join(planningDir, 'specs');
  const changesRel = path.join(planningDir, 'changes');
  const archiveRel = path.join(planningDir, 'changes', 'archive');
  const ledger: CreatedPathLedgerEntry[] = [];
  const rootKind = await pathKind(storeRoot);

  if (rootKind === 'missing') {
    await fs.mkdir(storeRoot, { recursive: true });
  } else if (rootKind !== 'directory') {
    throw new Error('Store root is not a directory.');
  }

  await ensureDirectory(storeRoot, planningDir, ledger);
  await ensureDirectory(storeRoot, specsRel, ledger);
  await ensureDirectory(storeRoot, changesRel, ledger);
  await ensureDirectory(storeRoot, archiveRel, ledger);
  await ensureDefaultConfig(storeRoot, planningDir, ledger);

  if (options.anchorEmptyDirectories) {
    for (const relativeDir of [specsRel, archiveRel]) {
      await ensureDirectoryAnchor(storeRoot, relativeDir, ledger);
    }
  }

  return {
    inspection: await inspectOpenSpecRoot(storeRoot, { overrideDir: planningDir }),
    createdArtifacts: ledger.map((entry) => entry.relativePath),
    createdPaths: ledger,
  };
}

export async function rollbackCreatedPaths(entries: CreatedPathLedgerEntry[]): Promise<void> {
  for (const entry of [...entries].reverse()) {
    if (entry.kind === 'file') {
      await fs.rm(entry.absolutePath, { force: true }).catch(() => undefined);
    } else {
      await fs.rmdir(entry.absolutePath).catch(() => undefined);
    }
  }
}
