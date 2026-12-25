import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  formatFsmEdgeMatchKey,
  getFsmEdgeMatchKey,
  isValidFsmSlug,
  parseStateMachineModel,
  resolveFsmPath,
  type FsmDeltaBucket,
  type FsmDeltaSection,
  type FsmLifecycle,
  type ParsedStateMachineModel,
  type PathContainmentApi,
  type StateMachineCheckResult,
  type StateMachineNode,
  type StateMachineNote,
  type StateMachineTransition,
} from './model/index.js';
import {
  checkFsmDeltaEntries,
  checkStateMachineGraph,
  type FsmDeltaEntry,
} from './model/state-machine-checker.js';
import type { ValidationIssue } from './validation/types.js';
import { FileSystemUtils } from '../utils/file-system.js';

export const FSMS_DIR_NAME = 'fsms';
export const LEGACY_MODELS_DIR_NAME = 'models';
export const LEGACY_MODEL_FILENAME = 'model.mmd';

const TRANSIENT_RENAME_DELAYS_MS = [15, 30, 60] as const;
const DELTA_SECTION_LINE_PATTERN = /^%%\s*(ADDED|MODIFIED|REMOVED)\s*$/;
const NOTE_MULTI_LINE_PATTERN = /^note\s+(?:right|left)\s+of\s+[A-Za-z0-9_-]+\s*$/i;
const END_NOTE_PATTERN = /^end\s+note$/i;
export const FSM_VALIDATION_RULE_VERSION = '2026-12-24:slug-lifecycle:2';

export interface ResolveFsmPathOptions {
  pathApi?: PathContainmentApi;
  openspecDir?: string;
}

export interface DiscoveredFsmFile {
  slug: string;
  filePath: string;
  relativePath: string;
}

export interface FsmPromotionPlan {
  sourcePath: string;
  relativeSourcePath: string;
  slug: string;
  targetPath: string;
  fsmsDir: string;
  exists: boolean;
  content: Buffer;
  sourceSha256: string;
}

export interface PlanModelPromotionOptions {
  openspecDir?: string;
  pathApi?: PathContainmentApi;
}

export interface FsmPromotionSnapshot {
  targetPath: string;
  fsmsDir: string;
  existed: boolean;
  createdFsmsDir: boolean;
  previousContent?: Buffer;
  previousMode?: number;
  writtenContent: Buffer;
}

export interface FsmPromotionTransaction {
  readonly plan: FsmPromotionPlan;
  readonly applied: boolean;
  readonly snapshot?: FsmPromotionSnapshot;
  apply: () => Promise<FsmPromotionSnapshot>;
  rollback: () => Promise<void>;
}

export interface ValidateChangeFsmOptions {
  filePath: string;
  slug: string;
  fsmsDir?: string;
  strict?: boolean;
}

export interface ValidateChangeFsmResult extends StateMachineCheckResult {
  mergedContent?: string;
  baselineSha256: string;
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

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) {
      return false;
    }
    throw error;
  }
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

export function resolveSafeFsmPath(
  fsmsDir: string,
  slug: string,
  options?: ResolveFsmPathOptions
): string {
  if (options?.pathApi === undefined && options?.openspecDir !== undefined) {
    FileSystemUtils.assertPathWithinAllowingLinkedLeaf(options.openspecDir, fsmsDir);
  }
  return resolveFsmPath(fsmsDir, slug, options?.pathApi);
}

export async function checkLegacyModelInputs(
  changeDir: string,
  fsmsDir?: string
): Promise<ValidationIssue[]> {
  const issues: ValidationIssue[] = [];

  const legacyChangeModelFile = path.join(changeDir, LEGACY_MODEL_FILENAME);
  if (await pathExists(legacyChangeModelFile)) {
    issues.push({
      level: 'ERROR',
      path: LEGACY_MODEL_FILENAME,
      line: 1,
      message:
        'Legacy "model.mmd" is no longer supported. Move the file to "fsms/<slug>.mmd" and update its header to "%% tspec-fsm: mode=<full|delta> slug=<kebab-id> lifecycle=<terminating|persistent>".',
    });
  }

  const legacyChangeModelsDir = path.join(changeDir, LEGACY_MODELS_DIR_NAME);
  if (await pathExists(legacyChangeModelsDir)) {
    issues.push({
      level: 'ERROR',
      path: LEGACY_MODELS_DIR_NAME,
      line: 1,
      message:
        'Legacy "models/" directory is no longer supported in a change. Move FSM files to "fsms/<slug>.mmd" and update headers to "%% tspec-fsm: mode=<full|delta> slug=<kebab-id> lifecycle=<terminating|persistent>".',
    });
  }

  if (fsmsDir !== undefined) {
    const legacyGlobalModelsDir = path.join(path.dirname(fsmsDir), LEGACY_MODELS_DIR_NAME);
    if (await pathExists(legacyGlobalModelsDir)) {
      issues.push({
        level: 'ERROR',
        path: legacyGlobalModelsDir,
        line: 1,
        message: `Legacy "models/" directory is no longer supported ("${legacyGlobalModelsDir}"). Move global FSM files to "fsms/<name>.mmd".`,
      });
    }
  }

  return issues;
}

export async function discoverChangeFsmFiles(changeDir: string): Promise<DiscoveredFsmFile[]> {
  const changeFsmsDir = path.join(changeDir, FSMS_DIR_NAME);
  let entries;
  try {
    entries = await fs.readdir(changeFsmsDir, { withFileTypes: true });
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) {
      return [];
    }
    throw error;
  }

  const files: DiscoveredFsmFile[] = [];
  for (const entry of entries) {
    if (path.extname(entry.name).toLowerCase() !== '.mmd') {
      continue;
    }
    const slug = entry.name.slice(0, -4);
    files.push({
      slug,
      filePath: path.join(changeFsmsDir, entry.name),
      relativePath: path.join(FSMS_DIR_NAME, entry.name),
    });
  }

  files.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
  return files;
}

function hasDeltaSectionHeaders(content: string): boolean {
  const lines = (content.startsWith('\uFEFF') ? content.slice(1) : content).split(/\r?\n/);
  let inNoteBlock = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (inNoteBlock) {
      if (END_NOTE_PATTERN.test(trimmed)) {
        inNoteBlock = false;
      }
      continue;
    }
    if (NOTE_MULTI_LINE_PATTERN.test(trimmed)) {
      inNoteBlock = true;
      continue;
    }
    if (DELTA_SECTION_LINE_PATTERN.test(trimmed)) {
      return true;
    }
  }
  return false;
}

function buildDeltaEntriesFromModel(model: ParsedStateMachineModel): FsmDeltaEntry[] {
  if (!model.delta) {
    return [];
  }

  const entries: FsmDeltaEntry[] = [];
  const buckets: Array<[FsmDeltaSection, FsmDeltaBucket]> = [
    ['ADDED', model.delta.added],
    ['MODIFIED', model.delta.modified],
    ['REMOVED', model.delta.removed],
  ];

  for (const [section, bucket] of buckets) {
    for (const state of bucket.states) {
      entries.push({ kind: 'state', id: state.id, section, line: state.line });
    }
    for (const transition of bucket.transitions) {
      entries.push({
        kind: 'transition',
        from: transition.from,
        to: transition.to,
        ...(transition.event !== undefined ? { event: transition.event } : {}),
        ...(transition.guard !== undefined ? { guard: transition.guard } : {}),
        section,
        line: transition.line,
      });
    }
  }

  return entries;
}

function cloneState(state: StateMachineNode): StateMachineNode {
  return {
    id: state.id,
    label: state.label,
    line: state.line,
    ...(state.description !== undefined ? { description: state.description } : {}),
    ...(state.parentId !== undefined ? { parentId: state.parentId } : {}),
    ...(state.isComposite ? { isComposite: true } : {}),
  };
}

function cloneTransition(transition: StateMachineTransition): StateMachineTransition {
  return {
    from: transition.from,
    to: transition.to,
    line: transition.line,
    ...(transition.rawLabel !== undefined ? { rawLabel: transition.rawLabel } : {}),
    ...(transition.event !== undefined ? { event: transition.event } : {}),
    ...(transition.guard !== undefined ? { guard: transition.guard } : {}),
    ...(transition.effect !== undefined ? { effect: transition.effect } : {}),
    ...(transition.note !== undefined ? { note: transition.note } : {}),
    ...(transition.scopeId !== undefined ? { scopeId: transition.scopeId } : {}),
  };
}

function cloneNote(note: StateMachineNote): StateMachineNote {
  return {
    targetId: note.targetId,
    position: note.position,
    text: note.text,
    line: note.line,
    endLine: note.endLine,
  };
}

export function applyFsmDeltaToBaseline(
  deltaModel: ParsedStateMachineModel,
  baseModel: ParsedStateMachineModel | undefined,
  slug: string,
  filePath: string
): { model: ParsedStateMachineModel; issues: ValidationIssue[] } {
  const entries = buildDeltaEntriesFromModel(deltaModel);
  const issues = checkFsmDeltaEntries(entries, { filePath, baseModel });
  if (issues.some((issue) => issue.level === 'ERROR') || !deltaModel.delta) {
    return { model: deltaModel, issues };
  }

  const stateMap = new Map<string, StateMachineNode>();
  for (const state of baseModel?.states ?? []) {
    stateMap.set(state.id, cloneState(state));
  }

  const transitions: StateMachineTransition[] = (baseModel?.transitions ?? []).map(cloneTransition);
  let notes: StateMachineNote[] = (baseModel?.notes ?? []).map(cloneNote);
  const removedStateIds = new Set<string>();

  const lifecycle: FsmLifecycle = baseModel?.metadata.lifecycle ?? deltaModel.metadata.lifecycle;
  if (baseModel && baseModel.metadata.lifecycle !== deltaModel.metadata.lifecycle) {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line: deltaModel.metadata.line ?? 1,
      message: `FSM lifecycle mismatch: baseline "${baseModel.metadata.lifecycle}" and delta "${deltaModel.metadata.lifecycle}" must be identical.`,
    });
  }

  for (const state of deltaModel.delta.removed.states) {
    removedStateIds.add(state.id);
    stateMap.delete(state.id);
    notes = notes.filter((note) => note.targetId !== state.id);
  }

  for (const state of deltaModel.delta.modified.states) {
    const existing = stateMap.get(state.id);
    const updated = cloneState(state);
    if (updated.description === undefined && existing?.description !== undefined) {
      updated.description = existing.description;
    }
    stateMap.set(state.id, updated);
  }

  for (const state of deltaModel.delta.added.states) {
    stateMap.set(state.id, cloneState(state));
  }

  const removedEdgeKeys = new Set(deltaModel.delta.removed.transitions.map(getFsmEdgeMatchKey));
  const keptTransitions = transitions.filter(
    (transition) => !removedEdgeKeys.has(getFsmEdgeMatchKey(transition))
  );

  const modifiedByKey = new Map(
    deltaModel.delta.modified.transitions.map((transition) => [
      getFsmEdgeMatchKey(transition),
      cloneTransition(transition),
    ])
  );
  const mergedTransitions = keptTransitions.map((transition) => {
    const key = getFsmEdgeMatchKey(transition);
    return modifiedByKey.get(key) ?? transition;
  });

  for (const transition of deltaModel.delta.added.transitions) {
    mergedTransitions.push(cloneTransition(transition));
  }

  for (const note of deltaModel.notes) {
    if (note.deltaSection === 'REMOVED') {
      notes = notes.filter(
        (existing) =>
          !(existing.targetId === note.targetId && existing.text === note.text)
      );
    } else if (note.deltaSection === 'MODIFIED') {
      notes = notes.filter((existing) => existing.targetId !== note.targetId);
      notes.push(cloneNote(note));
    } else if (note.deltaSection === 'ADDED') {
      notes.push(cloneNote(note));
    }
  }

  for (const transition of mergedTransitions) {
    for (const endpoint of [transition.from, transition.to]) {
      if (endpoint === '[*]') {
        continue;
      }
      if (removedStateIds.has(endpoint)) {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line: transition.line,
          message: `Removed state "${endpoint}" is still referenced by transition ${formatFsmEdgeMatchKey(transition)} --> ${transition.to}. Remove or update that transition in the same delta.`,
        });
        continue;
      }
      if (!stateMap.has(endpoint)) {
        stateMap.set(endpoint, {
          id: endpoint,
          label: endpoint,
          line: transition.line,
          ...(transition.scopeId ? { parentId: transition.scopeId } : {}),
        });
      }
    }
  }

  return {
    model: {
      filePath,
      hasDiagramHeader:
        Boolean(baseModel?.hasDiagramHeader) ||
        stateMap.size > 0 ||
        mergedTransitions.length > 0,
      metadata: {
        mode: 'full',
        slug,
        lifecycle,
        explicit: true,
      },
      ...((deltaModel.direction ?? baseModel?.direction)
        ? { direction: deltaModel.direction ?? baseModel?.direction }
        : {}),
      states: Array.from(stateMap.values()),
      transitions: mergedTransitions,
      notes,
    },
    issues,
  };
}

function escapeQuotedLabel(label: string): string {
  return label.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function formatTransitionLabel(transition: StateMachineTransition): string | undefined {
  if (transition.rawLabel !== undefined) {
    const trimmed = transition.rawLabel.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  const parts: string[] = [];
  if (transition.event !== undefined) {
    parts.push(transition.event);
  }
  if (transition.guard !== undefined) {
    parts.push(`[${transition.guard}]`);
  }
  if (transition.effect !== undefined) {
    parts.push(`/ ${transition.effect}`);
  }
  if (transition.note !== undefined) {
    parts.push(`# ${transition.note}`);
  }
  return parts.length > 0 ? parts.join(' ') : undefined;
}

export function renderCleanFsmMermaid(
  model: ParsedStateMachineModel,
  slug: string
): string {
  const lines: string[] = [];
  lines.push(
    `%% tspec-fsm: mode=full slug=${slug} lifecycle=${model.metadata.lifecycle}`
  );
  lines.push('stateDiagram-v2');
  if (model.direction) {
    lines.push(`    direction ${model.direction}`);
  }

  const statesByParent = new Map<string | undefined, StateMachineNode[]>();
  for (const state of model.states) {
    const list = statesByParent.get(state.parentId) ?? [];
    list.push(state);
    statesByParent.set(state.parentId, list);
  }

  const transitionsByScope = new Map<string | undefined, StateMachineTransition[]>();
  for (const transition of model.transitions) {
    const list = transitionsByScope.get(transition.scopeId) ?? [];
    list.push(transition);
    transitionsByScope.set(transition.scopeId, list);
  }

  const emitScope = (scopeId: string | undefined, indent: string): void => {
    for (const state of statesByParent.get(scopeId) ?? []) {
      const hasAlias = state.label !== state.id;
      if (state.isComposite) {
        lines.push(
          hasAlias
            ? `${indent}state "${escapeQuotedLabel(state.label)}" as ${state.id} {`
            : `${indent}state ${state.id} {`
        );
        emitScope(state.id, `${indent}    `);
        lines.push(`${indent}}`);
      } else if (hasAlias) {
        lines.push(`${indent}state "${escapeQuotedLabel(state.label)}" as ${state.id}`);
      } else {
        lines.push(`${indent}state ${state.id}`);
      }
    }

    for (const transition of transitionsByScope.get(scopeId) ?? []) {
      const label = formatTransitionLabel(transition);
      lines.push(
        label !== undefined
          ? `${indent}${transition.from} --> ${transition.to} : ${label}`
          : `${indent}${transition.from} --> ${transition.to}`
      );
    }
  };

  emitScope(undefined, '    ');

  for (const note of model.notes) {
    if (!note.text.includes('\n')) {
      lines.push(`    note ${note.position} of ${note.targetId} : ${note.text}`);
    } else {
      lines.push(`    note ${note.position} of ${note.targetId}`);
      for (const noteLine of note.text.split('\n')) {
        lines.push(noteLine.length > 0 ? `        ${noteLine}` : '');
      }
      lines.push('    end note');
    }
  }

  return `${lines.join('\n')}\n`;
}

export async function validateChangeFsmFile(
  content: string,
  options: ValidateChangeFsmOptions
): Promise<ValidateChangeFsmResult> {
  const strict = options.strict ?? false;
  const parsed = parseStateMachineModel(content, { filePath: options.filePath });
  const issues: ValidationIssue[] = [...parsed.issues];
  const { model } = parsed;

  if (!isValidFsmSlug(options.slug)) {
    issues.push({
      level: 'ERROR',
      path: model.filePath,
      line: 1,
      message: `Invalid FSM filename slug "${options.slug}": must be lowercase kebab-case without path separators, drive prefixes, or traversal segments.`,
    });
  } else if (options.slug === 'model') {
    issues.push({
      level: 'ERROR',
      path: model.filePath,
      line: 1,
      message:
        'Legacy filename "model.mmd" is no longer supported. Rename the file to "fsms/<name>.mmd".',
    });
  }

  if (!issues.some((issue) => issue.level === 'ERROR') && model.metadata.slug !== options.slug) {
    issues.push({
      level: 'ERROR',
      path: model.filePath,
      line: model.metadata.line ?? 1,
      message: `FSM header slug "${model.metadata.slug}" does not match filename "${options.slug}.mmd". Align the header slug and filename.`,
    });
  }

  let baselineContent: string | undefined;
  let baselinePath: string | undefined;
  let baselineSha256 = 'absent';

  if (options.fsmsDir && isValidFsmSlug(options.slug) && options.slug !== 'model') {
    try {
      baselinePath = resolveSafeFsmPath(options.fsmsDir, options.slug);
    } catch (error) {
      issues.push({
        level: 'ERROR',
        path: model.filePath,
        line: model.metadata.line ?? 1,
        message: error instanceof Error ? error.message : String(error),
      });
    }

    if (baselinePath) {
      try {
        const baselineBytes = await fs.readFile(baselinePath);
        baselineSha256 = sha256Hex(baselineBytes);
        baselineContent = baselineBytes.toString('utf-8');
      } catch (error) {
        if (!isErrorCode(error, 'ENOENT')) {
          issues.push({
            level: 'ERROR',
            path: baselinePath,
            line: 1,
            message: `Could not read global FSM baseline "${baselinePath}": ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      }
    }
  }

  let effectiveModel = model;
  let mergedContent: string | undefined;

  if (model.metadata.mode === 'delta') {
    let baseModel: ParsedStateMachineModel | undefined;
    if (baselineContent !== undefined && baselinePath !== undefined) {
      const parsedBase = parseStateMachineModel(baselineContent, { filePath: baselinePath });
      if (parsedBase.issues.some((issue) => issue.level === 'ERROR')) {
        issues.push(...parsedBase.issues);
      } else {
        baseModel = parsedBase.model;
      }
    }

    const applied = applyFsmDeltaToBaseline(model, baseModel, options.slug, model.filePath);
    issues.push(...applied.issues);

    const hasPreGraphErrors = issues.some((issue) => issue.level === 'ERROR');
    if (hasPreGraphErrors) {
      const errors = issues.filter((issue) => issue.level === 'ERROR').length;
      const warnings = issues.filter((issue) => issue.level === 'WARNING').length;
      const info = issues.filter((issue) => issue.level === 'INFO').length;
      return {
        valid: false,
        issues,
        summary: { errors, warnings, info },
        model: applied.model,
        baselineSha256,
      };
    }

    effectiveModel = applied.model;
    const graphResult = checkStateMachineGraph(effectiveModel, { strict, initialIssues: issues });
    mergedContent = renderCleanFsmMermaid(effectiveModel, options.slug);
    return {
      ...graphResult,
      mergedContent,
      baselineSha256,
    };
  }

  const graphResult = checkStateMachineGraph(effectiveModel, { strict, initialIssues: issues });
  if (!hasDeltaSectionHeaders(content)) {
    mergedContent = content;
  }
  return {
    ...graphResult,
    ...(mergedContent !== undefined ? { mergedContent } : {}),
    baselineSha256,
  };
}

export async function planFsmPromotions(
  changeDir: string,
  fsmsDir: string,
  options?: PlanModelPromotionOptions
): Promise<FsmPromotionPlan[]> {
  const legacyIssues = await checkLegacyModelInputs(changeDir, fsmsDir);
  if (legacyIssues.length > 0) {
    throw new Error(legacyIssues.map((issue) => issue.message).join(' '));
  }

  const discovered = await discoverChangeFsmFiles(changeDir);
  const plans: FsmPromotionPlan[] = [];

  for (const file of discovered) {
    const stat = await fs.lstat(file.filePath);
    FileSystemUtils.assertPathWithin(changeDir, file.filePath);
    const resolvedStat = stat.isSymbolicLink() ? await fs.stat(file.filePath) : stat;
    if (!resolvedStat.isFile()) {
      throw new Error(`Expected "${file.filePath}" to be a regular file.`);
    }

    const sourceBytes = await fs.readFile(file.filePath);
    const contentText = sourceBytes.toString('utf-8');
    const targetPath = resolveSafeFsmPath(fsmsDir, file.slug, {
      pathApi: options?.pathApi,
      openspecDir: options?.openspecDir,
    });

    const validation = await validateChangeFsmFile(contentText, {
      filePath: file.relativePath,
      slug: file.slug,
      fsmsDir: options?.pathApi === undefined ? fsmsDir : undefined,
      strict: false,
    });
    const errors = validation.issues.filter((issue) => issue.level === 'ERROR');
    if (errors.length > 0) {
      throw new Error(
        `Cannot merge "${file.relativePath}": ${errors.map((issue) => issue.message).join('; ')}`
      );
    }

    if (validation.mergedContent === undefined || hasDeltaSectionHeaders(validation.mergedContent)) {
      throw new Error(
        `Merged FSM output for "${file.relativePath}" is missing or still contains delta section headers.`
      );
    }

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
    plans.push({
      sourcePath: file.filePath,
      relativeSourcePath: file.relativePath,
      slug: file.slug,
      targetPath,
      fsmsDir: activePath.resolve(fsmsDir),
      exists,
      content: Buffer.from(validation.mergedContent, 'utf-8'),
      sourceSha256: sha256Hex(sourceBytes),
    });
  }

  return plans;
}

export function createFsmPromotionTransaction(
  plan: FsmPromotionPlan,
  options?: { openspecDir?: string }
): FsmPromotionTransaction {
  let applied = false;
  let snapshot: FsmPromotionSnapshot | undefined;

  return {
    plan,
    get applied() {
      return applied;
    },
    get snapshot() {
      return snapshot;
    },
    async apply(): Promise<FsmPromotionSnapshot> {
      if (applied && snapshot) {
        return snapshot;
      }

      const verifiedTarget = resolveSafeFsmPath(plan.fsmsDir, plan.slug, {
        openspecDir: options?.openspecDir,
      });
      if (verifiedTarget !== plan.targetPath) {
        throw new Error(
          `FSM promotion path changed unexpectedly: expected ${plan.targetPath}, got ${verifiedTarget}.`
        );
      }

      const currentSourceBytes = await fs.readFile(plan.sourcePath);
      if (sha256Hex(currentSourceBytes) !== plan.sourceSha256) {
        throw new Error(
          `FSM file "${plan.sourcePath}" changed before archive could merge it.`
        );
      }

      let fsmsDirExisted = true;
      try {
        await fs.lstat(plan.fsmsDir);
        const resolvedFsmsStat = await fs.stat(plan.fsmsDir);
        if (!resolvedFsmsStat.isDirectory()) {
          throw new Error(`FSMs path is not a directory: ${plan.fsmsDir}`);
        }
      } catch (error) {
        if (isErrorCode(error, 'ENOENT')) {
          fsmsDirExisted = false;
        } else {
          throw error;
        }
      }

      let existed = false;
      let previousContent: Buffer | undefined;
      let previousMode: number | undefined;
      if (fsmsDirExisted) {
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

      const createdFsmsDir = !fsmsDirExisted;
      if (createdFsmsDir) {
        await fs.mkdir(plan.fsmsDir, { recursive: true });
      }

      try {
        await writeFileAtomically(plan.targetPath, plan.content, previousMode);
      } catch (error) {
        if (createdFsmsDir) {
          await fs.rmdir(plan.fsmsDir).catch(() => undefined);
        }
        throw error;
      }

      snapshot = {
        targetPath: plan.targetPath,
        fsmsDir: plan.fsmsDir,
        existed,
        createdFsmsDir,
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
          } else if (currentSnapshot.createdFsmsDir) {
            await fs.rmdir(currentSnapshot.fsmsDir).catch(() => undefined);
          }
          applied = false;
          return;
        }
        throw error;
      }

      if (currentStat.isSymbolicLink() || !currentStat.isFile()) {
        throw new Error(
          `FSM promotion rollback would overwrite a concurrent change at ${currentSnapshot.targetPath}.`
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
          `FSM promotion rollback would overwrite a concurrent change at ${currentSnapshot.targetPath}.`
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
        if (currentSnapshot.createdFsmsDir) {
          await fs.rmdir(currentSnapshot.fsmsDir).catch(() => undefined);
        }
      }

      applied = false;
    },
  };
}
