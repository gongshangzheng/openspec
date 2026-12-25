/**
 * New Change Command
 *
 * Creates a new change directory with optional description and schema in the
 * resolved OpenSpec root. `--store <id>` selects a registered store's root.
 */

import chalk from 'chalk';
import type { Ora } from 'ora';
import path from 'path';
import { createChange, validateChangeName } from '../../utils/change-utils.js';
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
import { buildCommand } from '../../cli/command-definitions/derive.js';
import { printJson, statusFromError, validateSchemaExists } from './shared.js';

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

export interface NewChangeOptions {
  description?: string;
  goal?: string;
  schema?: string;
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
  context?: string;
  root: RootOutput;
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
  console.log(`Next: ${withStoreFlag(root, `tspec status --change ${payload.change.id}`)}`);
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
            ...(options.description ? [`--description ${quoteFlagValue(options.description)}`] : []),
            ...(options.goal ? [`--goal ${quoteFlagValue(options.goal)}`] : []),
            ...(options.store ? [`--store ${quoteFlagValue(options.store)}`] : []),
          ],
        }),
        shape: {
          schema: resolvedSchema,
          artifacts: resolveSchema(resolvedSchema, projectRoot).artifacts.map((artifact) => artifact.id),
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

    const result = await createChange(projectRoot, name, {
      schema: resolvedSchema,
      defaultSchema: root.defaultSchema,
      changesDir: root.changesDir,
      metadata: {
        ...(options.goal ? { goal: options.goal } : {}),
      },
    });

    // If description provided, create README.md with description
    if (options.description) {
      const { promises: fs } = await import('fs');
      const readmePath = path.join(result.changeDir, 'README.md');
      await fs.writeFile(readmePath, `# ${name}\n\n${options.description}\n`, 'utf-8');
    }

    const context = options.json ? projectConfig?.context?.trim() : undefined;
    const payload: NewChangeOutput = {
      change: {
        id: name,
        path: result.changeDir,
        metadataPath: path.join(result.changeDir, '.openspec.yaml'),
        schema: result.schema,
      },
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
