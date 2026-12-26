/**
 * `tspec doctor` (slice 3.6): the root-scoped relationship-health
 * report. Read-only — it answers "are the roots this work relates to
 * available on this machine?" and never clones, syncs, or repairs.
 */
import {
  resolveRootForCommand,
  withStoreFlag,
  type ResolvedOpenSpecRoot,
} from '../core/root-selection.js';
import { readOptionalStoreMetadataState } from '../core/store/foundation.js';
import { gitOriginUrl, gitTrackingDrift, isGitRepositoryAtRoot } from '../core/store/git.js';
import {
  classifyOpenSpecDir,
  readProjectConfig,
  resolveConfigFilePath,
} from '../core/project-config.js';
import { findRepoPlanningRootSync } from '../core/planning-home.js';
import { resolvePlanningDir } from '../core/project-dir.js';
import { gatherRelationshipData } from './shared-gather.js';
import {
  inspectRelationships,
  type InspectRelationshipsInput,
  type RelationshipHealth,
} from '../core/relationship-health.js';
import { emitFailure, printJson } from './shared-output.js';
import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import {
  assembleWorkingSet,
  buildCodeWorkspaceJson,
  isAvailableMember,
  type WorkingSet,
  type WorkingSetMember,
} from '../core/working-set.js';
import { StoreError } from '../core/store/errors.js';
import { resolveSchemaForChange } from '../utils/change-metadata.js';
import { resolveSchemaArtifactFormat } from '../utils/change-utils.js';
import { resolveArtifactOutputPath, resolveSchema } from '../core/artifact-graph/index.js';
import { OrgDocument } from '../core/parsers/org-structure.js';
import { ORG_TASK_MODEL_DIRECTIVE } from '../core/parsers/org-tasks.js';
import { FileSystemUtils } from '../utils/file-system.js';
import { validateChangeExists } from './workflow/shared.js';
import { sanitizeInline } from '../core/references.js';

const FAILURE_PAYLOAD = { root: null, store: null, references: [] };

export interface ChangeTaskModelDiagnostic {
  severity: 'error';
  code: 'legacy_openspec_task_model' | 'missing_org_tasks_file';
  message: string;
  target: 'tasks';
  path: string;
  line?: number;
  declaredValue: string | null;
  fix: string;
}

export interface ChangeTaskModelReport {
  name: string;
  tasksPath: string;
  status: ChangeTaskModelDiagnostic[];
}

function legacyTaskModelFix(declaredValue: string): string {
  if (declaredValue === 'workflow-v1') {
    return `Replace #+OPENSPEC_TASK_MODEL with #+${ORG_TASK_MODEL_DIRECTIVE}: workflow-v1, and set or keep task_model: workflow-v1 in .openspec.yaml.`;
  }
  if (declaredValue === '') {
    return `Replace #+OPENSPEC_TASK_MODEL with #+${ORG_TASK_MODEL_DIRECTIVE}: <value>; do not keep the legacy directive.`;
  }
  return `Replace #+OPENSPEC_TASK_MODEL with #+${ORG_TASK_MODEL_DIRECTIVE}: workflow-v1; do not keep the legacy directive.`;
}

async function gatherChangeTaskModelReport(
  root: ResolvedOpenSpecRoot,
  changeName: string
): Promise<ChangeTaskModelReport> {
  const change = await validateChangeExists(changeName, root.path, root.changesDir, {
    newChangeHint: withStoreFlag(root, 'tspec change new <name>'),
  });
  const changeDir = path.join(root.changesDir, change);
  const schemaName = resolveSchemaForChange(changeDir, undefined, root.path);
  if (resolveSchemaArtifactFormat(schemaName, root.path) !== 'org') {
    throw new Error(`Change '${change}' uses schema '${schemaName}' and does not use the Org workflow.`);
  }
  const schema = resolveSchema(schemaName, root.path);
  const tracks = schema.apply?.tracks;
  const artifact = tracks
    ? schema.artifacts.find((item) => item.generates === tracks)
    : schema.artifacts.find((item) => item.id === 'tasks');
  if (!artifact || !artifact.generates.toLowerCase().endsWith('.org')) {
    throw new Error('The Org workflow must track an .org tasks file');
  }
  const sourcePath = resolveArtifactOutputPath(changeDir, artifact.generates);
  const tasksPath = FileSystemUtils.toPosixPath(path.relative(root.path, sourcePath));

  let content: string;
  try {
    content = await fsPromises.readFile(sourcePath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        name: change,
        tasksPath,
        status: [
          {
            severity: 'error',
            code: 'missing_org_tasks_file',
            message: 'Org task file is missing',
            target: 'tasks',
            path: tasksPath,
            declaredValue: null,
            fix: `Create ${tasksPath} with a #+${ORG_TASK_MODEL_DIRECTIVE}: workflow-v1 declaration.`,
          },
        ],
      };
    }
    throw error;
  }

  const legacy = new OrgDocument(content).keywords.find(
    (entry) => entry.key === 'OPENSPEC_TASK_MODEL'
  );
  if (!legacy) {
    return { name: change, tasksPath, status: [] };
  }
  const declaredValue = sanitizeInline(legacy.value);
  return {
    name: change,
    tasksPath,
    status: [
      {
        severity: 'error',
        code: 'legacy_openspec_task_model',
        message:
          declaredValue === ''
            ? 'legacy #+OPENSPEC_TASK_MODEL directive has no declared value'
            : `legacy #+OPENSPEC_TASK_MODEL directive declares '${declaredValue}'`,
        target: 'tasks',
        path: tasksPath,
        line: legacy.line,
        declaredValue: declaredValue === '' ? null : declaredValue,
        fix: legacyTaskModelFix(declaredValue),
      },
    ],
  };
}

async function gatherHealth(
  root: ResolvedOpenSpecRoot
): Promise<{ health: RelationshipHealth; declaredReferenceCount: number; workingSet: WorkingSet }> {
  const data = await gatherRelationshipData(root);
  const {
    registrySnapshot,
    projectConfig,
    referenceEntries,
    rootInspection,
  } = data;
  const registryUnreadable = registrySnapshot.unreadable;

  const input: InspectRelationshipsInput = {
    root,
    rootHealthy: rootInspection.healthy,
    rootStatus: rootInspection.diagnostics,
    referenceEntries,
    registryUnreadable,
  };

  // Store facts for store-backed roots (explicit --store, a declared
  // pointer, or the global default).
  // Missing/invalid metadata never reaches here: store resolution
  // verifies identity first and fails with the existing taxonomy
  // (recorded amendment - corrupt store.yaml is an exit-1 resolution
  // failure, not a health finding).
  if (root.storeId) {
    const metadata = await readOptionalStoreMetadataState(root.path).catch(() => null);
    // git -C walks UP the tree: probing a non-repo store nested inside
    // another repo would record the ENCLOSING repo's origin (and drift).
    const isRepo = await isGitRepositoryAtRoot(root.path);
    const [originUrl, drift] = isRepo
      ? await Promise.all([gitOriginUrl(root.path), gitTrackingDrift(root.path)])
      : [null, null];
    input.storeFacts = {
      id: root.storeId,
      metadataPresent: metadata !== null,
      metadataValid: metadata !== null,
      ...(metadata?.remote ? { canonicalRemote: metadata.remote } : {}),
      ...(originUrl ? { originUrl } : {}),
      ...(drift ? { drift } : {}),
    };
  }

  // The 3.2 both-shapes wrong turn, structured — including a malformed
  // pointer value, which the resolver is silent about on planning-shaped
  // roots.
  if (root.source === 'nearest') {
    const { hasPlanningShape, pointer } = classifyOpenSpecDir(root.path);
    if (hasPlanningShape && pointer.filePath) {
      if (pointer.value !== undefined) {
        input.bothShapesPointer = { value: pointer.value, filePath: pointer.filePath };
      } else if (pointer.malformed) {
        input.malformedPointer = { filePath: pointer.filePath, reason: pointer.malformed };
      }
    }
  }

  // The 3.4-recorded inert-pointer wrong turn: the resolved root is the
  // STORE; re-walk to the pointer directory and read ITS config.
  if (root.source === 'declared') {
    const pointerRoot = findRepoPlanningRootSync(process.cwd());
    if (pointerRoot) {
      const pointerConfig = readProjectConfig(pointerRoot);
      const fields: string[] = [];
      if (pointerConfig?.references?.length) fields.push('references');
      if (pointerConfig?.adapters !== undefined) fields.push('adapters');
      if (fields.length > 0) {
        const filePath =
          resolveConfigFilePath(pointerRoot) ??
          path.join(pointerRoot, resolvePlanningDir(), 'config.yaml');
        input.inertPointerDeclarations = { filePath, fields };
      }
    }
  }

  const health = inspectRelationships(input);
  const workingSet = assembleWorkingSet({
    root,
    referenceEntries,
    topLevelStatus: health.status,
  });
  return {
    health,
    declaredReferenceCount: projectConfig?.references?.length ?? 0,
    workingSet,
  };
}

function printDiagnosticLines(prefix: string, status: { message: string; fix?: string }[]): void {
  for (const entry of status) {
    console.log(`${prefix}- ${entry.message}`);
    if (entry.fix) {
      console.log(`${prefix}  Fix: ${entry.fix}`);
    }
  }
}

function printEntrySection<T extends { status: { message: string; fix?: string }[] }>(
  title: string,
  entries: T[],
  emptyLine: string,
  okLine: (entry: T) => string,
  idOf: (entry: T) => string
): void {
  console.log('');
  console.log(title);
  if (entries.length === 0) {
    console.log(`  ${emptyLine}`);
    return;
  }
  for (const entry of entries) {
    if (entry.status.length === 0) {
      console.log(`  - ${okLine(entry)}`);
      continue;
    }
    for (const diagnostic of entry.status) {
      console.log(`  - ${idOf(entry)}: ${diagnostic.message}`);
      if (diagnostic.fix) {
        console.log(`    Fix: ${diagnostic.fix}`);
      }
    }
  }
}

function printHumanHealth(health: RelationshipHealth, declaredReferenceCount: number): void {
  console.log('Doctor');
  console.log('');
  console.log('Root');
  console.log(`  Location: ${health.root.path}`);
  console.log(`  OpenSpec root: ${health.root.healthy ? 'ok' : 'unhealthy'}`);
  if (health.store) {
    const metadataNote = health.store.metadata.valid ? 'metadata ok' : 'metadata invalid';
    console.log(`  Store: ${health.store.id} (${metadataNote})`);
  }
  printDiagnosticLines('  ', [...health.root.status, ...(health.store?.status ?? [])]);

  // "(none declared)" must never lie: self-references are omitted from
  // the index, so an emptied-by-omission list gets its own line.
  const referencesEmptyLine =
    health.references.length === 0 && declaredReferenceCount > 0
      ? '(declared references all resolve to this root)'
      : '(none declared)';
  printEntrySection(
    'References',
    health.references,
    referencesEmptyLine,
    (entry) => `${entry.store_id}: ok${entry.root ? ` (${entry.root})` : ''}`,
    (entry) => entry.store_id
  );

  for (const entry of health.status) {
    console.log('');
    console.log(`Note: ${entry.message}`);
    if (entry.fix) {
      console.log(`Fix: ${entry.fix}`);
    }
  }
}

function memberLine(member: WorkingSetMember): string {
  return `  ${member.id}  ${member.path}`;
}

function printHumanWorkingSet(workingSet: WorkingSet, declaredReferenceCount: number): void {
  const rootLabel = workingSet.root.store_id ?? path.basename(workingSet.root.path);
  console.log(`Working context for ${rootLabel} (${workingSet.root.path})`);
  console.log('');
  const availableStores = workingSet.members.filter(
    (member) => member.role === 'referenced_store' && isAvailableMember(member)
  );
  const unavailable = workingSet.members.filter((member) => !isAvailableMember(member));

  if (availableStores.length > 0) {
    console.log('Referenced stores');
    for (const member of availableStores) {
      console.log(memberLine(member));
      if (member.fetch) {
        console.log(`    Fetch: ${member.fetch}`);
      }
    }
  }

  if (workingSet.members.length === 0) {
    console.log(
      declaredReferenceCount > 0
        ? 'Declared references all resolve to this root; the working set is this root alone.'
        : 'No references declared; the working set is this root alone.'
    );
  }

  if (unavailable.length > 0 || workingSet.status.length > 0) {
    console.log('');
    console.log('Not available on this machine');
    for (const member of unavailable) {
      if (member.status.length === 0) {
        console.log(`  - ${member.id}`);
        continue;
      }
      for (const diagnostic of member.status) {
        console.log(`  - ${member.id}: ${diagnostic.message}`);
        if (diagnostic.fix) {
          console.log(`    Fix: ${diagnostic.fix}`);
        }
      }
    }
    for (const diagnostic of workingSet.status) {
      console.log(`  Note: ${diagnostic.message}`);
      if (diagnostic.fix) {
        console.log(`  Fix: ${diagnostic.fix}`);
      }
    }
  }
}

function printHumanChangeTaskModel(report: ChangeTaskModelReport): void {
  console.log('');
  console.log('Change');
  console.log(`  Name: ${report.name}`);
  console.log(`  Tasks: ${report.tasksPath}`);
  if (report.status.length === 0) {
    console.log('  Legacy task model declaration: none');
    return;
  }
  for (const diagnostic of report.status) {
    const location =
      diagnostic.line !== undefined ? `${diagnostic.path}:${diagnostic.line}` : diagnostic.path;
    console.log(`  - ${location}: ${diagnostic.message}`);
    console.log(`    Fix: ${diagnostic.fix}`);
  }
}

function writeCodeWorkspace(workingSet: WorkingSet, outputPath: string, force: boolean): void {
  const resolved = path.resolve(outputPath);
  if (fs.existsSync(resolved) && !force) {
    throw new StoreError(
      `Refusing to overwrite ${resolved}.`,
      'context_file_exists',
      {
        target: 'context.output',
        fix: 'Pass --force to overwrite, or choose a different path.',
      }
    );
  }
  const parent = path.dirname(resolved);
  if (!fs.existsSync(parent)) {
    throw new StoreError(
      `Output directory does not exist: ${parent}.`,
      'context_output_dir_missing',
      { target: 'context.output', fix: 'Create the directory first, or choose another path.' }
    );
  }
  const rootName = workingSet.root.store_id ?? path.basename(workingSet.root.path);
  fs.writeFileSync(resolved, buildCodeWorkspaceJson(workingSet, rootName));
}

export interface DoctorOptions {
  store?: string;
  change?: string;
  json?: boolean;
  codeWorkspace?: string;
  force?: boolean;
}

export async function doctorCommand(options: DoctorOptions): Promise<void> {
  try {
    if (options.change !== undefined && options.codeWorkspace !== undefined) {
      throw new Error('Use --change or --code-workspace, not both.');
    }
    const root = await resolveRootForCommand(
      { store: options.store },
      { json: options.json, failurePayload: FAILURE_PAYLOAD, allowImplicitRoot: false }
    );
    if (!root) {
      return;
    }

    const { health, declaredReferenceCount, workingSet } = await gatherHealth(root);
    const changeReport =
      options.change !== undefined ? await gatherChangeTaskModelReport(root, options.change) : undefined;

    if (options.json) {
      if (options.codeWorkspace) {
        writeCodeWorkspace(workingSet, options.codeWorkspace, options.force === true);
      }
      printJson({ ...health, workingSet, ...(changeReport ? { change: changeReport } : {}) });
      if (changeReport && changeReport.status.length > 0) {
        process.exitCode = 1;
      }
      return;
    }
    printHumanHealth(health, declaredReferenceCount);
    console.log('');
    printHumanWorkingSet(workingSet, declaredReferenceCount);
    if (changeReport) {
      printHumanChangeTaskModel(changeReport);
    }
    if (options.codeWorkspace) {
      writeCodeWorkspace(workingSet, options.codeWorkspace, options.force === true);
    }
    if (changeReport && changeReport.status.length > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    emitFailure(options.json, FAILURE_PAYLOAD, error, 'doctor_failed');
  }
}
