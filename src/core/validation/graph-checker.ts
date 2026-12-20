import { promises as fs } from 'node:fs';
import path from 'node:path';
import { normalizeOrgTaskDispatchPath } from '../org-task-dispatch.js';
import {
  evaluateOrgTaskExecution,
  type OrgTaskExecutionGraph,
} from '../org-task-execution.js';
import {
  groupOrgTaskWaves,
  projectOrgTaskGraph,
  selectRunnableOrgTasks,
  type OrgTaskRunnableCandidate,
  type OrgTaskWave,
} from '../org-task-graph.js';
import { computeOrgTaskSourceSha256 } from '../org-task-graph-store.js';
import {
  OrgTaskParseError,
  parseOrgTasksDocument,
} from '../parsers/org-tasks.js';
import type { ValidationIssue, ValidationReport } from './types.js';

export interface CheckOrgTaskGraphOptions {
  filePath?: string;
  strict?: boolean;
  platform?: NodeJS.Platform;
  reportDegradedWaves?: boolean;
}

export interface OrgTaskGraphCheckResult extends ValidationReport {
  waves: OrgTaskWave[];
}

const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:/u;
const WINDOWS_REWRITABLE_SEGMENT_END = /[ .]$/u;
const GLOB_CHARS = /[*?[\]{}]/u;

function splitExclusionPrefix(declared: string): { pattern: string; excluded: boolean } {
  let bangs = 0;
  while (bangs < declared.length && declared[bangs] === '!') {
    bangs += 1;
  }
  return { pattern: declared.slice(bangs), excluded: bangs % 2 === 1 };
}

function hasBalancedGlobDelimiters(pattern: string): boolean {
  let braceDepth = 0;
  let inBracket = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\' && i + 1 < pattern.length) {
      i += 1;
      continue;
    }
    if (inBracket) {
      if (ch === ']') {
        inBracket = false;
      }
      continue;
    }
    if (ch === '[') {
      inBracket = true;
    } else if (ch === ']') {
      return false;
    } else if (ch === '{') {
      braceDepth += 1;
    } else if (ch === '}') {
      if (braceDepth === 0) return false;
      braceDepth -= 1;
    }
  }
  return braceDepth === 0 && !inBracket;
}

function waveOwnershipKey(normalized: string, platform: NodeJS.Platform): string {
  return platform === 'win32' || platform === 'darwin' ? normalized.toLowerCase() : normalized;
}

function buildReport(
  issues: ValidationIssue[],
  strict: boolean,
  waves: OrgTaskWave[]
): OrgTaskGraphCheckResult {
  const errors = issues.filter((issue) => issue.level === 'ERROR').length;
  const warnings = issues.filter((issue) => issue.level === 'WARNING').length;
  const info = issues.filter((issue) => issue.level === 'INFO').length;

  return {
    valid: strict ? errors === 0 && warnings === 0 : errors === 0,
    issues,
    summary: { errors, warnings, info },
    waves,
  };
}

export function validateOrgTaskFilesSyntax(
  files: readonly string[],
  taskId: string,
  position: string,
  filePath: string,
  line: number
): ValidationIssue[] {
  const normalizedFilePath = path.normalize(filePath);
  const issues: ValidationIssue[] = [];
  const label = position ? `task ${position} (id:${taskId})` : `task id:${taskId}`;

  for (const declared of files) {
    const { pattern } = splitExclusionPrefix(declared);
    if (!pattern) {
      issues.push({
        level: 'ERROR',
        path: normalizedFilePath,
        line,
        message: `Invalid :FILES: entry '${declared}' on ${label}: path pattern must not be empty.`,
      });
      continue;
    }

    if (pattern.includes('\0')) {
      issues.push({
        level: 'ERROR',
        path: normalizedFilePath,
        line,
        message: `Invalid :FILES: entry ${JSON.stringify(declared)} on ${label}: contains a NUL byte.`,
      });
      continue;
    }

    const slashed = pattern.replace(/\\/gu, '/');
    if (slashed.startsWith('/') || slashed.startsWith('~')) {
      issues.push({
        level: 'ERROR',
        path: normalizedFilePath,
        line,
        message: `Invalid :FILES: entry '${declared}' on ${label}: must be repository-relative (absolute or home-prefixed paths are not allowed).`,
      });
      continue;
    }

    if (WINDOWS_DRIVE_PREFIX.test(slashed)) {
      issues.push({
        level: 'ERROR',
        path: normalizedFilePath,
        line,
        message: `Invalid :FILES: entry '${declared}' on ${label}: volume-qualified Windows paths are not allowed.`,
      });
      continue;
    }

    if (!hasBalancedGlobDelimiters(slashed)) {
      issues.push({
        level: 'ERROR',
        path: normalizedFilePath,
        line,
        message: `Invalid :FILES: entry '${declared}' on ${label}: unbalanced glob brackets or braces.`,
      });
      continue;
    }

    const segments = slashed.split('/');
    let segmentProblem: string | undefined;
    for (const segment of segments) {
      if (!segment) {
        segmentProblem = 'contains an empty path segment or trailing slash';
        break;
      }
      if (segment === '.' || segment === '..') {
        segmentProblem = `contains traversal segment '${segment}'`;
        break;
      }
      if (WINDOWS_REWRITABLE_SEGMENT_END.test(segment)) {
        segmentProblem = `ends with a space or dot ('${segment}') that Windows rewrites`;
        break;
      }
    }

    if (segmentProblem) {
      issues.push({
        level: 'ERROR',
        path: normalizedFilePath,
        line,
        message: `Invalid :FILES: entry '${declared}' on ${label}: ${segmentProblem}.`,
      });
    }
  }

  return issues;
}

function collectTransitiveDependencyIds(
  taskId: string,
  execution: OrgTaskExecutionGraph
): Set<string> {
  const result = new Set<string>();
  const startNode = execution.byId.get(taskId);
  if (!startNode) return result;

  const queue: string[] = [...startNode.entry.effectiveDependencies];
  for (let head = 0; head < queue.length; head++) {
    const depId = queue[head];
    if (result.has(depId)) continue;
    result.add(depId);

    const depNode = execution.byId.get(depId);
    if (!depNode) continue;

    for (const leafId of depNode.descendantLeafIds) {
      if (!result.has(leafId)) {
        queue.push(leafId);
      }
    }
    for (const nextDep of depNode.entry.effectiveDependencies) {
      if (!result.has(nextDep)) {
        queue.push(nextDep);
      }
    }
  }

  return result;
}

function extractExactProvableFileKeys(
  task: Pick<OrgTaskRunnableCandidate, 'files'>,
  platform: NodeJS.Platform
): { keys: Map<string, string>; hasPositive: boolean; hasGlob: boolean } {
  const keys = new Map<string, string>();
  let hasPositive = false;
  let hasGlob = false;

  for (const declared of task.files ?? []) {
    const { pattern, excluded } = splitExclusionPrefix(declared);
    if (excluded) continue;
    hasPositive = true;
    if (GLOB_CHARS.test(pattern)) {
      hasGlob = true;
      continue;
    }
    const normalized = normalizeOrgTaskDispatchPath(pattern);
    if (normalized.ok) {
      const key = waveOwnershipKey(normalized.path, platform);
      if (!keys.has(key)) {
        keys.set(key, normalized.path);
      }
    }
  }

  return { keys, hasPositive, hasGlob };
}

export function validateOrgTaskWaveOrder(
  waves: readonly OrgTaskWave[],
  execution: OrgTaskExecutionGraph,
  filePath: string,
  platform: NodeJS.Platform = process.platform
): ValidationIssue[] {
  const normalizedFilePath = path.normalize(filePath);
  const issues: ValidationIssue[] = [];
  const waveIndexByTaskId = new Map<string, number>();

  const lineOf = (orgId: string): number => execution.byId.get(orgId)?.line ?? 1;

  for (let wavePos = 0; wavePos < waves.length; wavePos++) {
    const wave = waves[wavePos];
    if (wave.tasks.length === 0) {
      issues.push({
        level: 'ERROR',
        path: normalizedFilePath,
        line: 1,
        message: `Wave ${wave.index} is empty; every execution wave must contain at least one task.`,
      });
      continue;
    }

    for (const task of wave.tasks) {
      const previousWave = waveIndexByTaskId.get(task.orgId);
      if (previousWave !== undefined) {
        issues.push({
          level: 'ERROR',
          path: normalizedFilePath,
          line: lineOf(task.orgId),
          message: `Task ${task.position} (id:${task.orgId}) appears in both wave ${previousWave + 1} and wave ${wavePos + 1}.`,
        });
      } else {
        waveIndexByTaskId.set(task.orgId, wavePos);
      }
    }
  }

  for (let wavePos = 0; wavePos < waves.length; wavePos++) {
    const wave = waves[wavePos];
    const fileOwnerByKey = new Map<string, { displayPath: string; task: OrgTaskRunnableCandidate }>();
    const resourceOwnerByName = new Map<string, OrgTaskRunnableCandidate>();

    for (const task of wave.tasks) {
      const taskLine = lineOf(task.orgId);
      const transitiveDeps = collectTransitiveDependencyIds(task.orgId, execution);
      for (const depId of transitiveDeps) {
        const depWavePos = waveIndexByTaskId.get(depId);
        if (depWavePos !== undefined && depWavePos >= wavePos) {
          issues.push({
            level: 'ERROR',
            path: normalizedFilePath,
            line: taskLine,
            message: `Cross-wave dependency order conflict: task ${task.position} (id:${task.orgId}) in wave ${wave.index} depends on id:${depId} scheduled in wave ${waves[depWavePos].index}.`,
          });
        }
      }

      const { keys } = extractExactProvableFileKeys(task, platform);
      for (const [key, displayPath] of keys) {
        const existing = fileOwnerByKey.get(key);
        if (existing && existing.task.orgId !== task.orgId) {
          issues.push({
            level: 'ERROR',
            path: normalizedFilePath,
            line: taskLine,
            message: `Wave ${wave.index} mutex violation: overlapping file '${displayPath}' claimed by task ${existing.task.position} (id:${existing.task.orgId}) and task ${task.position} (id:${task.orgId}).`,
          });
        } else if (!existing) {
          fileOwnerByKey.set(key, { displayPath, task });
        }
      }

      for (const resource of task.resources ?? []) {
        const existing = resourceOwnerByName.get(resource);
        if (existing && existing.orgId !== task.orgId) {
          issues.push({
            level: 'ERROR',
            path: normalizedFilePath,
            line: taskLine,
            message: `Wave ${wave.index} mutex violation: shared resource '${resource}' claimed by task ${existing.position} (id:${existing.orgId}) and task ${task.position} (id:${task.orgId}).`,
          });
        } else if (!existing) {
          resourceOwnerByName.set(resource, task);
        }
      }
    }
  }

  return issues;
}

export function checkOrgTaskGraph(
  content: string,
  options?: CheckOrgTaskGraphOptions
): OrgTaskGraphCheckResult {
  const filePath = options?.filePath ? path.normalize(options.filePath) : 'tasks.org';
  const strict = options?.strict ?? false;
  const platform = options?.platform ?? process.platform;
  const reportDegradedWaves = options?.reportDegradedWaves ?? true;
  const issues: ValidationIssue[] = [];

  let doc;
  try {
    doc = parseOrgTasksDocument(content, filePath);
  } catch (error) {
    if (error instanceof OrgTaskParseError) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line: error.line,
        message: error.message,
      });
      return buildReport(issues, strict, []);
    }
    issues.push({
      level: 'ERROR',
      path: filePath,
      line: 1,
      message: error instanceof Error ? error.message : String(error),
    });
    return buildReport(issues, strict, []);
  }

  const execution = evaluateOrgTaskExecution(doc);

  for (const diagnostic of execution.diagnostics) {
    if (diagnostic.code === 'dangling_dependency') {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line: diagnostic.line,
        message: diagnostic.message,
      });
    } else {
      const cycleLine = diagnostic.path[0]?.line ?? diagnostic.members[0]?.line ?? 1;
      issues.push({
        level: 'ERROR',
        path: filePath,
        line: cycleLine,
        message: diagnostic.message,
      });
    }
  }

  for (const structure of doc.tasks) {
    if (!structure.task.files) continue;
    const filesProp = structure.propertyDrawer?.properties.find((prop) => prop.key === 'FILES');
    const line = filesProp ? filesProp.line + 1 : structure.task.line;
    issues.push(
      ...validateOrgTaskFilesSyntax(
        structure.task.files,
        structure.task.id,
        structure.task.position ?? '',
        filePath,
        line
      )
    );
  }

  const projected = projectOrgTaskGraph(doc, {
    execution,
    sourcePath: filePath,
    sourceSha256: computeOrgTaskSourceSha256(content),
  });
  const runnable = selectRunnableOrgTasks(projected);
  const waves = groupOrgTaskWaves(runnable, { platform });

  issues.push(...validateOrgTaskWaveOrder(waves, execution, filePath, platform));

  const runnableCount = runnable.startable.length + runnable.resumable.length;
  if (reportDegradedWaves && runnableCount >= 2 && waves.length > 1) {
    for (const wave of waves) {
      for (const task of wave.tasks) {
        const taskLine = execution.byId.get(task.orgId)?.line ?? 1;
        const { hasPositive, hasGlob } = extractExactProvableFileKeys(task, platform);
        if (!hasPositive) {
          issues.push({
            level: 'INFO',
            path: filePath,
            line: taskLine,
            message: `Task ${task.position} (id:${task.orgId}) declares no exact :FILES: paths; scheduled into serial wave ${wave.index} because write-scope disjointness cannot be proven.`,
          });
        } else if (hasGlob) {
          issues.push({
            level: 'INFO',
            path: filePath,
            line: taskLine,
            message: `Task ${task.position} (id:${task.orgId}) uses glob :FILES: patterns; scheduled into serial wave ${wave.index} because exact file ownership cannot be proven disjoint.`,
          });
        }
      }
    }
  }

  return buildReport(issues, strict, waves);
}

export async function checkOrgTaskGraphFile(
  filePath: string,
  options?: Omit<CheckOrgTaskGraphOptions, 'filePath'>
): Promise<OrgTaskGraphCheckResult> {
  const normalizedPath = path.normalize(filePath);
  const content = await fs.readFile(path.resolve(filePath), 'utf-8');
  return checkOrgTaskGraph(content, { ...options, filePath: normalizedPath });
}
