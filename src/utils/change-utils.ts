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
  /** Additional metadata to persist in the change's .openspec.yaml */
  metadata?: Partial<Pick<ChangeMetadata, 'goal' | 'affected_areas' | 'initiative'>>;
}

/**
 * Result of creating a change.
 */
export interface CreateChangeResult {
  /** The schema that was actually used (resolved from options, config, or default) */
  schema: string;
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
 * @param projectRoot - The root directory of the project (where `openspec/` lives)
 * @param name - The change name (must be valid kebab-case)
 * @param options - Optional settings for the change
 * @throws Error if the change name is invalid
 * @throws Error if the schema name is invalid
 * @throws Error if the change directory already exists
 *
 * @returns Result containing the resolved schema name
 *
 * @example
 * // Creates openspec/changes/add-auth/ with default schema
 * const result = await createChange('/path/to/project', 'add-auth')
 * console.log(result.schema) // 'spec-driven-org' or value from config
 *
 * @example
 * // Creates openspec/changes/add-auth/ with custom schema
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
  const changeDir = path.join(options.changesDir ?? path.join(projectRoot, resolvePlanningDir(), 'changes'), name);

  // Check if change already exists
  if (await FileSystemUtils.directoryExists(changeDir)) {
    throw new Error(`Change '${name}' already exists at ${changeDir}`);
  }

  const schema = resolveSchema(schemaName, projectRoot);
  const skipsSpecs = !schema.artifacts.some(artifact =>
    isSpecsArtifactPath(artifact.generates)
  );

  // Creating a change may scaffold or complete the root itself (an
  // implicit root, or a config-only/incomplete clone). Never leave a
  // half-root behind that doctor immediately calls unhealthy: ensure
  // specs/ and changes/archive/ exist, and write a config only when
  // none exists. The config records the PROJECT default schema, never
  // a one-change --schema override.
  const openspecDir = path.join(projectRoot, resolvePlanningDir());

  // Create the directory (including parent directories if needed)
  await FileSystemUtils.createDirectory(changeDir);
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

  // Write metadata file with schema and creation date
  writeChangeMetadata(changeDir, {
    schema: schemaName,
    created: formatLocalDate(),
    ...(skipsSpecs ? { skip_specs: true } : {}),
    ...options.metadata,
  }, projectRoot);

  return { schema: schemaName, changeDir };
}
