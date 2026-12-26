/**
 * Instructions Command
 *
 * Generates enriched instructions for creating artifacts or applying tasks.
 * Includes both artifact instructions and apply instructions.
 */

import type { Ora } from 'ora';
import path from 'path';
import * as fs from 'fs';
import {
  formatChangeStatus,
  loadChangeContext,
  generateInstructions,
  resolveSchema,
  resolveArtifactOutputs,
  resolveResearchGuidance,
  type ArtifactInstructions,
} from '../../core/artifact-graph/index.js';
import { readChangeDecisions } from '../../core/change-decisions.js';
import { resolveNextStep, type PendingDecision } from '../../core/change-status-policy.js';
import { isSpecsArtifactPath } from '../../core/artifact-graph/outputs.js';
import { findUnreadDeltaFiles } from '../../utils/spec-discovery.js';
import { resolveSchemaArtifactFormat } from '../../utils/change-utils.js';
import {
  getChangeDir,
  resolveCurrentPlanningHomeSync,
  type PlanningHome,
} from '../../core/planning-home.js';
import {
  isStoreSelectedRoot,
  resolveRootForCommand,
  withStoreFlag,
  toPlanningHome,
  toRootOutput,
  type ResolvedOpenSpecRoot,
  type RootOutput,
} from '../../core/root-selection.js';
import {
  assembleReferenceIndex,
  escapeEnvelopeAttribute,
  escapeEnvelopeTags,
  renderReferencedStoresBlock,
  renderReferencedStoresSection,
  sanitizeInline,
  type ReferenceIndexEntry,
} from '../../core/references.js';
import { readRegistrySnapshot } from '../../core/store/registry.js';
import {
  loadOperationInputs,
  readProjectConfig,
  type ProjectConfig,
} from '../../core/project-config.js';
import {
  formatResearchEntityDefinitions,
  formatReferenceDiagnostic,
} from '../../core/research/research-guidance.js';
import {
  validateChangeExists,
  validateSchemaExists,
  type TaskItem,
  type ApplyInstructions,
  type ArchiveInstructions,
} from './shared.js';
import { parseLocatedTaskLines, readOrgTaskProgress, type ParsedTask } from '../../utils/task-progress.js';
import { describeOrgTaskNext } from '../task.js';
import {
  getRoleContract,
  renderRoleContractText,
  resolveWorkflowRole,
} from './role-contract.js';
import { METADATA_FILENAME } from '../../utils/change-metadata.js';

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

export interface InstructionsOptions {
  change?: string;
  schema?: string;
  store?: string;
  json?: boolean;
  detail?: string;
  rootOutput?: RootOutput;
  /** Explicit execution role; validated on every surface, applied on `apply`. */
  role?: string;
}

export interface ApplyInstructionsOptions {
  change?: string;
  schema?: string;
  store?: string;
  json?: boolean;
  detail?: string;
  /** Explicit execution role; `solo` when omitted. Validated against the enum. */
  role?: string;
}

export type ArchiveInstructionsOptions = ApplyInstructionsOptions;

const ARTIFACT_DETAIL_KEYS = [
  'description',
  'instruction',
  'syntaxHint',
  'context',
  'rules',
  'template',
  'dependencies',
  'unlocks',
  'references',
  'outputPath',
  'resolvedOutputPath',
  'existingOutputPaths',
  'planningHome',
  'optional',
  'skipped',
  'warning',
  'warnings',
  'research',
] as const;

const APPLY_DETAIL_KEYS = [
  'instruction',
  'tasks',
  'contextFiles',
  'progress',
  'next',
  'state',
  'orgTaskPath',
  'taskTrackingConfigured',
  'unavailableTrackingFiles',
  'missingArtifacts',
  'missingPrerequisites',
  'warnings',
  'research',
  'researchBlocker',
  'references',
  'context',
  'operationGuidance',
  'role',
  'roleContract',
] as const;

const ARCHIVE_DETAIL_KEYS = ['context', 'operationGuidance', 'next'] as const;

function detailValue(
  source: Record<string, unknown>,
  key: string,
  keys: readonly string[],
  surface: string
): unknown {
  if (!keys.includes(key)) {
    throw new Error(`Unknown ${surface} detail key '${key}'. Available keys: ${keys.join(', ')}`);
  }
  return source[key];
}

function detailCommand(
  root: ResolvedOpenSpecRoot,
  args: string[],
  keyPlaceholder = '<key>'
): string {
  return withStoreFlag(root, `tspec instructions ${args.join(' ')} --detail ${keyPlaceholder}`);
}

// -----------------------------------------------------------------------------
// Artifact Instructions Command
// -----------------------------------------------------------------------------

/**
 * Reads the resolved root's config once, assembles the referenced-store
 * index when references are declared, and resolves the config path for
 * fix text. Shared by both instruction surfaces.
 */
async function loadRootConfigContext(root: ResolvedOpenSpecRoot): Promise<{
  projectConfig: ProjectConfig | null;
  references: ReferenceIndexEntry[] | undefined;
}> {
  // readProjectConfig never throws: missing/unparseable configs are null.
  const projectConfig = readProjectConfig(root.path);

  // One registry read serves every relationship consumer in this
  // output so it never carries a torn snapshot.
  const snapshot = await readRegistrySnapshot();
  const registryEntries = snapshot.entries;

  const declared = projectConfig?.references ?? [];
  const index =
    declared.length > 0
      ? await assembleReferenceIndex({ references: declared, resolvedRoot: root, registryEntries })
      : [];

  // Omitted, not empty: an index emptied by self-reference omission must
  // look identical to an undeclared one in JSON.
  return {
    projectConfig,
    references: index.length > 0 ? index : undefined,
  };
}

export async function instructionsCommand(
  artifactId: string | undefined,
  options: InstructionsOptions
): Promise<void> {
  // An unknown role is rejected here too: the option is part of this command's
  // surface, so a typo must not silently draft an artifact for `solo`.
  if (options.role !== undefined) {
    resolveWorkflowRole(options.role);
  }

  // Resolve (and banner) before the spinner starts so stderr stays readable.
  const root = await resolveRootForCommand(options, { json: options.json });
  if (!root) {
    return;
  }

  let spinner: Ora | undefined;
  if (!options.json) {
    const { default: ora } = await import('ora');
    spinner = ora('Generating instructions...').start();
  }

  try {
    const planningHome = toPlanningHome(root);
    const projectRoot = root.path;
    const changeName = await validateChangeExists(
      options.change,
      projectRoot,
      root.changesDir,
      { newChangeHint: withStoreFlag(root, 'tspec change new <name>') }
    );

    // Validate schema if explicitly provided
    if (options.schema) {
      validateSchemaExists(options.schema, projectRoot);
    }

    const { projectConfig, references } = await loadRootConfigContext(root);

    // loadChangeContext will auto-detect schema from metadata if not provided
    const context = loadChangeContext(projectRoot, changeName, options.schema, {
      changeDir: getChangeDir(planningHome, changeName),
      planningHome,
      projectConfig,
    });
    const storeId = isStoreSelectedRoot(root) ? root.storeId : undefined;
    const status = formatChangeStatus(context, storeId ? { storeId } : {});

    if (context.pendingDecision) {
      spinner?.stop();
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              changeName,
              ...(artifactId ? { artifactId } : {}),
              schemaName: context.schemaName,
              changeDir: context.changeDir,
              suspended: true,
              pendingDecision: context.pendingDecision,
              ...(status.next ? { next: status.next, nextSteps: status.nextSteps } : {}),
              root: toRootOutput(root),
            },
            null,
            2
          )
        );
        return;
      }
      console.log('<warning>');
      console.log(`Change "${escapeEnvelopeTags(changeName)}" is suspended on a pending decision.`);
      console.log('</warning>');
      if (status.next) {
        console.log(`Next: ${status.next}`);
      }
      return;
    }

    if (context.researchBlocker) {
      spinner?.stop();
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              changeName,
              ...(artifactId ? { artifactId } : {}),
              schemaName: context.schemaName,
              changeDir: context.changeDir,
              blocked: true,
              researchBlocker: context.researchBlocker,
              ...(status.next ? { next: status.next, nextSteps: status.nextSteps } : {}),
              root: toRootOutput(root),
            },
            null,
            2
          )
        );
        return;
      }
      console.log('<warning>');
      console.log(
        `Change "${escapeEnvelopeTags(changeName)}" is blocked pending Research reverification.`
      );
      console.log('</warning>');
      if (status.next) {
        console.log(`Next: ${status.next}`);
      }
      return;
    }

    if (!artifactId) {
      spinner?.stop();
      const validIds = context.graph.getAllArtifacts().map((a) => a.id);
      throw new Error(
        `Missing required argument <artifact>. Valid artifacts:\n  ${validIds.join('\n  ')}`
      );
    }

    const artifact = context.graph.getArtifact(artifactId);

    if (!artifact) {
      spinner?.stop();
      const validIds = context.graph.getAllArtifacts().map((a) => a.id);
      throw new Error(
        `Artifact '${artifactId}' not found in schema '${context.schemaName}'. Valid artifacts:\n  ${validIds.join('\n  ')}`
      );
    }

    const instructions = generateInstructions(context, artifactId, projectRoot, {
      projectConfig,
      references,
    });
    const isBlocked = instructions.dependencies.some((d) => !d.done);
    const detailKeys = ARTIFACT_DETAIL_KEYS.filter((key) => instructions[key] !== undefined);

    if (options.detail !== undefined) {
      const value = detailValue(
        instructions as unknown as Record<string, unknown>,
        options.detail,
        detailKeys,
        'artifact'
      );
      spinner?.stop();
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              changeName,
              artifactId,
              schemaName: context.schemaName,
              detail: { key: options.detail, value },
              root: toRootOutput(root),
            },
            null,
            2
          )
        );
        return;
      }
      if (typeof value === 'string') {
        console.log(value);
      } else {
        console.log(JSON.stringify(value, null, 2));
      }
      return;
    }

    const detailPath = detailCommand(root, [artifactId, '--change', changeName, '--json']);
    const hint = `Run "${detailPath}" with one key from: ${detailKeys.join(', ')}.`;
    spinner?.stop();
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            changeName,
            artifactId,
            schemaName: context.schemaName,
            source: instructions.changeDir,
            hint,
            details: detailKeys,
            detailPath,
            ...(status.next ? { next: status.next } : {}),
            ...(isBlocked ? { warnings: ['This artifact has unmet dependencies.'] } : {}),
            ...(instructions.dependencies.length > 0 ? { dependencies: instructions.dependencies } : {}),
            root: toRootOutput(root),
          },
          null,
          2
        )
      );
      return;
    }
    console.log(hint);
  } catch (error) {
    spinner?.stop();
    throw error;
  }
}

export function printInstructionsText(instructions: ArtifactInstructions, isBlocked: boolean): void {
  const {
    artifactId,
    changeName,
    schemaName,
    changeDir,
    resolvedOutputPath,
    description,
    instruction,
    context,
    rules,
    template,
    dependencies,
    unlocks,
    research,
  } = instructions;

  // Opening tag. The change name is a directory name read from disk, and the
  // read path rejects only separators and NUL - a quote in it would otherwise
  // close the attribute and forge siblings on this tag.
  console.log(
    `<artifact id="${escapeEnvelopeAttribute(artifactId)}"` +
      ` change="${escapeEnvelopeAttribute(changeName)}"` +
      ` schema="${escapeEnvelopeAttribute(schemaName)}">`
  );
  console.log();

  if (instructions.warnings) {
    for (const warning of instructions.warnings) {
      console.log('<warning>');
      console.log(escapeEnvelopeTags(warning));
      console.log('</warning>');
      console.log();
    }
  }

  // Research-only block: emitted only when tspec/config.yaml sets
  // research.enabled. An ordinary project's output never contains it.
  printResearchInstructions(research);

  // Artifacts skipped via skip_specs get no creation directive: emitting the
  // task/template anyway would prompt an agent to write spec files that
  // validate then rejects as conflicting with the marker.
  if (instructions.skipped) {
    console.log('<warning>');
    console.log(instructions.warning ?? 'This artifact is skipped (skip_specs is set in .tspec.yaml).');
    console.log('</warning>');
    console.log();
    console.log('</artifact>');
    return;
  }

  // Warning for blocked artifacts
  if (isBlocked) {
    const missing = dependencies.filter((d) => !d.done).map((d) => d.id);
    console.log('<warning>');
    console.log('This artifact has unmet dependencies. Complete them first or proceed with caution.');
    console.log(`Missing: ${missing.join(', ')}`);
    console.log('</warning>');
    console.log();
  }

  // Task directive
  console.log('<task>');
  console.log(
    `Create the ${escapeEnvelopeTags(artifactId)} artifact for change "${escapeEnvelopeTags(changeName)}".`
  );
  console.log(escapeEnvelopeTags(description));
  console.log('</task>');
  console.log();

  // Org syntax card (AI constraint - only Org schema .org artifacts carry one)
  if (instructions.syntaxHint) {
    console.log('<syntax_hint>');
    console.log('<!-- Authoring rules for this .org artifact. Do NOT include this in your output. -->');
    console.log(escapeEnvelopeTags(instructions.syntaxHint));
    console.log('</syntax_hint>');
    console.log();
  }

  // Project context (AI constraint - do not include in output)
  if (context) {
    console.log('<project_context>');
    console.log('<!-- This is background information for you. Do NOT include this in your output. -->');
    console.log(escapeEnvelopeTags(context));
    console.log('</project_context>');
    console.log();
  }

  // Referenced-store index (read-only upstream context)
  if (instructions.references && instructions.references.length > 0) {
    console.log(renderReferencedStoresBlock(instructions.references));
    console.log();
  }

  // Rules (AI constraint - do not include in output)
  if (rules && rules.length > 0) {
    console.log('<rules>');
    console.log('<!-- These are constraints for you to follow. Do NOT include this in your output. -->');
    for (const rule of rules) {
      // Flattened so a newline cannot forge a sibling bullet, but never
      // truncated: these are instructions an agent has to follow in full.
      console.log(`- ${escapeEnvelopeTags(sanitizeInline(rule, Infinity))}`);
    }
    console.log('</rules>');
    console.log();
  }

  // Dependencies (files to read for context)
  if (dependencies.length > 0) {
    console.log('<dependencies>');
    console.log('Read the current contents of these files before creating this artifact (re-read them from disk even if you saw them earlier - they may have been edited):');
    console.log();
    for (const dep of dependencies) {
      // A dependency satisfied via skip_specs has no files by design: telling
      // the agent to read them (or calling them "done") would send it hunting
      // for spec files that must not exist.
      if (dep.skipped) {
        console.log(`<dependency id="${dep.id}" status="skipped">`);
        console.log(`  <description>Skipped: the change declares skip_specs, so this artifact has no files to read.</description>`);
        console.log('</dependency>');
        continue;
      }
      const status = dep.done ? 'done' : 'missing';
      const fullPath = path.join(changeDir, dep.path);
      console.log(`<dependency id="${dep.id}" status="${status}">`);
      console.log(`  <path>${fullPath}</path>`);
      console.log(`  <description>${escapeEnvelopeTags(dep.description)}</description>`);
      console.log('</dependency>');
    }
    console.log('</dependencies>');
    console.log();
  }

  // Output location
  console.log('<output>');
  console.log(`Write to: ${resolvedOutputPath}`);
  console.log('</output>');
  console.log();

  // Instruction (guidance)
  if (instruction) {
    console.log('<instruction>');
    console.log(escapeEnvelopeTags(instruction.trim()));
    console.log('</instruction>');
    console.log();
  }

  // Template
  console.log('<template>');
  console.log('<!-- Use this as the structure for your output file. Fill in the sections. -->');
  // Copied verbatim into the artifact file, so its `<!-- ... -->` comments and
  // `<placeholder>` markers must survive - only the envelope's own closing
  // tags are neutralized.
  console.log(escapeEnvelopeTags(template.trim()));
  console.log('</template>');
  console.log();

  // Success criteria placeholder
  console.log('<success_criteria>');
  console.log('<!-- To be defined in schema validation rules -->');
  console.log('</success_criteria>');
  console.log();

  // Unlocks
  if (unlocks.length > 0) {
    console.log('<unlocks>');
    console.log(`Completing this artifact enables: ${unlocks.join(', ')}`);
    console.log('</unlocks>');
    console.log();
  }

  // Closing tag
  console.log('</artifact>');
}

// -----------------------------------------------------------------------------
// Apply Instructions Command
// -----------------------------------------------------------------------------

interface LocatedTask extends ParsedTask {
  sourcePath: string;
  line: number;
}

/** Adds one-based source locations to parsed tasks without changing task parsing. */
function parseLocatedTasks(content: string, sourcePath: string): LocatedTask[] {
  return parseLocatedTaskLines(content).map((task) => ({ ...task, sourcePath }));
}

/**
 * Turns parsed task lines into the listed task items.
 *
 * A checkbox with no text after it is left out of the list: this is work for an
 * agent to act on and tick off, and a bare `- [ ]` gives it nothing to match.
 * It still counts toward progress, which is taken from every parsed line, so
 * this list can be shorter than the totals beside it but never disagrees with
 * `tspec change list` or archive about how much work is left. An empty list is also
 * what puts apply in its "nothing to work on" state, so a file of nothing but
 * text-less checkboxes asks to be rewritten instead of being called done.
 */
function toTaskItems(parsed: LocatedTask[]): TaskItem[] {
  const tasks: TaskItem[] = [];

  for (const task of parsed) {
    if (task.description.length === 0) continue;
    tasks.push({
      id: `${tasks.length + 1}`,
      description: task.description,
      done: task.done,
      sourcePath: task.sourcePath,
      line: task.line,
    });
  }

  return tasks;
}

/**
 * The command that builds one artifact.
 *
 * Every earlier remedy here named the `openspec-continue-change` skill, which
 * the `core` profile never installs - the advice was a dead end for the default
 * install. The CLI verb exists on every profile and is what the skill runs.
 */
function describeArtifactRemedy(
  changeName: string,
  artifactId?: string,
  options: { many?: boolean } = {}
): string {
  const target = artifactId ?? '<artifact>';
  const verb = options.many ? 'Create each with' : 'Create it with';
  return (
    `${verb} \`tspec instructions ${target} --change ${changeName}\`` +
    ` (\`tspec status --change ${changeName}\` shows what is left).`
  );
}

/**
 * Finds the artifact a schema path is generated by, so a remedy can name it.
 */
function findArtifactIdFor(
  schema: { artifacts: { id: string; generates: string }[] },
  generates: string
): string | undefined {
  return schema.artifacts.find((artifact) => artifact.generates === generates)?.id;
}

/**
 * Everything still to build before apply can run, in build order.
 *
 * Apply blocks on the schema's `apply.requires` alone, so its own list stops at
 * the first hop: a change with only a proposal is told "Missing artifacts:
 * tasks" while the specs `tasks` depends on are missing too. An agent that
 * takes that literally writes the tracking file straight from the proposal and
 * skips the artifacts in between - the failure reported in #834 and #869.
 * Walking `requires` names the whole chain, the same set and order
 * `tspec status` already prints, without changing what apply blocks on.
 */
function collectMissingPrerequisites(input: {
  requiredArtifactIds: string[];
  schema: { artifacts: { id: string; requires: string[] }[] };
  buildOrder: string[];
  completed: Set<string>;
}): string[] {
  const { requiredArtifactIds, schema, buildOrder, completed } = input;
  const byId = new Map(schema.artifacts.map((artifact) => [artifact.id, artifact]));
  const missing = new Set<string>();
  const queue = [...requiredArtifactIds];
  const seen = new Set<string>(queue);

  while (queue.length > 0) {
    const id = queue.shift() as string;
    const artifact = byId.get(id);
    if (!artifact) continue;
    if (!completed.has(id)) missing.add(id);
    for (const dependency of artifact.requires) {
      if (seen.has(dependency)) continue;
      seen.add(dependency);
      queue.push(dependency);
    }
  }

  const order = new Map(buildOrder.map((id, index) => [id, index]));
  return [...missing].sort(
    (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)
  );
}

/**
 * Warnings apply reports alongside its instruction.
 *
 * Apply gates on the schema's `apply.requires` only, so a change whose tasks
 * file was written ahead of its specs reads as ready even though no delta spec
 * exists - the state `tspec change validate` rejects. Blocking here would be a
 * policy change; naming the gap is not, and it is what keeps apply from being
 * the one surface that green-lights a change every other surface flags.
 *
 * Only reported once apply is past its own gate: for a change that has not
 * reached tasks yet, the missing specs are the next step rather than a warning.
 * Schemas that declare no spec-producing artifact carry `skip_specs` from
 * creation, so this never fires on them.
 *
 * A delta file the merge path never reads (specs/<capability>.md, a note
 * beside spec.md) still satisfies the specs glob, so it reads as written here
 * while validate rejects it and archive would drop it. Each one is named.
 */
async function collectApplyWarnings(input: {
  state: ApplyInstructions['state'];
  schema: { artifacts: { id: string; generates: string }[] };
  changeDir: string;
  changeName: string;
  skippedArtifacts?: Set<string>;
  org: boolean;
}): Promise<string[]> {
  const { state, schema, changeDir, changeName, skippedArtifacts, org } = input;
  if (state === 'blocked') return [];

  const specArtifacts = schema.artifacts.filter((artifact) =>
    isSpecsArtifactPath(artifact.generates)
  );
  if (specArtifacts.length === 0) return [];
  if (specArtifacts.some((artifact) => skippedArtifacts?.has(artifact.id))) return [];
  const warnings = (org ? [] : await findUnreadDeltaFiles(path.join(changeDir, 'specs'))).map(
    (file) =>
      `specs/${file.path} is not a capability's spec.md, so \`tspec change validate ${changeName}\` rejects it and archive never merges it. ` +
      `Move its requirements into specs/${file.expected}.`
  );
  const hasDeltas = specArtifacts.some(
    (artifact) => resolveArtifactOutputs(changeDir, artifact.generates).length > 0
  );
  if (hasDeltas) return warnings;

  const metadataPath = path.join(changeDir, METADATA_FILENAME);
  // The command names the artifact this schema actually declares, never the
  // literal `specs`. A schema whose spec-producing artifact is `contracts` was
  // told to run `tspec instructions specs`, an artifact it does not have,
  // so the warning dead-ended at the exact step meant to resolve it. With more
  // than one such artifact there is no single right answer, so the id becomes
  // a placeholder rather than a guess.
  const specTarget = specArtifacts.length === 1 ? specArtifacts[0].id : '<artifact-id>';
  return [
    ...warnings,
    `This change has no delta specs and does not declare \`skip_specs: true\`, so \`tspec change validate ${changeName}\` fails on it. ` +
      `Write the delta specs before implementing (\`tspec instructions ${specTarget} --change ${changeName}\`), ` +
      `or add \`skip_specs: true\` to ${metadataPath} if this change really changes no specified behavior.`,
  ];
}

export interface GenerateApplyInstructionsOptions {
  planningHome?: PlanningHome;
  references?: ReferenceIndexEntry[];
  projectConfig?: ProjectConfig | null;
  /** Explicit execution role; `solo` when omitted. Validated against the enum. */
  role?: string;
  /** Selected store id; forwarded into pending decision next-step commands. */
  storeId?: string;
}

/**
 * Generates apply instructions for implementing tasks from a change.
 * Schema-aware: reads apply phase configuration from schema to determine
 * required artifacts, tracking file, and instruction.
 */
export async function generateApplyInstructions(
  projectRoot: string,
  changeName: string,
  schemaName?: string,
  options: GenerateApplyInstructionsOptions = {}
): Promise<ApplyInstructions> {
  const planningHome =
    options.planningHome ?? resolveCurrentPlanningHomeSync({ startPath: projectRoot });
  // Resolved before any file work: an unknown role must fail without touching
  // the change, and the contract it names is what the rest of the output serves.
  const role = resolveWorkflowRole(options.role);
  const references = options.references;
  const projectConfig = options.projectConfig !== undefined
    ? options.projectConfig
    : readProjectConfig(projectRoot);
  // loadChangeContext will auto-detect schema from metadata if not provided
  const context = loadChangeContext(projectRoot, changeName, schemaName, {
    changeDir: getChangeDir(planningHome, changeName),
    planningHome,
    projectConfig,
  });
  const changeDir = context.changeDir;

  // Get the full schema to access the apply phase configuration
  const schema = resolveSchema(context.schemaName, projectRoot);
  const applyConfig = schema.apply;

  // Determine required artifacts and tracking file from schema
  // Fallback: if no apply block, require all artifacts
  const requiredArtifactIds = applyConfig?.requires ?? schema.artifacts.map((a) => a.id);
  const tracksFile = applyConfig?.tracks ?? null;
  const schemaInstruction = applyConfig?.instruction ?? null;
  const operationInputs = loadOperationInputs(options.projectConfig ?? null, 'apply');
  const research = resolveResearchGuidance({
    projectConfig,
    projectRoot,
    artifactId: 'tasks',
  });

  if (context.pendingDecision) {
    const decisionStep = resolveNextStep({
      changeName,
      artifactStatuses: [],
      allArtifactsComplete: false,
      ...(options.storeId ? { storeId: options.storeId } : {}),
      pendingDecision: context.pendingDecision,
    });
    return {
      changeName,
      changeDir,
      schemaName: context.schemaName,
      contextFiles: {},
      progress: { total: 0, complete: 0, remaining: 0 },
      tasks: [],
      taskTrackingConfigured: tracksFile !== null,
      state: 'blocked',
      ...(context.warnings && context.warnings.length > 0 ? { warnings: context.warnings } : {}),
      instruction: decisionStep?.sentence ?? 'A decision is pending. Resolve it before applying.',
      ...(references !== undefined ? { references } : {}),
      ...operationInputs,
      role,
      roleContract: getRoleContract(role),
    };
  }

  if (context.researchBlocker) {
    const blockerStep = resolveNextStep({
      changeName,
      artifactStatuses: [],
      allArtifactsComplete: false,
      ...(options.storeId ? { storeId: options.storeId } : {}),
      researchBlocker: context.researchBlocker,
    });
    return {
      changeName,
      changeDir,
      schemaName: context.schemaName,
      contextFiles: {},
      progress: { total: 0, complete: 0, remaining: 0 },
      tasks: [],
      taskTrackingConfigured: tracksFile !== null,
      state: 'blocked',
      ...(context.warnings && context.warnings.length > 0 ? { warnings: context.warnings } : {}),
      ...(research ? { research } : {}),
      researchBlocker: context.researchBlocker,
      instruction: blockerStep?.sentence ?? 'Research support chain requires reverification before advancing.',
      ...(references !== undefined ? { references } : {}),
      ...operationInputs,
      role,
      roleContract: getRoleContract(role),
    };
  }

  // Check which required artifacts are missing. Artifacts the change skips
  // via skip_specs count as present - their files must not exist, and
  // status already reports them complete, so apply cannot block on them.
  const missingArtifacts: string[] = [];
  for (const artifactId of requiredArtifactIds) {
    if (context.skippedArtifacts?.has(artifactId)) {
      continue;
    }
    const artifact = schema.artifacts.find((a) => a.id === artifactId);
    if (artifact && resolveArtifactOutputs(changeDir, artifact.generates).length === 0) {
      missingArtifacts.push(artifactId);
    }
  }

  // Everything still to build, not just the first hop apply blocks on.
  const missingPrerequisites = collectMissingPrerequisites({
    requiredArtifactIds: [...requiredArtifactIds],
    schema,
    buildOrder: context.graph.getBuildOrder(),
    completed: context.completed,
  });

  // Build context files from all existing artifacts in schema
  const contextFiles: Record<string, string[]> = {};
  for (const artifact of schema.artifacts) {
    const outputs = resolveArtifactOutputs(changeDir, artifact.generates);
    if (outputs.length > 0) {
      contextFiles[artifact.id] = outputs;
    }
  }

  // Parse every concrete file matched by apply.tracks. A tracking path may be
  // a glob owned by an artifact with any ID, so treating it as one literal
  // path loses task evidence for valid custom schemas.
  const org = resolveSchemaArtifactFormat(context.schemaName, projectRoot) === 'org';
  const orgProgress = org ? await readOrgTaskProgress(changeDir, projectRoot, context.schemaName) : undefined;
  const orgRead = orgProgress?.missing === false ? orgProgress : undefined;
  const parsedTasks: LocatedTask[] = [];
  const unavailableTrackingFiles: Array<{ path: string; reason: string }> = [];
  let tracksFileExists = orgRead !== undefined;
  if (tracksFile && !org) {
    const tracksPaths = resolveArtifactOutputs(changeDir, tracksFile);
    tracksFileExists = tracksPaths.length > 0;
    for (const tracksPath of tracksPaths) {
      try {
        const tasksContent = await fs.promises.readFile(tracksPath, 'utf-8');
        parsedTasks.push(...parseLocatedTasks(tasksContent, tracksPath));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        const message = error instanceof Error ? error.message : String(error);
        unavailableTrackingFiles.push({
          path: tracksPath,
          reason: code && !message.includes(code) ? `${code}: ${message}` : message,
        });
      }
    }
  }
  const tasks = orgRead ? orgRead.tasks.map((task) => ({
    id: task.id, description: task.title, done: task.state === 'DONE', sourcePath: orgRead.sourcePath, line: task.line,
  })) : toTaskItems(parsedTasks);

  // Markdown still counts every checkbox, including ones omitted from tasks.
  const total = orgRead?.total ?? parsedTasks.length;
  const complete = orgRead?.completed ?? parsedTasks.filter((task) => task.done).length;
  const remaining = total - complete;

  // Determine state and instruction
  let state: ApplyInstructions['state'];
  let instruction: string;

  if (missingArtifacts.length > 0) {
    state = 'blocked';
    const chain =
      missingPrerequisites.length > missingArtifacts.length
        ? `\nNot created yet, in build order: ${missingPrerequisites.join(', ')}.` +
          ` Build the ones this change needs before applying - the schema says which are conditional.`
        : '';
    instruction =
      `Cannot apply this change yet. Missing artifacts: ${missingArtifacts.join(', ')}.${chain}` +
      `\n${describeArtifactRemedy(
        changeName,
        // Only name one when one is left: the first of several would be the
        // schema's conditional artifact as often as not.
        missingPrerequisites.length === 1 ? missingPrerequisites[0] : undefined,
        { many: missingPrerequisites.length > 1 }
      )}`;
  } else if (tracksFile && !tracksFileExists) {
    // Tracking file configured but doesn't exist yet
    const tracksFilename = path.basename(tracksFile);
    state = 'blocked';
    instruction =
      `The ${tracksFilename} file is missing and must be created.` +
      `\n${describeArtifactRemedy(changeName, findArtifactIdFor(schema, tracksFile))}`;
  } else if (tracksFile && unavailableTrackingFiles.length > 0 && tasks.length === 0) {
    state = 'blocked';
    instruction = 'No readable task descriptions are available.';
  } else if (orgRead?.next.state === 'blocked') {
    state = 'blocked';
    instruction = describeOrgTaskNext(orgRead.next);
  } else if (tracksFile && tracksFileExists && tasks.length === 0) {
    // Tracking file exists but lists nothing an agent can work on: either no
    // checkboxes at all, or only checkboxes with no text after them.
    const tracksFilename = path.basename(tracksFile);
    state = 'blocked';
    instruction =
      `The ${tracksFilename} file exists but contains no tasks to work on.` +
      `\nAdd tasks to ${tracksFilename}, or rebuild it: ${describeArtifactRemedy(changeName, findArtifactIdFor(schema, tracksFile))}`;
  } else if (
    tracksFile &&
    unavailableTrackingFiles.length === 0 &&
    remaining === 0 &&
    total > 0
  ) {
    state = 'all_done';
    instruction = 'All tracked tasks are complete.\nReview or verify the change as appropriate before archiving.';
  } else if (!tracksFile) {
    // No tracking file configured in schema - ready to apply
    state = 'ready';
    instruction = schemaInstruction?.trim() ?? 'All required artifacts complete. Proceed with implementation.';
  } else {
    state = 'ready';
    instruction = schemaInstruction?.trim() ?? 'Read context files, work through pending tasks, mark complete as you go.\nPause if you hit blockers or need clarification.';
  }

  if (state === 'ready' && orgRead?.next.state === 'ready') {
    instruction = `${describeOrgTaskNext(orgRead.next)}\n${instruction}`;
  }

  if (unavailableTrackingFiles.length > 0) {
    const unavailableDetails = unavailableTrackingFiles
      .map((file) => `- ${file.path}: ${file.reason}`)
      .join('\n');
    instruction += `\nTask completion is not verified because tracking evidence was unavailable:\n${unavailableDetails}`;
  }

  const warnings = [
    ...(context.warnings ?? []),
    ...(await collectApplyWarnings({
      state,
      schema,
      changeDir,
      changeName,
      skippedArtifacts: context.skippedArtifacts,
      org,
    })),
  ];

  return {
    changeName,
    changeDir,
    schemaName: context.schemaName,
    contextFiles,
    progress: { total, complete, remaining },
    tasks,
    taskTrackingConfigured: tracksFile !== null,
    ...(orgProgress ? { orgTaskPath: orgProgress.sourcePath } : {}),
    ...(orgRead && missingArtifacts.length === 0
      ? {
          next:
            orgRead.next.state === 'ready' || orgRead.next.state === 'blocked'
              ? (() => {
                  const { taskId: _taskId, position: _position, orgId, ...rest } = orgRead.next;
                  return { ...rest, id: orgId ?? orgRead.next.taskId };
                })()
              : orgRead.next,
        }
      : {}),
    ...(unavailableTrackingFiles.length > 0 ? { unavailableTrackingFiles } : {}),
    state,
    missingArtifacts: missingArtifacts.length > 0 ? missingArtifacts : undefined,
    ...(missingPrerequisites.length > 0 ? { missingPrerequisites } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    instruction,
    ...(references !== undefined ? { references } : {}),
    ...operationInputs,
    ...(research ? { research } : {}),
    role,
    roleContract: getRoleContract(role),
  };
}

export async function applyInstructionsCommand(options: ApplyInstructionsOptions): Promise<void> {
  // Validated before the root banner and spinner: an unknown role is a usage
  // error, not a change-level one.
  if (options.role !== undefined) {
    resolveWorkflowRole(options.role);
  }

  // Resolve (and banner) before the spinner starts so stderr stays readable.
  const root = await resolveRootForCommand(options, { json: options.json });
  if (!root) {
    return;
  }

  let spinner: Ora | undefined;
  if (!options.json) {
    const { default: ora } = await import('ora');
    spinner = ora('Generating apply instructions...').start();
  }

  try {
    const planningHome = toPlanningHome(root);
    const projectRoot = root.path;
    const changeName = await validateChangeExists(
      options.change,
      projectRoot,
      root.changesDir,
      { newChangeHint: withStoreFlag(root, 'tspec change new <name>') }
    );

    // Validate schema if explicitly provided
    if (options.schema) {
      validateSchemaExists(options.schema, projectRoot);
    }

    // One parsed config snapshot supplies schema fallback, references, context,
    // and operation guidance for this command.
    const { projectConfig, references } = await loadRootConfigContext(root);
    const storeId = isStoreSelectedRoot(root) ? root.storeId : undefined;
    const decisions = readChangeDecisions(getChangeDir(planningHome, changeName));
    const instructions = await generateApplyInstructions(projectRoot, changeName, options.schema, {
      planningHome,
      references,
      projectConfig,
      ...(options.role !== undefined ? { role: options.role } : {}),
      ...(storeId ? { storeId } : {}),
    });

    spinner?.stop();

    if (decisions?.pending) {
      const pendingDecision: PendingDecision = {
        question: decisions.pending.question,
        options: decisions.pending.options,
      };
      const next = resolveNextStep({
        changeName,
        artifactStatuses: [],
        allArtifactsComplete: false,
        ...(storeId ? { storeId } : {}),
        pendingDecision,
      })?.sentence;

      if (options.json) {
        console.log(
          JSON.stringify(
            {
              ...instructions,
              suspended: true,
              pendingDecision,
              ...(next ? { next, nextSteps: [next] } : {}),
              root: toRootOutput(root),
            },
            null,
            2
          )
        );
        return;
      }

      console.log(`## Apply: ${instructions.changeName}`);
      console.log(`Schema: ${instructions.schemaName}`);
      console.log('');
      console.log('### ⚠️ Suspended (Pending Decision)');
      console.log('');
      console.log(instructions.instruction);
      if (next) {
        console.log('');
        console.log(`Next: ${next}`);
      }
      return;
    }

    if (instructions.researchBlocker) {
      const blockerNext = resolveNextStep({
        changeName,
        artifactStatuses: [],
        allArtifactsComplete: false,
        ...(storeId ? { storeId } : {}),
        researchBlocker: instructions.researchBlocker,
      })?.sentence;

      if (options.json) {
        console.log(
          JSON.stringify(
            {
              ...instructions,
              ...(blockerNext ? { next: blockerNext, nextSteps: [blockerNext] } : {}),
              root: toRootOutput(root),
            },
            null,
            2
          )
        );
        return;
      }

      console.log(`## Apply: ${instructions.changeName}`);
      console.log(`Schema: ${instructions.schemaName}`);
      console.log('');
      console.log('### ⚠️ Blocked (Research Reverification Required)');
      console.log('');
      console.log(instructions.instruction);
      if (blockerNext) {
        console.log('');
        console.log(`Next: ${blockerNext}`);
      }
      return;
    }

    if (options.detail !== undefined) {
      const value = detailValue(
        instructions as unknown as Record<string, unknown>,
        options.detail,
        APPLY_DETAIL_KEYS.filter((key) => (instructions as unknown as Record<string, unknown>)[key] !== undefined),
        'apply'
      );
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              changeName: instructions.changeName,
              schemaName: instructions.schemaName,
              detail: { key: options.detail, value },
              root: toRootOutput(root),
            },
            null,
            2
          )
        );
        return;
      }
      if (typeof value === 'string') console.log(value);
      else console.log(JSON.stringify(value, null, 2));
      return;
    }

    const detailKeys = APPLY_DETAIL_KEYS.filter(
      (key) => (instructions as unknown as Record<string, unknown>)[key] !== undefined
    );
    const detailPath = detailCommand(root, ['apply', '--change', changeName, '--json']);
    const hint = `Run "${detailPath}" with one key from: ${detailKeys.join(', ')}.`;
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            changeName: instructions.changeName,
            schemaName: instructions.schemaName,
            state: instructions.state,
            source: instructions.changeDir,
            hint,
            details: detailKeys,
            detailPath,
            ...(instructions.next ? { next: instructions.next } : {}),
            ...(instructions.role ? { role: instructions.role } : {}),
            ...(instructions.roleContract ? { roleContract: instructions.roleContract } : {}),
            root: toRootOutput(root),
          },
          null,
          2
        )
      );
      return;
    }
    console.log(hint);
    if (instructions.role && instructions.roleContract) {
      console.log();
      console.log(renderRoleContractText(instructions.role));
    }
  } catch (error) {
    spinner?.stop();
    throw error;
  }
}

export function printApplyInstructionsText(instructions: ApplyInstructions): void {
  const { changeName, schemaName, contextFiles, progress, tasks, state, missingArtifacts, warnings, instruction } = instructions;

  console.log(`## Apply: ${changeName}`);
  console.log(`Schema: ${schemaName}`);
  console.log();

  if (instructions.references && instructions.references.length > 0) {
    console.log(renderReferencedStoresSection(instructions.references));
    console.log();
  }

  // Warning for blocked state
  if (state === 'blocked' && missingArtifacts) {
    console.log('### ⚠️ Blocked');
    console.log();
    console.log(`Missing artifacts: ${missingArtifacts.join(', ')}`);
    if (
      instructions.missingPrerequisites &&
      instructions.missingPrerequisites.length > missingArtifacts.length
    ) {
      console.log(
        `Not created yet, in build order: ${instructions.missingPrerequisites.join(', ')}`
      );
    }
    console.log();
  }

  if (warnings && warnings.length > 0) {
    console.log('### ⚠️ Warnings');
    console.log();
    for (const warning of warnings) {
      console.log(`- ${warning}`);
    }
    console.log();
  }

  // Context files (dynamically from schema)
  const contextFileEntries = Object.entries(contextFiles);
  if (contextFileEntries.length > 0) {
    console.log('### Context Files');
    for (const [artifactId, filePaths] of contextFileEntries) {
      for (const filePath of filePaths) {
        console.log(`- ${artifactId}: ${filePath}`);
      }
    }
    console.log();
  }

  // Progress (only show if we have tracking)
  if (progress.total > 0 || tasks.length > 0) {
    console.log('### Progress');
    if (state === 'all_done') {
      console.log(`${progress.complete}/${progress.total} complete ✓`);
    } else {
      console.log(`${progress.complete}/${progress.total} complete`);
    }
    console.log();
  }

  // Tasks
  if (tasks.length > 0) {
    console.log('### Tasks');
    for (const task of tasks) {
      if (instructions.orgTaskPath) console.log(`- ${task.id} ${task.done ? 'DONE' : 'TODO'} ${task.description}`);
      else console.log(`- ${task.done ? '[x]' : '[ ]'} ${task.description}`);
    }
    console.log();
  }

  // Instruction
  console.log('### Instruction');
  console.log(instruction);
  console.log();

  printOperationInputsText(instructions);
  printResearchInstructions(instructions.research);

  // Role contract last: it is the boundary the agent acts inside, and the
  // coding phase never receives an Org authoring card.
  if (instructions.role && instructions.roleContract) {
    console.log();
    console.log(renderRoleContractText(instructions.role));
    console.log();
  }
}

export function generateArchiveInstructions(
  changeName: string,
  projectConfig: ProjectConfig | null
): ArchiveInstructions {
  return {
    changeName,
    ...loadOperationInputs(projectConfig, 'archive'),
  };
}

export async function archiveInstructionsCommand(
  options: ArchiveInstructionsOptions
): Promise<void> {
  const root = await resolveRootForCommand(options, { json: options.json });
  if (!root) {
    return;
  }

  let spinner: Ora | undefined;
  if (!options.json) {
    const { default: ora } = await import('ora');
    spinner = ora('Loading archive inputs...').start();
  }

  try {
    const changeName = await validateChangeExists(
      options.change,
      root.path,
      root.changesDir,
      { newChangeHint: withStoreFlag(root, 'tspec change new <name>') }
    );
    const planningHome = toPlanningHome(root);
    const storeId = isStoreSelectedRoot(root) ? root.storeId : undefined;
    const changeDir = getChangeDir(planningHome, changeName);
    const decisions = readChangeDecisions(changeDir);
    if (decisions?.pending) {
      const pendingDecision: PendingDecision = {
        question: decisions.pending.question,
        options: decisions.pending.options,
      };
      const next = resolveNextStep({
        changeName,
        artifactStatuses: [],
        allArtifactsComplete: false,
        ...(storeId ? { storeId } : {}),
        pendingDecision,
      })?.sentence;

      spinner?.stop();
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              changeName,
              suspended: true,
              pendingDecision,
              ...(next ? { next, nextSteps: [next] } : {}),
              root: toRootOutput(root),
            },
            null,
            2
          )
        );
        return;
      }

      console.log(`## Archive Inputs: ${changeName}`);
      console.log('');
      console.log(`Change "${changeName}" is suspended on a pending decision.`);
      if (next) {
        console.log('');
        console.log(`Next: ${next}`);
      }
      return;
    }

    const projectConfig = readProjectConfig(root.path);
    const instructions = generateArchiveInstructions(changeName, projectConfig);
    const context = loadChangeContext(root.path, changeName, options.schema, {
      changeDir,
      planningHome,
      projectConfig,
    });
    const next = formatChangeStatus(context, storeId ? { storeId } : {}).next;

    spinner?.stop();

    const detailSource = { ...instructions, ...(next ? { next } : {}) } as unknown as Record<string, unknown>;
    const detailKeys = ARCHIVE_DETAIL_KEYS.filter((key) => detailSource[key] !== undefined);
    if (options.detail !== undefined) {
      const value = detailValue(detailSource, options.detail, detailKeys, 'archive');
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              changeName: instructions.changeName,
              detail: { key: options.detail, value },
              root: toRootOutput(root),
            },
            null,
            2
          )
        );
        return;
      }
      if (typeof value === 'string') console.log(value);
      else console.log(JSON.stringify(value, null, 2));
      return;
    }

    const detailPath = detailCommand(root, ['archive', '--change', changeName, '--json']);
    const hint = `Run "${detailPath}" with one key from: ${detailKeys.join(', ')}.`;
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            changeName: instructions.changeName,
            source: changeDir,
            hint,
            details: detailKeys,
            detailPath,
            ...(next ? { next } : {}),
            root: toRootOutput(root),
          },
          null,
          2
        )
      );
      return;
    }
    console.log(hint);
  } catch (error) {
    spinner?.stop();
    throw error;
  }
}

export function printArchiveInstructionsText(instructions: ArchiveInstructions): void {
  console.log(`## Archive Inputs: ${instructions.changeName}`);
  console.log();
  printOperationInputsText(instructions);
}

function printOperationInputsText(inputs: {
  context?: string;
  operationGuidance?: string[];
}): void {
  if (inputs.context) {
    console.log('### Project Context (required instruction input)');
    // Printed verbatim on purpose. Escaping a leading `#` would also fire inside
    // fenced code (`# install deps`), so heading forgery is not guarded here.
    console.log(inputs.context);
    console.log();
  }

  if (inputs.operationGuidance && inputs.operationGuidance.length > 0) {
    console.log('### Operation Guidance (advisory)');
    for (const guidance of inputs.operationGuidance) {
      console.log(`- ${sanitizeInline(guidance, Infinity)}`);
    }
    console.log();
  }

  if (!inputs.context && !inputs.operationGuidance) {
    console.log('No project context or operation guidance configured.');
  }
}

function printResearchInstructions(research: ArtifactInstructions['research']): void {
  if (!research) return;
  console.log('<research_guidance>');
  for (const diagnostic of research.referenceDiagnostics) {
    console.log(escapeEnvelopeTags(formatReferenceDiagnostic(diagnostic)));
  }
  if (research.referenceDiagnostics.length === 0) {
    console.log(escapeEnvelopeTags(research.next));
  }
  if (research.entityDefinitions && research.entityDefinitions.length > 0) {
    console.log(escapeEnvelopeTags('entities:'));
    for (const line of formatResearchEntityDefinitions(research.entityDefinitions).split('\n')) {
      console.log(escapeEnvelopeTags(`  ${line}`));
    }
  }
  if (research.nextFiles.length > 0) {
    console.log(escapeEnvelopeTags(`templates: ${research.nextFiles.join(', ')}`));
  }
  console.log('</research_guidance>');
  console.log();
}
