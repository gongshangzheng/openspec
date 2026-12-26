import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { getSchemaDir, resolveSchema, listSchemasWithInfo } from './resolver.js';
import { ArtifactGraph } from './graph.js';
import { detectCompleted } from './state.js';
import {
  isSpecsArtifactPath,
  resolveArtifactOutputPath,
  resolveArtifactOutputs,
} from './outputs.js';
import {
  formatUnknownChangeMetadataKeysMessage,
  readChangeMetadata,
  readUnknownChangeMetadataKeys,
  resolveSchemaForChange,
} from '../../utils/change-metadata.js';
import { FileSystemUtils } from '../../utils/file-system.js';
import {
  buildActionContext,
  resolveNextStep,
  summarizePlanningHome,
  type ActionContext,
  type PendingDecision,
  type PlanningHomeSummary,
  type ResearchReverificationBlocker,
} from '../change-status-policy.js';
import { readProjectConfig, validateConfigRules, type ProjectConfig } from '../project-config.js';
import { resolveSchemaArtifactFormat } from '../../utils/change-utils.js';
import { resolvePlanningDir } from '../project-dir.js';
import type { ReferenceIndexEntry } from '../references.js';
import type { PlanningHome } from '../planning-home.js';
import type { ChangeMetadata } from '../change-metadata/index.js';
import type { Artifact, CompletedSet } from './types.js';
import { ORG_SYNTAX_HINT } from '../org-authoring-guidance.js';
import {
  RESEARCH_ENTITY_DEFINITIONS,
  researchEnablementDiagnostic,
  researchReferenceReport,
  researchStageGuidance,
  resolveResearchEnablement,
  resolveResearchReverificationBlocker,
  scanResearchDocuments,
  type ResearchEntityDefinition,
  type ResearchReferenceDiagnostic,
} from '../research/research-guidance.js';
import { getResearchTemplates } from '../research/research-templates.js';
import type { ResearchOrgDocument } from '../research/org-entity-model.js';

export { ORG_SYNTAX_HINT } from '../org-authoring-guidance.js';

// Session-level cache for validation warnings (avoid repeating same warnings)
const shownWarnings = new Set<string>();

/**
 * Error thrown when loading a template fails.
 */
export class TemplateLoadError extends Error {
  constructor(
    message: string,
    public readonly templatePath: string
  ) {
    super(message);
    this.name = 'TemplateLoadError';
  }
}

/**
 * Change context containing graph, completion state, and metadata.
 */
export interface ChangeContext {
  /** The artifact dependency graph */
  graph: ArtifactGraph;
  /** Set of completed artifact IDs */
  completed: CompletedSet;
  /** Schema name being used */
  schemaName: string;
  /** Change name */
  changeName: string;
  /** Path to the change directory */
  changeDir: string;
  /** Project root directory */
  projectRoot: string;
  /** Resolved planning home for this change */
  planningHome?: PlanningHome;
  /** Parsed change metadata, when present */
  metadata?: ChangeMetadata;
  /** Non-fatal metadata diagnostics for text and JSON command surfaces */
  warnings?: string[];
  /**
   * Artifact IDs counted as complete only because the change declares
   * skip_specs, not because their files exist. Kept separate so status can
   * render them as skipped rather than done.
   */
  skippedArtifacts?: Set<string>;
  /** Open choice node from decisions.yaml; its presence suspends every other next step. */
  pendingDecision?: PendingDecision;
  /** Active reverification/invalidated closure blocker on declared CONC/Answer roots. */
  researchBlocker?: ResearchReverificationBlocker;
}

export interface LoadChangeContextOptions {
  changeDir?: string;
  planningHome?: PlanningHome;
  /** Pre-read project config; suppresses schema resolution's fallback config read. */
  projectConfig?: ProjectConfig | null;
}

/**
 * Enriched instructions for creating an artifact.
 */
export interface ArtifactInstructions {
  /** Change name */
  changeName: string;
  /** Artifact ID */
  artifactId: string;
  /** Schema name */
  schemaName: string;
  /** Full path to change directory */
  changeDir: string;
  /** Resolved planning home for this change */
  planningHome?: PlanningHomeSummary;
  /** Output path pattern (e.g., "proposal.md") */
  outputPath: string;
  /** Absolute output path or glob pattern resolved under the change directory */
  resolvedOutputPath: string;
  /** Existing concrete output files for this artifact */
  existingOutputPaths: string[];
  /** Artifact description */
  description: string;
  /** True when the schema marks this artifact as optional */
  optional?: boolean;
  /** Guidance on how to create this artifact (from schema instruction field) */
  instruction: string | undefined;
  /** Project context from config (constraints/background for AI, not to be included in output) */
  context: string | undefined;
  /** Artifact-specific rules from config (constraints for AI, not to be included in output) */
  rules: string[] | undefined;
  /** Referenced-store index (read-only upstream context; omitted when no references are declared) */
  references?: ReferenceIndexEntry[];
  /** Template content (structure to follow - this IS the output format) */
  template: string;
  /**
   * Concise Org-mode syntax card. Present only when the active schema's
   * resolved artifact format is `org` and this artifact writes an `.org`
   * file; Markdown schemas and coding phases never receive it.
   */
  syntaxHint?: string;
  /** Dependencies with completion status and paths */
  dependencies: DependencyInfo[];
  /** Artifacts that become available after completing this one */
  unlocks: string[];
  /** True when the change declares skip_specs and this artifact is skipped */
  skipped?: boolean;
  /** Present only when skipped: tells the consumer not to create the artifact */
  warning?: string;
  /** Non-fatal metadata diagnostics */
  warnings?: string[];
  /**
   * Research-only guidance. Present only when research.enabled is true in
   * tspec/config.yaml; every ordinary project omits it, so Research stage,
   * template and reference text cannot leak into the default surface.
   */
  research?: ResearchInstructions;
}

export interface ResearchInstructions {
  readonly stage: 'planning' | 'researching' | 'executing' | 'accepting';
  readonly next: string;
  readonly nextFiles: readonly string[];
  readonly entityDefinitions?: readonly ResearchEntityDefinition[];
  readonly referenceDiagnostics: readonly ResearchReferenceDiagnostic[];
  readonly gate?: { readonly code: 'research_root_missing'; readonly next: string };
}

/**
 * Warning attached to instructions for an artifact skipped via skip_specs.
 * Carried in the JSON payload too, so agents driving the CLI with --json see
 * the same do-not-create signal as the text output.
 */
export const SKIP_SPECS_INSTRUCTIONS_WARNING =
  'This change declares skip_specs: true in .tspec.yaml (no spec-level behavior changes), so this artifact is skipped.\n' +
  'Do not create spec files - they will conflict with that marker. If requirements now change, remove skip_specs from .tspec.yaml and rerun this command.';

/**
 * Dependency information including path and description.
 */
export interface DependencyInfo {
  /** Artifact ID */
  id: string;
  /** Whether the dependency is completed */
  done: boolean;
  /** Relative output path of the dependency (e.g., "proposal.md") */
  path: string;
  /** Description of the dependency artifact */
  description: string;
  /** True when the dependency is satisfied via skip_specs - no files exist to read */
  skipped?: boolean;
  /** True when the schema marks this dependency as optional */
  optional?: boolean;
}

/**
 * Status of a single artifact in the workflow.
 */
export interface ArtifactStatus {
  /** Artifact ID */
  id: string;
  /** Output path pattern */
  outputPath: string;
  /** Status: done, skipped (via skip_specs), ready, or blocked */
  status: 'done' | 'skipped' | 'ready' | 'blocked';
  /** Artifact IDs this artifact directly requires (its `requires` edges).
   * Present for every status so callers can compute the transitive required
   * set even when the artifact is already `done` (file-existence status does
   * not imply its dependencies exist). */
  requires: string[];
  /** Missing dependencies (only for blocked) */
  missingDeps?: string[];
  /** True when the schema marks this artifact as optional */
  optional?: boolean;
}

/**
 * Formatted change status.
 */
export interface ChangeStatus {
  /** Change name */
  changeName: string;
  /** Schema name */
  schemaName: string;
  /** Planning home facts (generated skills derive the archive dir
   * from planningHome.changesDir - a published agent contract). */
  planningHome?: PlanningHomeSummary;
  /** Full path to the change root */
  changeRoot: string;
  /** Absolute artifact path details keyed by artifact ID */
  artifactPaths: Record<string, ArtifactPathSummary>;
  /** Single-line next action derived from resolveNextStep (shared with human Next: output). */
  next?: string;
  /** Plain-language next steps for users and agents */
  nextSteps: string[];
  /** Machine-readable action constraints for agents */
  actionContext: ActionContext;
  /** Whether all planning artifacts are complete */
  isPlanningComplete: boolean;
  /** Compatibility alias for isPlanningComplete */
  isComplete: boolean;
  /** Artifact IDs required before apply phase (from schema's apply.requires) */
  applyRequires: string[];
  /** Status of each artifact */
  artifacts: ArtifactStatus[];
  /** Non-fatal metadata diagnostics */
  warnings?: string[];
  /** Open choice node that every next step must answer before anything else. */
  pendingDecision?: PendingDecision;
  /** Active reverification/invalidated closure blocker on declared CONC/Answer roots. */
  researchBlocker?: ResearchReverificationBlocker;
}

export interface ArtifactPathSummary {
  outputPath: string;
  resolvedOutputPath: string;
  existingOutputPaths: string[];
}

/**
 * Loads a template from a schema's templates directory.
 *
 * @param schemaName - Schema name (e.g., "spec-driven")
 * @param templatePath - Relative path within the templates directory (e.g., "proposal.md")
 * @param projectRoot - Optional project root for project-local schema resolution
 * @returns The template content
 * @throws TemplateLoadError if the template cannot be loaded
 */
export function loadTemplate(
  schemaName: string,
  templatePath: string,
  projectRoot?: string
): string {
  const schemaDir = getSchemaDir(schemaName, projectRoot);
  if (!schemaDir) {
    throw new TemplateLoadError(
      `Schema '${schemaName}' not found`,
      templatePath
    );
  }

  const templatesDir = path.join(schemaDir, 'templates');
  const templatePathOnDisk = path.join(templatesDir, templatePath);

  try {
    FileSystemUtils.assertPathWithin(templatesDir, templatePathOnDisk);
  } catch (error) {
    throw new TemplateLoadError(
      error instanceof Error ? error.message : String(error),
      templatePathOnDisk
    );
  }

  if (!fs.existsSync(templatePathOnDisk)) {
    throw new TemplateLoadError(
      `Template not found: ${templatePathOnDisk}`,
      templatePathOnDisk
    );
  }

  const fullPath = FileSystemUtils.canonicalizeExistingPath(templatePathOnDisk);

  try {
    return fs.readFileSync(fullPath, 'utf-8');
  } catch (err) {
    const ioError = err instanceof Error ? err : new Error(String(err));
    throw new TemplateLoadError(
      `Failed to read template: ${ioError.message}`,
      fullPath
    );
  }
}

/**
 * Loads change context combining graph and completion state.
 *
 * Schema resolution order:
 * 1. Explicit schemaName parameter (if provided)
 * 2. Schema from .tspec.yaml metadata (if exists in change directory)
 * 3. Default from `getDefaultSchema()` (`'spec-driven-org'` unless overridden)
 *
 * @param projectRoot - Project root directory
 * @param changeName - Change name
 * @param schemaName - Optional schema name override. If not provided, auto-detected from metadata.
 * @returns Change context with graph, completed set, and metadata
 */
export function loadChangeContext(
  projectRoot: string,
  changeName: string,
  schemaName?: string,
  options: LoadChangeContextOptions = {}
): ChangeContext {
  const changeDir = FileSystemUtils.canonicalizeExistingPath(
    options.changeDir ?? path.join(projectRoot, resolvePlanningDir({ repoRoot: projectRoot }), 'changes', changeName)
  );

  const metadata = readChangeMetadata(changeDir, projectRoot) ?? undefined;
  const unknownMetadataKeys = readUnknownChangeMetadataKeys(changeDir);
  const warnings =
    unknownMetadataKeys.length > 0
      ? [formatUnknownChangeMetadataKeysMessage(unknownMetadataKeys)]
      : [];
  const resolvedSchemaName = resolveSchemaForChange(changeDir, schemaName, projectRoot, {
    metadata: metadata ?? null,
    projectConfig: options.projectConfig,
  });

  const schema = resolveSchema(resolvedSchemaName, projectRoot);
  const graph = ArtifactGraph.fromSchema(schema);
  const completed = detectCompleted(graph, changeDir);

  // A change that declares skip_specs has no spec deltas by design, so
  // artifacts generating into specs/ count as complete; otherwise the graph
  // would block their dependents (e.g. tasks) on files that must not exist.
  // Tracked separately so status renders them as skipped, not done.
  const pendingDecision = readPendingDecision(changeDir);
  const projectConfig =
    options.projectConfig !== undefined ? options.projectConfig : readProjectConfig(projectRoot);
  const researchBlocker = resolveResearchReverificationBlocker({
    projectRoot,
    projectConfig,
    changeDir,
  });
  const skippedArtifacts = new Set<string>();
  if (metadata?.skip_specs) {
    for (const artifact of graph.getAllArtifacts()) {
      if (isSpecsArtifactPath(artifact.generates) && !completed.has(artifact.id)) {
        completed.add(artifact.id);
        skippedArtifacts.add(artifact.id);
      }
    }
  }

  return {
    graph,
    completed,
    schemaName: resolvedSchemaName,
    changeName,
    changeDir,
    projectRoot,
    ...(options.planningHome ? { planningHome: options.planningHome } : {}),
    ...(metadata ? { metadata } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(skippedArtifacts.size > 0 ? { skippedArtifacts } : {}),
    ...(pendingDecision ? { pendingDecision } : {}),
    ...(researchBlocker ? { researchBlocker } : {}),
  };
}

const DECISIONS_FILENAME = 'decisions.yaml';

/**
 * Reads the pending choice node of a change's decisions.yaml, or returns
 * undefined when the file is absent or has no pending entry. Throws on path
 * escape, non-ENOENT read errors, invalid YAML, or malformed pending shape so
 * a broken suspension record cannot silently unblock task advancement.
 */
function readPendingDecision(changeDir: string): PendingDecision | undefined {
  const decisionsPath = path.join(changeDir, DECISIONS_FILENAME);
  FileSystemUtils.assertPathWithin(changeDir, decisionsPath);

  let raw: string;
  try {
    raw = fs.readFileSync(decisionsPath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }

  const parsed = parseYaml(raw);
  if (parsed === null || parsed === undefined) {
    return undefined;
  }

  const root = asRecord(parsed);
  if (!root) {
    throw new Error(`Invalid decisions file ${decisionsPath}: root value must be a YAML mapping.`);
  }
  if (root.format_version !== 2) {
    throw new Error(
      `Invalid decisions file ${decisionsPath}: format_version must be 2 (got ${String(root.format_version)}).`
    );
  }
  if (root.pending === null || root.pending === undefined) {
    return undefined;
  }

  const pending = asRecord(root.pending);
  if (!pending || typeof pending.question !== 'string' || pending.question.trim().length === 0) {
    throw new Error(
      `Invalid decisions file ${decisionsPath}: pending must be a mapping with a non-empty question string.`
    );
  }

  const options: PendingDecision['options'] = [];
  if (pending.options !== undefined) {
    if (!Array.isArray(pending.options)) {
      throw new Error(
        `Invalid decisions file ${decisionsPath}: pending.options must be an array.`
      );
    }
    for (const entry of pending.options) {
      const option = asRecord(entry);
      if (
        !option ||
        typeof option.slug !== 'string' ||
        option.slug.trim().length === 0 ||
        typeof option.summary !== 'string' ||
        option.summary.trim().length === 0
      ) {
        throw new Error(
          `Invalid decisions file ${decisionsPath}: each pending option must include non-empty slug and summary strings.`
        );
      }
      options.push({ slug: option.slug, summary: option.summary });
    }
  }

  return { question: pending.question, options };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Generates enriched instructions for creating an artifact.
 *
 * Instruction injection order:
 * 1. <context> - Project context from config (if present)
 * 2. <rules> - Artifact-specific rules from config (if present)
 * 3. <syntax_hint> - Org-mode card, only for Org schema .org artifacts
 * 4. <template> - Schema's template content
 *
 * @param context - Change context
 * @param artifactId - Artifact ID to generate instructions for
 * @param projectRoot - Project root directory (for reading config)
 * @returns Enriched artifact instructions
 * @throws Error if artifact not found
 */
export interface GenerateInstructionsOptions {
  /** Pre-read project config; suppresses the internal read (no double read). */
  projectConfig?: ProjectConfig | null;
  /** Referenced-store index assembled at the command boundary. */
  references?: ReferenceIndexEntry[];
}

export function generateInstructions(
  context: ChangeContext,
  artifactId: string,
  projectRoot?: string,
  options: GenerateInstructionsOptions = {}
): ArtifactInstructions {
  const artifact = context.graph.getArtifact(artifactId);
  if (!artifact) {
    throw new Error(`Artifact '${artifactId}' not found in schema '${context.schemaName}'`);
  }

  const templateContent = loadTemplate(context.schemaName, artifact.template, context.projectRoot);
  const dependencies = getDependencyInfo(artifact, context.graph, context.completed, context.skippedArtifacts);
  const unlocks = getUnlockedArtifacts(context.graph, artifactId);
  const syntaxHint = resolveSyntaxHint(context, artifact);

  // Use projectRoot from context if not explicitly provided
  const effectiveProjectRoot = projectRoot ?? context.projectRoot;

  // Use the pre-read config when provided; otherwise read it here.
  let projectConfig = options.projectConfig ?? null;
  if (options.projectConfig === undefined && effectiveProjectRoot) {
    try {
      projectConfig = readProjectConfig(effectiveProjectRoot);
    } catch {
      // If config read fails, continue without config
    }
  }

  // Validate rules artifact IDs if config has rules (only once per session).
  // The rules map is global while each change can use a different schema, so a
  // key is only "unknown" when it matches no artifact in ANY available schema.
  if (projectConfig?.rules) {
    const validArtifactIds = new Set(
      listSchemasWithInfo(effectiveProjectRoot ?? undefined).flatMap((s) => s.artifacts)
    );
    const warnings = validateConfigRules(projectConfig.rules, validArtifactIds);

    // Show each unique warning only once per session
    for (const warning of warnings) {
      if (!shownWarnings.has(warning)) {
        console.warn(warning);
        shownWarnings.add(warning);
      }
    }
  }

  // Extract context and rules as separate fields (not prepended to template)
  const configContext = projectConfig?.context?.trim() || undefined;
  const rulesForArtifact =
    projectConfig?.rules && Object.hasOwn(projectConfig.rules, artifactId)
      ? projectConfig.rules[artifactId]
      : undefined;
  const configRules = rulesForArtifact && rulesForArtifact.length > 0 ? rulesForArtifact : undefined;
  const research = resolveResearchGuidance({
    projectConfig,
    projectRoot: effectiveProjectRoot,
    artifactId: artifact.id,
  });

  return {
    changeName: context.changeName,
    artifactId: artifact.id,
    schemaName: context.schemaName,
    changeDir: context.changeDir,
    planningHome: summarizePlanningHome(context.planningHome),
    outputPath: artifact.generates,
    resolvedOutputPath: resolveArtifactOutputPath(context.changeDir, artifact.generates),
    existingOutputPaths: resolveArtifactOutputs(context.changeDir, artifact.generates),
    description: artifact.description,
    ...(artifact.optional ? { optional: true } : {}),
    instruction: artifact.instruction,
    context: configContext,
    rules: configRules,
    ...(options.references !== undefined ? { references: options.references } : {}),
    ...(context.warnings ? { warnings: context.warnings } : {}),
    ...(context.skippedArtifacts?.has(artifact.id)
      ? { skipped: true, warning: SKIP_SPECS_INSTRUCTIONS_WARNING }
      : {}),
    template: templateContent,
    dependencies,
    unlocks,
    ...(syntaxHint ? { syntaxHint } : {}),
    ...(research ? { research } : {}),
  };
}

/**
 * Builds the Research-only instructions block. It returns undefined for a
 * disabled project so the artifact surface stays byte-identical to the
 * ordinary software contract. A project that enabled Research but has no
 * declared root gets a research_root_missing gate instead of an implicit
 * directory creation.
 */
export function resolveResearchGuidance(input: {
  readonly projectConfig: ProjectConfig | null;
  readonly projectRoot: string | undefined;
  readonly artifactId: string;
}): ResearchInstructions | undefined {
  if (input.projectConfig?.research?.enabled !== true || input.projectRoot === undefined) {
    return undefined;
  }
  const enablement = resolveResearchEnablement({
    projectRoot: input.projectRoot,
    projectConfig: input.projectConfig,
  });
  const gate = researchEnablementDiagnostic(enablement);
  if (gate?.code === 'research_root_missing') {
    return {
      stage: 'planning',
      next: gate.next,
      nextFiles: [],
      referenceDiagnostics: [],
      gate: { code: 'research_root_missing', next: gate.next },
    };
  }
  const documents = scanResearchDocuments(enablement);
  const stage = researchStageFor(input.artifactId, documents);
  const guidance = researchStageGuidance(stage);
  const templates = getResearchTemplates({ enabled: true, stage });
  return {
    stage,
    next: guidance.next,
    nextFiles: templates?.files.map((file) => file.path) ?? [],
    entityDefinitions: RESEARCH_ENTITY_DEFINITIONS,
    referenceDiagnostics: researchReferenceReport(documents).diagnostics,
  };
}

function researchStageFor(
  artifactId: string,
  documents: readonly ResearchOrgDocument[]
): ResearchInstructions['stage'] {
  if (artifactId === 'tasks') return 'executing';
  if (artifactId === 'specs' || artifactId === 'design') return 'accepting';
  if (
    documents.some((doc) =>
      doc.records.some((record) => record.type === 'HYP' && record.properties.STATE === 'researching')
    )
  ) {
    return 'researching';
  }
  return 'planning';
}

/**
 * Decides whether this artifact's instructions need the Org syntax card.
 *
 * Both conditions must hold: the schema resolves to the Org artifact format,
 * and this specific artifact writes an `.org` file. Artifacts skipped through
 * `skip_specs` are never drafted, so they carry no card. A schema whose
 * declarations mix formats is rejected elsewhere; here it resolves to "no
 * card" rather than interrupting instruction rendering.
 */
function resolveSyntaxHint(context: ChangeContext, artifact: Artifact): string | undefined {
  if (!artifact.generates.toLowerCase().endsWith('.org')) {
    return undefined;
  }
  if (context.skippedArtifacts?.has(artifact.id)) {
    return undefined;
  }
  try {
    return resolveSchemaArtifactFormat(context.schemaName, context.projectRoot) === 'org'
      ? ORG_SYNTAX_HINT
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Gets dependency info including paths and descriptions.
 */
function getDependencyInfo(
  artifact: Artifact,
  graph: ArtifactGraph,
  completed: CompletedSet,
  skippedArtifacts?: Set<string>
): DependencyInfo[] {
  return artifact.requires.map(id => {
    const depArtifact = graph.getArtifact(id);
    return {
      id,
      done: completed.has(id),
      path: depArtifact?.generates ?? id,
      description: depArtifact?.description ?? '',
      ...(skippedArtifacts?.has(id) ? { skipped: true } : {}),
      ...(depArtifact?.optional ? { optional: true } : {}),
    };
  });
}

/**
 * Gets artifacts that become available after completing the given artifact.
 *
 * `getAllArtifacts()` already yields the schema's declaration order, so the list
 * is returned as collected: sorting it alphabetically would have `unlocks` name
 * the artifacts in a different order than `status` recommends them.
 */
function getUnlockedArtifacts(graph: ArtifactGraph, artifactId: string): string[] {
  const unlocks: string[] = [];

  for (const artifact of graph.getAllArtifacts()) {
    if (artifact.requires.includes(artifactId)) {
      unlocks.push(artifact.id);
    }
  }

  return unlocks;
}

/**
 * Formats the status of all artifacts in a change.
 *
 * @param context - Change context
 * @returns Formatted change status
 */
export function formatChangeStatus(
  context: ChangeContext,
  options: { storeId?: string; implementationRoot?: string } = {}
): ChangeStatus {
  // Load schema to get apply phase configuration
  const schema = resolveSchema(context.schemaName, context.projectRoot);
  const applyRequires =
    schema.apply?.requires ?? schema.artifacts.filter(a => !a.optional).map(a => a.id);

  const artifacts = context.graph.getAllArtifacts();
  const ready = new Set(context.graph.getNextArtifacts(context.completed));
  const blocked = context.graph.getBlocked(context.completed);

  const artifactPaths: Record<string, ArtifactPathSummary> = {};
  const artifactStatuses: ArtifactStatus[] = artifacts.map(artifact => {
    artifactPaths[artifact.id] = {
      outputPath: artifact.generates,
      resolvedOutputPath: resolveArtifactOutputPath(context.changeDir, artifact.generates),
      existingOutputPaths: resolveArtifactOutputs(context.changeDir, artifact.generates),
    };
    const optionalField = artifact.optional ? { optional: true as const } : {};

    if (context.skippedArtifacts?.has(artifact.id)) {
      return {
        id: artifact.id,
        outputPath: artifact.generates,
        status: 'skipped' as const,
        requires: artifact.requires,
        ...optionalField,
      };
    }

    if (context.completed.has(artifact.id)) {
      return {
        id: artifact.id,
        outputPath: artifact.generates,
        status: 'done' as const,
        requires: artifact.requires,
        ...optionalField,
      };
    }

    if (ready.has(artifact.id)) {
      return {
        id: artifact.id,
        outputPath: artifact.generates,
        status: 'ready' as const,
        requires: artifact.requires,
        ...optionalField,
      };
    }

    return {
      id: artifact.id,
      outputPath: artifact.generates,
      status: 'blocked' as const,
      requires: artifact.requires,
      missingDeps: blocked[artifact.id] ?? [],
      ...optionalField,
    };
  });

  // Sort by build order for consistent output
  const buildOrder = context.graph.getBuildOrder();
  const orderMap = new Map(buildOrder.map((id, idx) => [id, idx]));
  artifactStatuses.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));
  const isComplete = context.graph.isComplete(context.completed);
  const artifactIds = artifactStatuses.map((artifact) => artifact.id);
  const requiredArtifactStatuses = artifactStatuses.filter((artifact) => !artifact.optional);
  const nextStep = resolveNextStep({
    changeName: context.changeName,
    artifactStatuses: requiredArtifactStatuses,
    allArtifactsComplete: isComplete,
    ...(options.storeId ? { storeId: options.storeId } : {}),
    ...(context.pendingDecision ? { pendingDecision: context.pendingDecision } : {}),
    ...(context.researchBlocker ? { researchBlocker: context.researchBlocker } : {}),
  });

  return {
    changeName: context.changeName,
    schemaName: context.schemaName,
    planningHome: summarizePlanningHome(context.planningHome),
    changeRoot: context.changeDir,
    artifactPaths,
    isPlanningComplete: isComplete,
    isComplete,
    applyRequires,
    ...(context.pendingDecision ? { pendingDecision: context.pendingDecision } : {}),
    ...(context.researchBlocker ? { researchBlocker: context.researchBlocker } : {}),
    ...(nextStep ? { next: nextStep.sentence } : {}),
    nextSteps: nextStep ? [nextStep.sentence] : [],
    actionContext: buildActionContext({
      projectRoot: context.projectRoot,
      artifactIds,
      ...(options.storeId
        ? {
            store: {
              id: options.storeId,
              ...(options.implementationRoot
                ? { implementationRoot: options.implementationRoot }
                : {}),
            },
          }
        : {}),
    }),
    artifacts: artifactStatuses,
    ...(context.warnings ? { warnings: context.warnings } : {}),
  };
}
