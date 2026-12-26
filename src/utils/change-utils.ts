import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'path';
import { FileSystemUtils } from './file-system.js';
import { METADATA_FILENAME, resolveSchemaForChange, writeChangeMetadata, validateSchemaName } from './change-metadata.js';
import { formatLocalDate } from './date.js';
import { readProjectConfig } from '../core/project-config.js';
import { isKebabId } from '../core/id.js';
import { resolveSchema } from '../core/artifact-graph/resolver.js';
import type { SchemaYaml } from '../core/artifact-graph/types.js';
import { isSpecsArtifactPath } from '../core/artifact-graph/outputs.js';
import type { ChangeMetadata } from '../core/change-metadata/index.js';
import { readChangeLifecycleMetadata } from '../core/change-metadata/lifecycle.js';
import {
  acquireFileLock,
  isNodeErrorCode,
  makeLockErrorFactory,
  releaseFileLock,
} from '../core/file-state.js';
import { getDefaultSchema } from '../core/global-config.js';
import { resolvePlanningDir } from '../core/project-dir.js';

export class MixedSchemaArtifactFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MixedSchemaArtifactFormatError';
  }
}

export function classifySchemaArtifactFormat(schema: SchemaYaml): 'markdown' | 'org' {
  const candidates = [
    ...schema.artifacts.map((artifact) => artifact.generates),
    ...(schema.apply?.tracks ? [schema.apply.tracks] : []),
  ];
  let hasOrg = false;
  let hasMarkdown = false;

  for (const candidate of candidates) {
    const normalized = candidate.trim().toLowerCase();
    if (normalized.endsWith('.org')) hasOrg = true;
    else if (normalized.endsWith('.md')) hasMarkdown = true;
  }

  if (hasOrg && hasMarkdown) {
    throw new MixedSchemaArtifactFormatError(
      `Schema '${schema.name}' mixes Markdown (.md) and Org (.org) artifact outputs, which is not supported.`
    );
  }

  return hasOrg ? 'org' : 'markdown';
}

export function resolveSchemaArtifactFormat(
  schemaName: string | undefined,
  projectRoot: string,
  schemaCache?: Map<string, SchemaYaml | null>
): 'markdown' | 'org' {
  const resolvedSchemaName = schemaName ?? getDefaultSchema();
  let schema: SchemaYaml | null;
  if (schemaCache?.has(resolvedSchemaName)) {
    schema = schemaCache.get(resolvedSchemaName) ?? null;
  } else {
    try {
      schema = resolveSchema(resolvedSchemaName, projectRoot);
      schemaCache?.set(resolvedSchemaName, schema);
    } catch {
      schemaCache?.set(resolvedSchemaName, null);
      return 'markdown';
    }
  }
  if (!schema) {
    return 'markdown';
  }
  return classifySchemaArtifactFormat(schema);
}

export function mainSpecFormat(projectRoot: string): 'markdown' | 'org' {
  return resolveSchemaArtifactFormat(readProjectConfig(projectRoot)?.schema, projectRoot);
}

export function changeArtifactFormat(projectRoot: string, changeDir: string): 'markdown' | 'org' {
  // A linked change directory is its own trust root, like its proposal.
  FileSystemUtils.assertPathWithin(changeDir, path.join(changeDir, METADATA_FILENAME));
  return resolveSchemaArtifactFormat(resolveSchemaForChange(changeDir, undefined, projectRoot), projectRoot);
}

export function specFilenameFor(format: 'markdown' | 'org'): 'spec.md' | 'spec.org' {
  return format === 'org' ? 'spec.org' : 'spec.md';
}

/**
 * Options for creating a change.
 */
export interface CreateChangeOptions {
  /** The workflow schema to use (default: `getDefaultSchema()`, i.e. `'spec-driven-org'`) */
  schema?: string;
  /** Default schema to use when no explicit schema or project config is present */
  defaultSchema?: string;
  /** Directory that should contain the change directories */
  changesDir?: string;
  /** Additional metadata to persist in the change's .tspec.yaml */
  metadata?: Partial<Pick<ChangeMetadata, 'goal' | 'skip_specs' | 'quick'>>;
}

/**
 * Result of creating a change.
 */
export interface CreateChangeResult {
  /** The schema that was actually used (resolved from options, config, or default) */
  schema: string;
  /** Tool-generated UUID written to `.tspec.yaml` */
  id: string;
  /** Unique kebab-case slug written to `.tspec.yaml` */
  slug: string;
  /** Initial lifecycle state written to `.tspec.yaml` */
  state: 'planning';
  /** Absolute path to the created change directory */
  changeDir: string;
}

/**
 * Result of validating a change name.
 */
export interface ValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Validates that a change name follows kebab-case conventions.
 *
 * Uses OpenSpec's shared kebab-id grammar (the same one store ids and change
 * metadata ids use), so a change name may:
 * - Start with a lowercase letter or a digit
 * - Contain only lowercase letters, numbers, and hyphens
 * - Not start or end with a hyphen
 * - Not contain consecutive hyphens
 *
 * A leading digit is allowed so ordering conventions like `100-add-feature` or
 * `00001-add-auth` work; archive already treats such prefixes as a supported
 * convention (see ARCHIVE_DATE_PREFIX_PATTERN).
 *
 * @param name - The change name to validate
 * @returns Validation result with `valid: true` or `valid: false` with an error message
 *
 * @example
 * validateChangeName('add-auth') // { valid: true }
 * validateChangeName('100-add-feature') // { valid: true }
 * validateChangeName('Add-Auth') // { valid: false, error: '...' }
 */
export function validateChangeName(name: string): ValidationResult {
  if (!name) {
    return { valid: false, error: 'Change name cannot be empty' };
  }

  // Filesystem directory components cap at 255 bytes and archive prepends a
  // date prefix; bounding here turns the failure into a validation message
  // instead of a raw ENAMETOOLONG from mkdir.
  if (name.length > 200) {
    return { valid: false, error: 'Change name is too long (200 characters max)' };
  }

  if (!isKebabId(name)) {
    // Provide specific error messages for common mistakes
    if (/[A-Z]/.test(name)) {
      return { valid: false, error: 'Change name must be lowercase (use kebab-case)' };
    }
    if (/\s/.test(name)) {
      return { valid: false, error: 'Change name cannot contain spaces (use hyphens instead)' };
    }
    if (/_/.test(name)) {
      return { valid: false, error: 'Change name cannot contain underscores (use hyphens instead)' };
    }
    if (name.startsWith('-')) {
      return { valid: false, error: 'Change name cannot start with a hyphen' };
    }
    if (name.endsWith('-')) {
      return { valid: false, error: 'Change name cannot end with a hyphen' };
    }
    if (/--/.test(name)) {
      return { valid: false, error: 'Change name cannot contain consecutive hyphens' };
    }
    if (/[^a-z0-9-]/.test(name)) {
      return { valid: false, error: 'Change name can only contain lowercase letters, numbers, and hyphens' };
    }

    return { valid: false, error: 'Change name must follow kebab-case convention (e.g., add-auth, refactor-db)' };
  }

  return { valid: true };
}

/**
 * Creates a new change directory with metadata file.
 *
 * @param projectRoot - The root directory of the project (where `tspec/` lives)
 * @param name - The change name (must be valid kebab-case)
 * @param options - Optional settings for the change
 * @throws Error if the change name is invalid
 * @throws Error if the schema name is invalid
 * @throws Error if the change directory already exists
 *
 * @returns Result containing the resolved schema name
 *
 * @example
 * // Creates tspec/changes/add-auth/ with default schema
 * const result = await createChange('/path/to/project', 'add-auth')
 * console.log(result.schema) // 'spec-driven-org' or value from config
 *
 * @example
 * // Creates tspec/changes/add-auth/ with custom schema
 * const result = await createChange('/path/to/project', 'add-auth', { schema: 'my-workflow' })
 * console.log(result.schema) // 'my-workflow'
 */
export async function createChange(
  projectRoot: string,
  name: string,
  options: CreateChangeOptions = {}
): Promise<CreateChangeResult> {
  // Validate the name first
  const validation = validateChangeName(name);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const defaultSchema = options.defaultSchema ?? getDefaultSchema();

  // Determine schema: explicit option → project config → supplied default
  let schemaName: string;
  if (options.schema) {
    schemaName = options.schema;
  } else {
    // Try to read from project config
    try {
      const config = readProjectConfig(projectRoot);
      schemaName = config?.schema ?? defaultSchema;
    } catch {
      // If config read fails, use default
      schemaName = defaultSchema;
    }
  }

  // Validate the resolved schema
  validateSchemaName(schemaName, projectRoot);

  // Build the change directory path
  const changesDir = options.changesDir ?? path.join(projectRoot, resolvePlanningDir(), 'changes');
  const changeDir = path.join(changesDir, name);
  const schema = resolveSchema(schemaName, projectRoot);
  const skipsSpecs = !schema.artifacts.some(artifact =>
    isSpecsArtifactPath(artifact.generates)
  );
  const lockPath = path.join(changesDir, '.create.lock');
  const lock = await acquireFileLock({
    lockPath,
    errorFor: makeLockErrorFactory({
      createSubject: 'the change creation lock file',
      busyMessage: 'Another change creation is already in progress.',
      code: 'change_create_lock',
      target: changesDir,
    }),
  });

  let createdChangeDir = false;
  try {
    if (await FileSystemUtils.directoryExists(changeDir)) {
      throw new Error(`Change '${name}' already exists at ${changeDir}`);
    }
    const archiveDir = path.join(changesDir, 'archive');
    for (const parent of [changesDir, archiveDir]) {
      const entries = await fs.readdir(parent, { withFileTypes: true }).catch((error: unknown) => {
        if (isNodeErrorCode(error, 'ENOENT')) return [];
        throw error;
      });
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        if (parent === changesDir && entry.name === 'archive') continue;
        const entryDir = path.join(parent, entry.name);
        const status = readChangeLifecycleMetadata(entryDir);
        if (status.kind === 'valid' && status.metadata.slug === name) {
          throw new Error(`Change slug '${name}' is already in use at ${entryDir}`);
        }
      }
    }

    // Creating a change may scaffold or complete the root itself (an
    // implicit root, or a config-only/incomplete clone). Never leave a
    // half-root behind that doctor immediately calls unhealthy: ensure
    // specs/ and changes/archive/ exist, and write a config only when
    // none exists. The config records the PROJECT default schema, never
    // a one-change --schema override.
    const openspecDir = path.join(projectRoot, resolvePlanningDir());

    await FileSystemUtils.createDirectory(changesDir);
    try {
      await fs.mkdir(changeDir);
    } catch (error) {
      if (isNodeErrorCode(error, 'EEXIST')) {
        throw new Error(`Change '${name}' already exists at ${changeDir}`);
      }
      throw error;
    }
    createdChangeDir = true;

    await FileSystemUtils.createDirectory(path.join(openspecDir, 'specs'));
    await FileSystemUtils.createDirectory(path.join(openspecDir, 'changes', 'archive'));
    const configPath = path.join(openspecDir, 'config.yaml');
    const configYmlPath = path.join(openspecDir, 'config.yml');
    if (
      !(await FileSystemUtils.fileExists(configPath)) &&
      !(await FileSystemUtils.fileExists(configYmlPath))
    ) {
      await FileSystemUtils.writeFile(configPath, `schema: ${defaultSchema}\n`);
    }

    const id = randomUUID();
    writeChangeMetadata(changeDir, {
      schema: schemaName,
      id,
      slug: name,
      state: 'planning',
      created: formatLocalDate(),
      ...(skipsSpecs ? { skip_specs: true } : {}),
      ...options.metadata,
    }, projectRoot);

    return { schema: schemaName, id, slug: name, state: 'planning', changeDir };
  } catch (error) {
    if (createdChangeDir) {
      await fs.rm(changeDir, { recursive: true, force: true }).catch(() => undefined);
    }
    throw error;
  } finally {
    await releaseFileLock(lock, lockPath);
  }
}
