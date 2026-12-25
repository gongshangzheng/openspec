import * as nodeFs from 'fs';
import { promises as fs } from 'fs';
import path from 'path';
import type { ValidationIssue, ValidationReport } from '../validation/types.js';
import {
  type ParsedStateMachineModel,
  type StateMachineTransition,
  isValidFsmSlug,
  parseStateMachineModel,
  resolveFsmPath,
} from './state-machine-parser.js';

export const MODEL_VIEW_SIDECAR_FILENAME = 'model.view.json';

const PSEUDO_STATE = '[*]';
const DELTA_SECTION_HEADER_PATTERN = /^%%\s*(ADDED|MODIFIED|REMOVED)\s*$/;
const NOTE_MULTI_LINE_PATTERN = /^note\s+(?:right|left)\s+of\s+[A-Za-z0-9_-]+\s*$/i;
const NOTE_SINGLE_LINE_PATTERN = /^note\s+(?:right|left)\s+of\s+[A-Za-z0-9_-]+\s*:/i;
const END_NOTE_PATTERN = /^end\s+note$/i;
const DIRECTION_PATTERN = /^direction\s+(?:LR|RL|TB|TD|BT)$/i;
const STATE_ALIAS_PATTERN = /^state\s+"(?:[^"\\]|\\.)*"\s+as\s+([A-Za-z0-9_-]+)\s*(?:\{)?$/;
const STATE_COMPOSITE_PATTERN = /^state\s+([A-Za-z0-9_-]+)\s*\{$/;
const STATE_SIMPLE_PATTERN = /^state\s+([A-Za-z0-9_-]+)(?:\s*<<(?:choice|fork|join)>>)?$/;
const TRANSITION_PATTERN = /^(\[\*\]|[A-Za-z0-9_-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_-]+)(?:\s*:.*)?$/;
const STATE_LABEL_PATTERN = /^([A-Za-z0-9_-]+)\s*:/;

export type FsmDeltaSection = 'ADDED' | 'MODIFIED' | 'REMOVED';

export interface FsmDeltaEntryBase {
  section: FsmDeltaSection;
  line: number;
}

export interface FsmDeltaStateEntry extends FsmDeltaEntryBase {
  kind: 'state';
  id: string;
}

export interface FsmDeltaTransitionEntry extends FsmDeltaEntryBase {
  kind: 'transition';
  from: string;
  to: string;
  event?: string;
  guard?: string;
}

export type FsmDeltaEntry = FsmDeltaStateEntry | FsmDeltaTransitionEntry;

export interface CheckStateMachineOptions {
  filePath?: string;
  strict?: boolean;
  modelsDir?: string;
  baseModel?: ParsedStateMachineModel;
  baseContent?: string;
}

export interface CheckFsmDeltaOptions {
  filePath?: string;
  strict?: boolean;
  baseModel?: ParsedStateMachineModel;
  baseContent?: string;
}

export interface StateMachineCheckResult extends ValidationReport {
  model: ParsedStateMachineModel;
}

interface ScannedDeltaState {
  id: string;
  line: number;
  section: FsmDeltaSection | null;
}

interface DeltaScanResult {
  hasDeltaSections: boolean;
  sectionByLine: Map<number, FsmDeltaSection | null>;
  explicitStates: ScannedDeltaState[];
}

function summarizeIssues(
  issues: ValidationIssue[],
  strict: boolean,
): ValidationReport {
  const errors = issues.filter((issue) => issue.level === 'ERROR').length;
  const warnings = issues.filter((issue) => issue.level === 'WARNING').length;
  const info = issues.filter((issue) => issue.level === 'INFO').length;

  return {
    valid: strict ? errors === 0 && warnings === 0 : errors === 0,
    issues,
    summary: { errors, warnings, info },
  };
}

function buildReport(
  issues: ValidationIssue[],
  strict: boolean,
  model: ParsedStateMachineModel,
): StateMachineCheckResult {
  return {
    ...summarizeIssues(issues, strict),
    model,
  };
}

export function getTransitionEdgeKey(
  transition: Pick<StateMachineTransition, 'from' | 'event' | 'guard'>,
): string {
  return [transition.from, transition.event ?? '', transition.guard ?? ''].join('\0');
}

export function formatTransitionEdgeKey(
  transition: Pick<StateMachineTransition, 'from' | 'event' | 'guard'>,
): string {
  const event = transition.event ?? '';
  return transition.guard !== undefined
    ? `(${transition.from}, ${event}, ${transition.guard})`
    : `(${transition.from}, ${event})`;
}

function scanDeltaSections(content: string): DeltaScanResult {
  const normalizedContent = content.startsWith('\uFEFF') ? content.slice(1) : content;
  const lines = normalizedContent.split(/\r?\n/);

  const sectionByLine = new Map<number, FsmDeltaSection | null>();
  const explicitStates: ScannedDeltaState[] = [];
  let hasDeltaSections = false;
  let currentSection: FsmDeltaSection | null = null;
  let inNoteBlock = false;

  for (let index = 0; index < lines.length; index++) {
    const lineNumber = index + 1;
    const trimmed = lines[index].trim();

    if (inNoteBlock) {
      if (END_NOTE_PATTERN.test(trimmed)) {
        inNoteBlock = false;
      }
      continue;
    }

    if (trimmed.length === 0) {
      continue;
    }

    const sectionMatch = trimmed.match(DELTA_SECTION_HEADER_PATTERN);
    if (sectionMatch) {
      hasDeltaSections = true;
      currentSection = sectionMatch[1] as FsmDeltaSection;
      sectionByLine.set(lineNumber, currentSection);
      continue;
    }

    sectionByLine.set(lineNumber, currentSection);

    if (
      trimmed.startsWith('%%') ||
      trimmed === 'stateDiagram-v2' ||
      trimmed === '}' ||
      NOTE_SINGLE_LINE_PATTERN.test(trimmed) ||
      DIRECTION_PATTERN.test(trimmed)
    ) {
      continue;
    }

    if (NOTE_MULTI_LINE_PATTERN.test(trimmed)) {
      inNoteBlock = true;
      continue;
    }

    const aliasMatch = trimmed.match(STATE_ALIAS_PATTERN);
    if (aliasMatch) {
      explicitStates.push({ id: aliasMatch[1], line: lineNumber, section: currentSection });
      continue;
    }

    const compositeMatch = trimmed.match(STATE_COMPOSITE_PATTERN);
    if (compositeMatch) {
      explicitStates.push({ id: compositeMatch[1], line: lineNumber, section: currentSection });
      continue;
    }

    const simpleMatch = trimmed.match(STATE_SIMPLE_PATTERN);
    if (simpleMatch) {
      explicitStates.push({ id: simpleMatch[1], line: lineNumber, section: currentSection });
      continue;
    }

    // Transitions are read from ParsedStateMachineModel so guard/event parsing stays in one place.
    if (TRANSITION_PATTERN.test(trimmed)) {
      continue;
    }

    const labelMatch = trimmed.match(STATE_LABEL_PATTERN);
    if (labelMatch) {
      explicitStates.push({ id: labelMatch[1], line: lineNumber, section: currentSection });
    }
  }

  return { hasDeltaSections, sectionByLine, explicitStates };
}

function collectDeltaEntries(
  scan: DeltaScanResult,
  model: ParsedStateMachineModel,
  issues: ValidationIssue[],
): FsmDeltaEntry[] {
  const entries: FsmDeltaEntry[] = [];

  for (const state of scan.explicitStates) {
    if (state.section === null) {
      issues.push({
        level: 'ERROR',
        path: model.filePath,
        line: state.line,
        message: `Delta state "${state.id}" appears outside any "%% ADDED", "%% MODIFIED", or "%% REMOVED" section header.`,
      });
      continue;
    }
    entries.push({
      kind: 'state',
      id: state.id,
      section: state.section,
      line: state.line,
    });
  }

  for (const transition of model.transitions) {
    const section = scan.sectionByLine.get(transition.line) ?? null;
    if (section === null) {
      issues.push({
        level: 'ERROR',
        path: model.filePath,
        line: transition.line,
        message: `Delta transition "${formatTransitionEdgeKey(transition)}" appears outside any "%% ADDED", "%% MODIFIED", or "%% REMOVED" section header.`,
      });
      continue;
    }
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

  return entries;
}

function resolveBaseModel(
  options: { baseModel?: ParsedStateMachineModel; baseContent?: string; filePath?: string },
  issues: ValidationIssue[],
): ParsedStateMachineModel | undefined {
  if (options.baseModel) {
    return options.baseModel;
  }
  if (options.baseContent === undefined) {
    return undefined;
  }
  const parsed = parseStateMachineModel(options.baseContent, {
    filePath: options.filePath,
  });
  issues.push(...parsed.issues);
  return parsed.model;
}

export function checkFsmDeltaEntries(
  entries: readonly FsmDeltaEntry[],
  options?: {
    filePath?: string;
    baseModel?: ParsedStateMachineModel;
  },
): ValidationIssue[] {
  const filePath = options?.filePath ? path.normalize(options.filePath) : 'fsm.mmd';
  const issues: ValidationIssue[] = [];
  const seenStates = new Map<string, { section: FsmDeltaSection; line: number }>();
  const seenTransitions = new Map<string, { section: FsmDeltaSection; line: number }>();

  const baseStateIds = options?.baseModel
    ? new Set(options.baseModel.states.map((state) => state.id))
    : undefined;
  const baseEdgeKeys = options?.baseModel
    ? new Set(options.baseModel.transitions.map(getTransitionEdgeKey))
    : undefined;

  for (const entry of entries) {
    const isState = entry.kind === 'state';
    const key = isState ? entry.id : getTransitionEdgeKey(entry);
    const label = isState ? `state "${entry.id}"` : `transition ${formatTransitionEdgeKey(entry)}`;
    const seen = isState ? seenStates : seenTransitions;
    const previous = seen.get(key);

    if (previous) {
      const cancels =
        (previous.section === 'ADDED' && entry.section === 'REMOVED') ||
        (previous.section === 'REMOVED' && entry.section === 'ADDED');

      const message =
        previous.section === entry.section
          ? `Duplicate delta target ${label} appears multiple times in "%% ${entry.section}" (lines ${previous.line} and ${entry.line}). Each target may appear at most once per delta file.`
          : cancels
            ? `Conflicting delta target ${label} appears in both "%% ${previous.section}" (line ${previous.line}) and "%% ${entry.section}" (line ${entry.line}). Cancelling ADDED/REMOVED entries for the same target are forbidden.`
            : `Conflicting delta target ${label} appears in both "%% ${previous.section}" (line ${previous.line}) and "%% ${entry.section}" (line ${entry.line}). Each target may appear at most once per delta file.`;

      issues.push({
        level: 'ERROR',
        path: filePath,
        line: entry.line,
        message,
      });
      continue;
    }

    seen.set(key, { section: entry.section, line: entry.line });

    const baseKeys = isState ? baseStateIds : baseEdgeKeys;
    if (!baseKeys) {
      continue;
    }

    const existsInBase = baseKeys.has(key);
    if (entry.section === 'ADDED' && existsInBase) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line: entry.line,
        message: `Delta target ${label} in "%% ADDED" already exists in the global FSM. Use "%% MODIFIED" to update it or remove the duplicate declaration.`,
      });
    } else if ((entry.section === 'MODIFIED' || entry.section === 'REMOVED') && !existsInBase) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line: entry.line,
        message: `Delta target ${label} in "%% ${entry.section}" does not exist in the global FSM. Only existing targets can be listed under "%% ${entry.section}".`,
      });
    }
  }

  return issues;
}

export function checkFsmDeltaContent(
  deltaContent: string,
  options?: CheckFsmDeltaOptions,
): ValidationReport {
  const strict = options?.strict ?? false;
  const { model, issues } = parseStateMachineModel(deltaContent, { filePath: options?.filePath });
  const scan = scanDeltaSections(deltaContent);
  const baseModel = resolveBaseModel(
    {
      baseModel: options?.baseModel,
      baseContent: options?.baseContent,
      filePath: options?.filePath,
    },
    issues,
  );

  if (!scan.hasDeltaSections) {
    return summarizeIssues(checkStateMachineGraph(model, { strict, initialIssues: issues }).issues, strict);
  }

  const entries = collectDeltaEntries(scan, model, issues);
  issues.push(
    ...checkFsmDeltaEntries(entries, {
      filePath: model.filePath,
      baseModel,
    }),
  );

  return summarizeIssues(issues, strict);
}

export function checkStateMachineGraph(
  model: ParsedStateMachineModel,
  options?: {
    strict?: boolean;
    initialIssues?: ValidationIssue[];
  },
): StateMachineCheckResult {
  const strict = options?.strict ?? false;
  const issues: ValidationIssue[] = options?.initialIssues ? [...options.initialIssues] : [];

  if (!model.hasDiagramHeader) {
    return buildReport(issues, strict, model);
  }

  const rootInitialTransitions = model.transitions.filter(
    (transition) => transition.scopeId === undefined && transition.from === PSEUDO_STATE,
  );

  if (rootInitialTransitions.length === 0) {
    issues.push({
      level: 'ERROR',
      path: model.filePath,
      line: 1,
      message:
        'Missing initial transition from "[*]". Add at least one top-level "[*] --> <InitialState>" transition.',
    });
  }

  const outgoingByState = new Map<string, string[]>();
  const compositeInitialByParent = new Map<string, string[]>();
  const hasAnyOutgoing = new Set<string>();
  const terminalSources = new Set<string>();
  const seenTransitionKeys = new Map<string, number>();
  const seenDeterminismKeys = new Map<string, { to: string; line: number }>();
  const seenParallelKeys = new Map<string, number>();

  const parentByState = new Map<string, string>();
  for (const state of model.states) {
    if (state.parentId) {
      parentByState.set(state.id, state.parentId);
    }
  }

  for (const transition of model.transitions) {
    const isLabeled = transition.event !== undefined || transition.guard !== undefined;
    const dedupeKey = [
      transition.scopeId ?? '',
      transition.from,
      transition.to,
      transition.event ?? '',
      transition.guard ?? '',
    ].join('\0');

    const previousLine = seenTransitionKeys.get(dedupeKey);
    if (previousLine !== undefined) {
      issues.push({
        level: isLabeled ? 'ERROR' : 'WARNING',
        path: model.filePath,
        line: transition.line,
        message: isLabeled
          ? `Duplicate competing transition "${transition.from} --> ${transition.to}" shares the same (source, event, guard) "${formatTransitionEdgeKey(transition)}" as line ${previousLine}. Distinguish transitions with a "[guard]" or remove the duplicate.`
          : `Duplicate indistinguishable transition "${transition.from} --> ${transition.to}" (matches line ${previousLine}). Distinguish transitions with a "[guard]" or remove the duplicate.`,
      });
    } else {
      seenTransitionKeys.set(dedupeKey, transition.line);

      let hasDeterminismError = false;
      if (isLabeled) {
        const determinismKey = [
          transition.scopeId ?? '',
          transition.from,
          transition.event ?? '',
          transition.guard ?? '',
        ].join('\0');
        const previousTarget = seenDeterminismKeys.get(determinismKey);
        if (previousTarget !== undefined && previousTarget.to !== transition.to) {
          hasDeterminismError = true;
          issues.push({
            level: 'ERROR',
            path: model.filePath,
            line: transition.line,
            message: `Non-deterministic transition "${transition.from} --> ${transition.to}" shares the same (source, event, guard) "${formatTransitionEdgeKey(transition)}" as "${transition.from} --> ${previousTarget.to}" on line ${previousTarget.line}. Distinguish transitions with a "[guard]".`,
          });
        } else if (previousTarget === undefined) {
          seenDeterminismKeys.set(determinismKey, { to: transition.to, line: transition.line });
        }
      }

      if (!hasDeterminismError) {
        const parallelKey = [transition.scopeId ?? '', transition.from, transition.to].join('\0');
        const previousParallelLine = seenParallelKeys.get(parallelKey);
        if (previousParallelLine !== undefined) {
          issues.push({
            level: 'WARNING',
            path: model.filePath,
            line: transition.line,
            message: `Parallel transition "${transition.from} --> ${transition.to}" shares the same (source, target) pair as line ${previousParallelLine}. Verify that these events are distinct and not redundant modeling.`,
          });
        } else {
          seenParallelKeys.set(parallelKey, transition.line);
        }
      }
    }

    if (transition.from === PSEUDO_STATE) {
      if (transition.scopeId && transition.to !== PSEUDO_STATE) {
        const list = compositeInitialByParent.get(transition.scopeId) ?? [];
        list.push(transition.to);
        compositeInitialByParent.set(transition.scopeId, list);
      }
      continue;
    }

    hasAnyOutgoing.add(transition.from);
    if (transition.to === PSEUDO_STATE) {
      terminalSources.add(transition.from);
    } else {
      const list = outgoingByState.get(transition.from) ?? [];
      list.push(transition.to);
      outgoingByState.set(transition.from, list);

      let ancestor = parentByState.get(transition.from);
      const targetParent = parentByState.get(transition.to);
      while (ancestor && ancestor !== targetParent && ancestor !== transition.to) {
        hasAnyOutgoing.add(ancestor);
        ancestor = parentByState.get(ancestor);
      }
    }
  }

  const unguardedByStateEvent = new Map<string, { to: string; line: number }>();
  for (const transition of model.transitions) {
    if (
      transition.from === PSEUDO_STATE ||
      transition.event === undefined ||
      transition.guard !== undefined
    ) {
      continue;
    }
    const key = [transition.scopeId ?? '', transition.from, transition.event].join('\0');
    if (!unguardedByStateEvent.has(key)) {
      unguardedByStateEvent.set(key, { to: transition.to, line: transition.line });
    }
  }
  for (const transition of model.transitions) {
    if (
      transition.from === PSEUDO_STATE ||
      transition.event === undefined ||
      transition.guard === undefined
    ) {
      continue;
    }
    const key = [transition.scopeId ?? '', transition.from, transition.event].join('\0');
    const unguarded = unguardedByStateEvent.get(key);
    if (unguarded && unguarded.to !== transition.to) {
      issues.push({
        level: 'ERROR',
        path: model.filePath,
        line: transition.line,
        message: `Guarded transition "${transition.from} --> ${transition.to}" is shadowed by unguarded transition "${transition.from} --> ${unguarded.to}" (line ${unguarded.line}) for the same state and event "${transition.event}". Each state and event pair must have one unambiguous outcome; make the guard exclusive or remove the unguarded edge.`,
      });
    }
  }

  const reachable = new Set<string>();
  const queue: string[] = [];

  for (const transition of rootInitialTransitions) {
    if (transition.to !== PSEUDO_STATE && !reachable.has(transition.to)) {
      reachable.add(transition.to);
      queue.push(transition.to);
    }
  }

  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    const nextTargets = [
      ...(outgoingByState.get(current) ?? []),
      ...(compositeInitialByParent.get(current) ?? []),
    ];

    for (const target of nextTargets) {
      if (!reachable.has(target)) {
        reachable.add(target);
        queue.push(target);
      }
    }
  }

  const reverseEdges = new Map<string, string[]>();
  const addReverseEdge = (from: string, to: string): void => {
    const list = reverseEdges.get(to) ?? [];
    list.push(from);
    reverseEdges.set(to, list);
  };
  for (const [from, targets] of outgoingByState) {
    for (const to of targets) {
      addReverseEdge(from, to);
    }
  }
  for (const [parent, children] of compositeInitialByParent) {
    for (const child of children) {
      addReverseEdge(parent, child);
    }
  }

  if (rootInitialTransitions.length > 1) {
    const connected = new Set([rootInitialTransitions[0].to]);
    for (const current of connected) {
      for (const adjacent of [
        ...(outgoingByState.get(current) ?? []),
        ...(compositeInitialByParent.get(current) ?? []),
        ...(reverseEdges.get(current) ?? []),
      ]) {
        connected.add(adjacent);
      }
    }
    const disconnected = rootInitialTransitions.find((entry) => !connected.has(entry.to));
    if (disconnected) {
      issues.push({
        level: 'ERROR',
        path: model.filePath,
        line: disconnected.line,
        message: `Initial state "${disconnected.to}" starts a disconnected machine. Use a separate FSM file for each machine.`,
      });
    }
  }

  const canReachTerminal = new Set<string>();
  const terminalQueue: string[] = [];
  for (const source of terminalSources) {
    if (!canReachTerminal.has(source)) {
      canReachTerminal.add(source);
      terminalQueue.push(source);
    }
  }
  for (let head = 0; head < terminalQueue.length; head++) {
    const current = terminalQueue[head];
    for (const predecessor of reverseEdges.get(current) ?? []) {
      if (!canReachTerminal.has(predecessor)) {
        canReachTerminal.add(predecessor);
        terminalQueue.push(predecessor);
      }
    }
  }

  const unreachableStates: typeof model.states = [];
  const deadlockedStates: typeof model.states = [];
  const nonTerminatingStates: typeof model.states = [];
  for (const state of model.states) {
    if (!reachable.has(state.id)) {
      unreachableStates.push(state);
    } else if (!hasAnyOutgoing.has(state.id)) {
      deadlockedStates.push(state);
    } else if (model.metadata.lifecycle === 'terminating' && !canReachTerminal.has(state.id)) {
      nonTerminatingStates.push(state);
    }
  }

  for (const state of unreachableStates) {
    issues.push({
      level: 'ERROR',
      path: model.filePath,
      line: state.line,
      message: `Unreachable isolated state "${state.id}". Connect it from "[*]" or remove the unused state.`,
    });
  }

  for (const state of deadlockedStates) {
    issues.push({
      level: 'ERROR',
      path: model.filePath,
      line: state.line,
      message: `Deadlock non-terminal state "${state.id}" has no outgoing transitions. Add an outgoing transition or an explicit terminal transition "${state.id} --> [*]".`,
    });
  }

  const shouldReportNonTerminating =
    terminalSources.size > 0 || (unreachableStates.length === 0 && deadlockedStates.length === 0);
  if (shouldReportNonTerminating) {
    for (const state of nonTerminatingStates) {
      issues.push({
        level: 'ERROR',
        path: model.filePath,
        line: state.line,
        message: `Non-terminating state "${state.id}" cannot reach a terminal "[*]" state. Break the cycle or add an explicit exit such as "${state.id} --> [*]".`,
      });
    }
  }

  return buildReport(issues, strict, model);
}

export function checkStateMachineModel(
  content: string,
  options?: CheckStateMachineOptions,
): StateMachineCheckResult {
  const strict = options?.strict ?? false;
  const { model, issues } = parseStateMachineModel(content, { filePath: options?.filePath });

  if (options?.modelsDir && isValidFsmSlug(model.metadata.slug)) {
    try {
      resolveFsmPath(options.modelsDir, model.metadata.slug);
    } catch (error) {
      issues.push({
        level: 'ERROR',
        path: model.filePath,
        line: model.metadata.line ?? 1,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const scan = scanDeltaSections(content);
  if (scan.hasDeltaSections) {
    const baseModel = resolveBaseModel(
      {
        baseModel: options?.baseModel,
        baseContent: options?.baseContent,
        filePath: options?.filePath,
      },
      issues,
    );
    const entries = collectDeltaEntries(scan, model, issues);
    issues.push(
      ...checkFsmDeltaEntries(entries, {
        filePath: model.filePath,
        baseModel,
      }),
    );
    return buildReport(issues, strict, model);
  }

  return checkStateMachineGraph(model, { strict, initialIssues: issues });
}

export async function checkStateMachineModelFile(
  filePath: string,
  options?: Omit<CheckStateMachineOptions, 'filePath'>,
): Promise<StateMachineCheckResult> {
  const normalizedPath = path.normalize(filePath);
  const content = await fs.readFile(path.resolve(filePath), 'utf-8');
  return checkStateMachineModel(content, { ...options, filePath: normalizedPath });
}

export function checkForbiddenModelViewSidecar(directoryPath: string): ValidationIssue | null {
  const sidecarPath = path.join(directoryPath, MODEL_VIEW_SIDECAR_FILENAME);
  if (!nodeFs.existsSync(sidecarPath)) {
    return null;
  }

  return {
    level: 'WARNING',
    path: sidecarPath,
    message:
      'Found forbidden "model.view.json" sidecar. Canvas layout preferences are frontend-local state and must not be persisted in change or model directories; delete this file.',
  };
}
