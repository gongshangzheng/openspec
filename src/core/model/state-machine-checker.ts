import * as nodeFs from 'fs';
import { promises as fs } from 'fs';
import path from 'path';
import type { ValidationIssue, ValidationReport } from '../validation/types.js';
import {
  type ParsedStateMachineModel,
  isValidModelTarget,
  parseStateMachineModel,
  resolvePersistentModelPath,
} from './state-machine-parser.js';

export const MODEL_VIEW_SIDECAR_FILENAME = 'model.view.json';

const PSEUDO_STATE = '[*]';

export interface CheckStateMachineOptions {
  filePath?: string;
  strict?: boolean;
  modelsDir?: string;
}

export interface StateMachineCheckResult extends ValidationReport {
  model: ParsedStateMachineModel;
}

function buildReport(
  issues: ValidationIssue[],
  strict: boolean,
  model: ParsedStateMachineModel,
): StateMachineCheckResult {
  const errors = issues.filter((issue) => issue.level === 'ERROR').length;
  const warnings = issues.filter((issue) => issue.level === 'WARNING').length;
  const info = issues.filter((issue) => issue.level === 'INFO').length;

  return {
    valid: strict ? errors === 0 && warnings === 0 : errors === 0,
    issues,
    summary: { errors, warnings, info },
    model,
  };
}

export function checkStateMachineModel(
  content: string,
  options?: CheckStateMachineOptions,
): StateMachineCheckResult {
  const strict = options?.strict ?? false;
  const { model, issues } = parseStateMachineModel(content, { filePath: options?.filePath });

  if (
    model.metadata.scope === 'persistent' &&
    model.metadata.target &&
    isValidModelTarget(model.metadata.target) &&
    options?.modelsDir
  ) {
    try {
      resolvePersistentModelPath(options.modelsDir, model.metadata.target);
    } catch (error) {
      issues.push({
        level: 'ERROR',
        path: model.filePath,
        line: model.metadata.line ?? 1,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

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
  const seenTransitionKeys = new Map<string, number>();
  const seenDeterminismKeys = new Map<string, { to: string; line: number }>();

  const parentByState = new Map<string, string>();
  for (const state of model.states) {
    if (state.parentId) {
      parentByState.set(state.id, state.parentId);
    }
  }

  for (const transition of model.transitions) {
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
        level: 'WARNING',
        path: model.filePath,
        line: transition.line,
        message: `Duplicate indistinguishable transition "${transition.from} --> ${transition.to}" (matches line ${previousLine}). Distinguish transitions with a "[guard]" or remove the duplicate.`,
      });
    } else {
      seenTransitionKeys.set(dedupeKey, transition.line);

      if (transition.event !== undefined || transition.guard !== undefined) {
        const determinismKey = [
          transition.scopeId ?? '',
          transition.from,
          transition.event ?? '',
          transition.guard ?? '',
        ].join('\0');
        const previousTarget = seenDeterminismKeys.get(determinismKey);
        if (previousTarget !== undefined && previousTarget.to !== transition.to) {
          issues.push({
            level: 'WARNING',
            path: model.filePath,
            line: transition.line,
            message: `Non-deterministic transition "${transition.from} --> ${transition.to}" shares the same event and guard as "${transition.from} --> ${previousTarget.to}" on line ${previousTarget.line}. Distinguish transitions with a "[guard]".`,
          });
        } else if (previousTarget === undefined) {
          seenDeterminismKeys.set(determinismKey, { to: transition.to, line: transition.line });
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
    if (transition.to !== PSEUDO_STATE) {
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

  for (const state of model.states) {
    if (!reachable.has(state.id)) {
      issues.push({
        level: 'ERROR',
        path: model.filePath,
        line: state.line,
        message: `Unreachable isolated state "${state.id}". Connect it from "[*]" or remove the unused state.`,
      });
      continue;
    }

    if (!hasAnyOutgoing.has(state.id)) {
      issues.push({
        level: 'WARNING',
        path: model.filePath,
        line: state.line,
        message: `Potential deadlock state "${state.id}" has no outgoing transitions. Add an outgoing transition or an explicit terminal transition "${state.id} --> [*]".`,
      });
    }
  }

  return buildReport(issues, strict, model);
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
