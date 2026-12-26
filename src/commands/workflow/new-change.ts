/**
 * New Change Command
 *
 * Creates a new change directory with optional description and schema in the
 * resolved OpenSpec root. `--store <id>` selects a registered store's root.
 */

import chalk from 'chalk';
import type { Ora } from 'ora';
import path from 'path';
import { lstat, readFile, rm, stat } from 'node:fs/promises';
import { createChange, validateChangeName } from '../../utils/change-utils.js';
import { FileSystemUtils } from '../../utils/file-system.js';
import { formatChangeLocation } from '../../core/planning-home.js';
import {
  resolveRootForCommand,
  toPlanningHome,
  toRootOutput,
  withStoreFlag,
  type ResolvedOpenSpecRoot,
  type RootOutput,
  isStoreSelectedRoot,
} from '../../core/root-selection.js';
import { readProjectConfig } from '../../core/project-config.js';
import { resolveSchema } from '../../core/artifact-graph/index.js';
import { getSchemaDir } from '../../core/artifact-graph/resolver.js';
import { isGlobPattern, resolveArtifactOutputPath } from '../../core/artifact-graph/outputs.js';
import type { Artifact, SchemaYaml } from '../../core/artifact-graph/types.js';
import { buildCommand } from '../../cli/command-definitions/derive.js';
import { printJson, statusFromError, validateSchemaExists } from './shared.js';

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

export interface NewChangeOptions {
  description?: string;
  goal?: string;
  schema?: string;
  artifacts?: string;
  clarified?: boolean;
  store?: string;
  json?: boolean;
}

interface ClarificationRequiredOutput {
  status: 'clarification_required';
  prompt: string;
  instructions: string;
  create: string;
  shape: {
    schema: string;
    artifacts: string[];
  };
}

interface NewChangeOutput {
  change: {
    id: string;
    path: string;
    metadataPath: string;
    schema: string;
  };
  next: string;
  context?: string;
  root: RootOutput;
}

interface PlannedTemplate {
  outputPath: string;
  content: string;
}

function parseRequestedArtifacts(value: string | undefined): string[] {
  const requested = value === undefined
    ? ['proposal']
    : Array.from(new Set(value.split(',').map((artifactId) => artifactId.trim())));
  const valid = new Set(['proposal', 'specs', 'design', 'tasks']);
  const unknown = requested.find((artifactId) => !valid.has(artifactId));
  if (unknown !== undefined) {
    throw new Error(`Unknown artifact '${unknown}' in --artifacts. Valid artifact IDs: proposal, specs, design, tasks`);
  }
  return requested;
}

function resolveCreationOutputPath(
  changeDir: string,
  artifact: Artifact,
  fallbackName: string
): string {
  const generates = FileSystemUtils.toPosixPath(artifact.generates);
  if (!isGlobPattern(generates)) {
    return resolveArtifactOutputPath(changeDir, generates);
  }
  if (artifact.id !== 'specs') {
    throw new Error(`Artifact '${artifact.id}' uses glob output '${generates}', which is not supported by template generation`);
  }
  const generatesBase = path.posix.basename(generates);
  const fileName = isGlobPattern(generatesBase)
    ? path.posix.basename(FileSystemUtils.toPosixPath(artifact.template))
    : generatesBase;
  return resolveArtifactOutputPath(
    changeDir,
    path.join('specs', fallbackName, fileName)
  );
}

async function planCreationTemplates(
  schema: SchemaYaml,
  schemaDir: string,
  changeDir: string,
  changeName: string,
  requestedArtifacts: string[]
): Promise<PlannedTemplate[]> {
  const artifacts = new Map(schema.artifacts.map((artifact) => [artifact.id, artifact]));
  const templatesDir = path.join(schemaDir, 'templates');
  const planned: PlannedTemplate[] = [];
  for (const artifactId of requestedArtifacts) {
    const artifact = artifacts.get(artifactId);
    if (!artifact) {
      const available = schema.artifacts.map((entry) => entry.id).join(', ');
      throw new Error(`Unknown artifact '${artifactId}' for schema '${schema.name}'. Available artifacts: ${available}`);
    }

    const outputPath = resolveCreationOutputPath(changeDir, artifact, changeName);
    const templatePath = path.join(templatesDir, FileSystemUtils.toPosixPath(artifact.template));
    FileSystemUtils.assertPathWithin(templatesDir, templatePath);
    let outputExists = false;
    try {
      await lstat(outputPath);
      outputExists = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
    if (outputExists) {
      throw new Error(`Artifact '${artifact.id}' already exists at ${outputPath}`);
    }
    try {
      await stat(templatePath);
      const template = await readFile(templatePath, 'utf-8');
      planned.push({ outputPath, content: template });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`Template file '${artifact.template}' not found for artifact '${artifact.id}'`);
      }
      throw error;
    }
  }
  return planned;
}

// -----------------------------------------------------------------------------
// Command Implementation
// -----------------------------------------------------------------------------

function printCreatedChangeHuman(
  payload: NewChangeOutput,
  root: ResolvedOpenSpecRoot
): void {
  // A relative path is only honest when the root is where the user
  // stands; a distant ancestor root gets the absolute path.
  const location =
    !isStoreSelectedRoot(root) && root.path === process.cwd()
      ? formatChangeLocation(toPlanningHome(root), payload.change.id)
      : payload.change.path;
  console.log(`Created change '${payload.change.id}' at ${location}/`);
  console.log(`Schema: ${payload.change.schema}`);
  console.log(`Next: ${payload.next}`);
}

/**
 * An implicit root is the fallback taken when no `openspec/` directory was
 * found: creating a change there materializes OpenSpec in whatever directory
 * the caller happened to be in, which is how an agent ends up adopting a
 * project that never ran `tspec init` (#1645). The creation itself stays
 * zero-config; this only makes it visible.
 */
function printImplicitRootNotice(root: ResolvedOpenSpecRoot): void {
  if (root.source !== 'implicit') {
    return;
  }

  const openspecDir = path.dirname(root.changesDir);
  const relative = path.relative(process.cwd(), openspecDir);
  const location = relative && !relative.startsWith('..') ? relative : openspecDir;

  console.log();
  console.log(
    chalk.dim(`Note: no OpenSpec root was found here, so one was created at ${location}/.`)
  );
  console.log(
    chalk.dim(
      'Run `tspec init` to finish setting this project up, or delete that directory if you meant a different project.'
    )
  );
}

export async function newChangeCommand(name: string | undefined, options: NewChangeOptions): Promise<void> {
  let spinner: Ora | undefined;
  if (!options.json && options.clarified) {
    const { default: ora } = await import('ora');
    spinner = ora();
  }

  try {
    if (!name) {
      throw new Error('Missing required argument <name>');
    }

    const validation = validateChangeName(name);
    if (!validation.valid) {
      throw new Error(validation.error);
    }

    const root = await resolveRootForCommand(options, {
      json: options.json,
      failurePayload: { change: null },
    });
    if (!root) {
      return;
    }

    const projectRoot = root.path;

    // Validate schema if provided
    if (options.schema) {
      validateSchemaExists(options.schema, projectRoot);
    }

    // Resolve the schema once (--schema, then config, then the root default)
    // and hand it to createChange, so the progress line names the schema the
    // change gets and config warnings print only once. An empty --schema is
    // absent, matching createChange's `if (options.schema)`.
    const projectConfig = !options.schema || options.json ? readProjectConfig(projectRoot) : null;
    const resolvedSchema = options.schema || (projectConfig?.schema ?? root.defaultSchema);
    const requestedArtifacts = parseRequestedArtifacts(options.artifacts);
    const schema = resolveSchema(resolvedSchema, projectRoot);
    const availableArtifactIds = new Set(schema.artifacts.map((entry) => entry.id));
    const missingFromSchema = requestedArtifacts.find((artifactId) => !availableArtifactIds.has(artifactId));
    if (missingFromSchema !== undefined) {
      const available = schema.artifacts.map((entry) => entry.id).join(', ');
      throw new Error(`Unknown artifact '${missingFromSchema}' for schema '${schema.name}'. Available artifacts: ${available}`);
    }

    if (!options.clarified) {
      const quoteFlagValue = (value: string): string =>
        /[\s"'\\$`]/u.test(value) ? `'${value.replaceAll("'", "'\\''")}'` : value;
      const clarificationPayload: ClarificationRequiredOutput = {
        status: 'clarification_required',
        prompt: 'Confirm goal, scope/permissions, and acceptance criteria before creating.',
        instructions: 'tspec instructions clarify',
        create: buildCommand({
          path: ['change', 'new'],
          positionals: [name],
          flags: [
            '--clarified',
            ...(options.schema ? [`--schema ${quoteFlagValue(options.schema)}`] : []),
            ...(options.artifacts ? [`--artifacts ${quoteFlagValue(options.artifacts)}`] : []),
            ...(options.description ? [`--description ${quoteFlagValue(options.description)}`] : []),
            ...(options.goal ? [`--goal ${quoteFlagValue(options.goal)}`] : []),
            ...(options.store ? [`--store ${quoteFlagValue(options.store)}`] : []),
          ],
        }),
        shape: {
          schema: resolvedSchema,
          artifacts: requestedArtifacts,
        },
      };
      if (options.json) {
        printJson(clarificationPayload);
        return;
      }
      console.log(clarificationPayload.prompt);
      console.log(`Method: ${clarificationPayload.instructions}`);
      console.log(`Create: ${clarificationPayload.create}`);
      return;
    }

    if (spinner) {
      spinner.start(`Creating change '${name}' with schema '${resolvedSchema}'...`);
    }

    const schemaDir = getSchemaDir(resolvedSchema.replace(/\.ya?ml$/, ''), projectRoot);
    if (!schemaDir) {
      throw new Error(`Schema '${schema.name}' template directory could not be resolved`);
    }
    const plannedTemplates = await planCreationTemplates(
      schema,
      schemaDir,
      path.join(root.changesDir, name),
      name,
      requestedArtifacts
    );

    const result = await createChange(projectRoot, name, {
      schema: resolvedSchema,
      defaultSchema: root.defaultSchema,
      changesDir: root.changesDir,
      metadata: {
        ...(options.goal ? { goal: options.goal } : {}),
      },
    });

    try {
      for (const template of plannedTemplates) {
        await FileSystemUtils.writeFile(template.outputPath, template.content);
      }

      if (options.description) {
        const readmePath = path.join(result.changeDir, 'README.md');
        await FileSystemUtils.writeFile(readmePath, `# ${name}\n\n${options.description}\n`);
      }
    } catch (error) {
      await rm(result.changeDir, { recursive: true, force: true });
      throw error;
    }

    const context = options.json ? projectConfig?.context?.trim() : undefined;
    const payload: NewChangeOutput = {
      change: {
        id: name,
        path: result.changeDir,
        metadataPath: path.join(result.changeDir, '.tspec.yaml'),
        schema: result.schema,
      },
      next: withStoreFlag(root, `tspec change validate ${name} --strict`),
      ...(context ? { context } : {}),
      root: toRootOutput(root),
    };

    if (options.json) {
      printJson(payload);
      return;
    }

    spinner?.stop();
    printCreatedChangeHuman(payload, root);
    printImplicitRootNotice(root);
  } catch (error) {
    spinner?.stop();
    if (options.json) {
      printJson({
        change: null,
        status: [statusFromError(error)],
      });
      process.exitCode = 1;
      return;
    }
    throw error;
  }
}
