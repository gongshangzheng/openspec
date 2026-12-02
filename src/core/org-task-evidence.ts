import { createHash } from 'node:crypto';
import { OrgDocument } from './parsers/org-structure.js';
import type { OrgTask, OrgTasksDocument } from './parsers/org-tasks.js';

export const ORG_TASK_WRITABLE_EVIDENCE_RESULTS = [
  'pass',
  'fail',
  'partial',
  'blocked',
] as const;

export const ORG_TASK_EVIDENCE_RESULTS = [
  ...ORG_TASK_WRITABLE_EVIDENCE_RESULTS,
  'reopened',
] as const;

export type OrgTaskWritableEvidenceResult =
  (typeof ORG_TASK_WRITABLE_EVIDENCE_RESULTS)[number];
export type OrgTaskEvidenceResult = (typeof ORG_TASK_EVIDENCE_RESULTS)[number];

export interface OrgTaskEvidenceRecord {
  result: OrgTaskEvidenceResult;
  criteriaSha256: string;
  recordedAt?: string;
  heading: string;
  summary: string;
  body: string;
  line: number;
  matchesCurrentCriteria: boolean;
}

export type OrgTaskEvidenceStatus =
  | 'missing_criteria'
  | 'missing_evidence'
  | 'stale_evidence'
  | 'latest_not_pass'
  | 'verified_pass';

export interface OrgTaskEvidenceEvaluation {
  taskId: string;
  state: OrgTask['state'];
  line: number;
  criteriaSha256: string | null;
  status: OrgTaskEvidenceStatus;
  records: OrgTaskEvidenceRecord[];
  latestMatchingRecord?: OrgTaskEvidenceRecord;
  latestPassRecord?: OrgTaskEvidenceRecord;
  validPass: boolean;
}

export type OrgTaskReadinessIssueCode =
  | 'empty_tasks'
  | 'incomplete_task'
  | 'missing_criteria'
  | 'missing_evidence'
  | 'stale_evidence'
  | 'latest_evidence_not_pass'
  | 'unsatisfied_dependency'
  | 'unfinished_children'
  | 'invalid_cancellation';

export interface OrgTaskReadinessIssue {
  code: OrgTaskReadinessIssueCode;
  taskId?: string;
  line?: number;
  message: string;
  dependencies?: string[];
  currentCriteriaSha256?: string | null;
  latestPassCriteriaSha256?: string;
  latestResult?: OrgTaskEvidenceResult;
}

export interface OrgTaskReadinessEntry extends OrgTaskEvidenceEvaluation {
  dependencies: string[];
  unsatisfiedDependencies: string[];
  unfinishedChildren?: string[];
  canSummarize?: boolean;
  ready: boolean;
}

export interface OrgTasksReadiness {
  ready: boolean;
  total: number;
  doneCount: number;
  verifiedDoneCount: number;
  cancelledCount?: number;
  closedCount?: number;
  tasks: OrgTaskReadinessEntry[];
  issues: OrgTaskReadinessIssue[];
}

const VALID_EVIDENCE_RESULT_SET = new Set<string>(ORG_TASK_EVIDENCE_RESULTS);
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export function isOrgTaskWritableEvidenceResult(
  value: string
): value is OrgTaskWritableEvidenceResult {
  return (ORG_TASK_WRITABLE_EVIDENCE_RESULTS as readonly string[]).includes(value);
}

export function normalizeOrgTaskCriteria(criteria: string): string {
  return criteria
    .replace(/\r\n|\r/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .trim();
}

export function computeCriteriaSha256(criteria: string): string | null {
  const normalized = normalizeOrgTaskCriteria(criteria);
  if (!normalized) return null;
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function extractEvidenceSummary(headingTitle: string): string {
  const stripped = headingTitle
    .replace(/^\[[a-z]+\][ \t]+/i, '')
    .replace(/^\d{4}-\d{2}-\d{2}T\S+[ \t]*/i, '')
    .trim();
  return stripped || headingTitle.trim();
}

function isOrgTasksDocument(
  tasksOrDoc: readonly OrgTask[] | OrgTasksDocument
): tasksOrDoc is OrgTasksDocument {
  return !Array.isArray(tasksOrDoc);
}

export function parseOrgTaskEvidenceRecords(
  evidence: string | undefined,
  currentCriteriaSha256: string | null,
  baseLineOffset = 0
): OrgTaskEvidenceRecord[] {
  if (!evidence) return [];

  const doc = new OrgDocument(evidence);
  const records: OrgTaskEvidenceRecord[] = [];

  for (const heading of doc.roots) {
    const directEnd = heading.children[0]?.index ?? heading.end;
    let cursor = heading.index + 1;
    while (
      cursor < directEnd &&
      /^\s*(?:(?:CLOSED|SCHEDULED|DEADLINE):.*)?$/.test(doc.lines[cursor])
    ) {
      cursor++;
    }

    if (cursor >= directEnd || !/^\s*:PROPERTIES:\s*$/i.test(doc.visible[cursor])) {
      continue;
    }

    cursor++;
    const properties = new Map<string, string>();
    let closed = false;
    while (cursor < directEnd) {
      if (/^\s*:END:\s*$/i.test(doc.visible[cursor])) {
        closed = true;
        cursor++;
        break;
      }
      const match = /^\s*:([\w_-]+):[ \t]*(.*)$/.exec(doc.visible[cursor]);
      if (match) {
        properties.set(match[1].toUpperCase(), match[2].trim());
      }
      cursor++;
    }

    if (!closed) continue;

    const rawResult = properties.get('RESULT')?.toLowerCase() ?? '';
    const rawSha = properties.get('CRITERIA_SHA256')?.toLowerCase() ?? '';
    if (!VALID_EVIDENCE_RESULT_SET.has(rawResult) || !SHA256_HEX_PATTERN.test(rawSha)) {
      continue;
    }

    const result = rawResult as OrgTaskEvidenceResult;
    const recordedAt = properties.get('RECORDED_AT') || undefined;
    const body = doc.lines.slice(cursor, heading.end).join('\n').trim();

    records.push({
      result,
      criteriaSha256: rawSha,
      ...(recordedAt !== undefined ? { recordedAt } : {}),
      heading: heading.title,
      summary: extractEvidenceSummary(heading.title),
      body,
      line: baseLineOffset + heading.index + 1,
      matchesCurrentCriteria:
        currentCriteriaSha256 !== null && rawSha === currentCriteriaSha256,
    });
  }

  return records;
}

export function evaluateOrgTaskEvidence(
  task: OrgTask,
  baseLineOffset = 0
): OrgTaskEvidenceEvaluation {
  const criteriaSha256 = computeCriteriaSha256(task.criteria);
  const records = parseOrgTaskEvidenceRecords(task.evidence, criteriaSha256, baseLineOffset);

  let latestMatchingRecord: OrgTaskEvidenceRecord | undefined;
  let latestPassRecord: OrgTaskEvidenceRecord | undefined;
  for (const record of records) {
    if (record.matchesCurrentCriteria) latestMatchingRecord = record;
    if (record.result === 'pass') latestPassRecord = record;
  }

  let status: OrgTaskEvidenceStatus;
  if (criteriaSha256 === null) {
    status = 'missing_criteria';
  } else if (latestMatchingRecord?.result === 'pass') {
    status = 'verified_pass';
  } else if (latestMatchingRecord !== undefined) {
    status = 'latest_not_pass';
  } else if (records.length > 0) {
    status = 'stale_evidence';
  } else {
    status = 'missing_evidence';
  }

  return {
    taskId: task.id,
    state: task.state,
    line: task.line,
    criteriaSha256,
    status,
    records,
    ...(latestMatchingRecord ? { latestMatchingRecord } : {}),
    ...(latestPassRecord ? { latestPassRecord } : {}),
    validPass: status === 'verified_pass',
  };
}

export function evaluateOrgTasksReadiness(
  tasksOrDoc: readonly OrgTask[] | OrgTasksDocument
): OrgTasksReadiness {
  const entries: Array<{ task: OrgTask; evidenceBaseLineOffset: number }> = isOrgTasksDocument(
    tasksOrDoc
  )
    ? tasksOrDoc.tasks.map((structure) => ({
        task: structure.task,
        evidenceBaseLineOffset:
          structure.sections.find((section) => section.kind === 'evidence')?.contentStartLine ?? 0,
      }))
    : tasksOrDoc.map((task) => ({ task, evidenceBaseLineOffset: 0 }));

  if (entries.length === 0) {
    return {
      ready: false,
      total: 0,
      doneCount: 0,
      verifiedDoneCount: 0,
      tasks: [],
      issues: [
        {
          code: 'empty_tasks',
          message: 'No Org tasks have been defined.',
        },
      ],
    };
  }

  const evaluations = entries.map(({ task, evidenceBaseLineOffset }) => ({
    task,
    evaluation: evaluateOrgTaskEvidence(task, evidenceBaseLineOffset),
  }));
  const evalById = new Map(evaluations.map((item) => [item.task.id, item]));
  const readinessMemo = new Map<string, boolean>();
  const childrenById = new Map<string, OrgTask[]>();
  for (const { task } of entries) {
    if (!task.parentId) continue;
    const children = childrenById.get(task.parentId) ?? [];
    children.push(task);
    childrenById.set(task.parentId, children);
  }
  const hasCancellation = (task: OrgTask) => task.state === 'CANCELLED' && Boolean(task.cancellation?.trim());
  function prerequisites(task: OrgTask): string[] {
    const ids = new Set(task.dependencies);
    for (let parentId = task.parentId; parentId;) {
      const parent = evalById.get(parentId)?.task;
      if (!parent) break;
      for (const id of parent.dependencies) ids.add(id);
      parentId = parent.parentId;
    }
    return [...ids];
  }

  const isTaskReady = (taskId: string, visiting: Set<string>): boolean => {
    const cached = readinessMemo.get(taskId);
    if (cached !== undefined) return cached;
    if (visiting.has(taskId)) return false;

    const item = evalById.get(taskId);
    if (!item || item.task.state !== 'DONE') {
      readinessMemo.set(taskId, false);
      return false;
    }

    visiting.add(taskId);
    const children = childrenById.get(taskId) ?? [];
    const childResults = children.map((child) => isTaskReady(child.id, visiting));
    const canDeliver = item.evaluation.criteriaSha256 !== null
      ? item.evaluation.validPass
      : childResults.includes(true);
    const ready = canDeliver && children.every((child, index) => childResults[index] || hasCancellation(child))
      && prerequisites(item.task).every((depId) => isTaskReady(depId, visiting));
    visiting.delete(taskId);
    readinessMemo.set(taskId, ready);
    return ready;
  };

  const issues: OrgTaskReadinessIssue[] = [];
  const taskReadinessEntries: OrgTaskReadinessEntry[] = [];

  for (const { task, evaluation } of evaluations) {
    const cancelled = hasCancellation(task);
    const children = childrenById.get(task.id) ?? [];
    const unsatisfiedDependencies = (cancelled ? [] : prerequisites(task)).filter((depId) => {
      const dep = evalById.get(depId);
      if (!dep) return true;
      return !isTaskReady(depId, new Set([task.id]));
    });
    const taskReady = isTaskReady(task.id, new Set());
    const unfinishedChildren = children.filter((child) => !hasCancellation(child) && !isTaskReady(child.id, new Set([task.id]))).map((child) => child.id);
    const canSummarize = children.length > 0 && evaluation.criteriaSha256 === null && unfinishedChildren.length === 0
      && children.some((child) => isTaskReady(child.id, new Set([task.id]))) && unsatisfiedDependencies.length === 0;

    if (task.state === 'CANCELLED' && !cancelled) {
      issues.push({ code: 'invalid_cancellation', taskId: task.id, line: task.line, message: `Task '${task.id}' is missing a cancellation record.` });
    }
    if (!cancelled && evaluation.criteriaSha256 === null && children.length === 0) {
      issues.push({
        code: 'missing_criteria',
        taskId: task.id,
        line: task.line,
        message: `Task '${task.id}' (line ${task.line}) is missing acceptance criteria.`,
      });
    }

    if (task.state !== 'DONE' && !cancelled) {
      issues.push({
        code: 'incomplete_task',
        taskId: task.id,
        line: task.line,
        message: `Task '${task.id}' (line ${task.line}) is ${task.state === 'TODO' ? 'still TODO' : task.state}.`,
      });
    } else if (!cancelled && !evaluation.validPass && evaluation.criteriaSha256 !== null) {
      if (evaluation.status === 'stale_evidence') {
        issues.push({
          code: 'stale_evidence',
          taskId: task.id,
          line: task.line,
          currentCriteriaSha256: evaluation.criteriaSha256,
          ...(evaluation.latestPassRecord
            ? { latestPassCriteriaSha256: evaluation.latestPassRecord.criteriaSha256 }
            : {}),
          message: `Task '${task.id}' (line ${task.line}) has stale evidence because its acceptance criteria changed (current SHA-256: ${evaluation.criteriaSha256}).`,
        });
      } else if (evaluation.status === 'latest_not_pass') {
        issues.push({
          code: 'latest_evidence_not_pass',
          taskId: task.id,
          line: task.line,
          currentCriteriaSha256: evaluation.criteriaSha256,
          ...(evaluation.latestMatchingRecord
            ? { latestResult: evaluation.latestMatchingRecord.result }
            : {}),
          message: `Task '${task.id}' (line ${task.line}) has latest matching evidence '${evaluation.latestMatchingRecord?.result ?? 'unknown'}', not 'pass'.`,
        });
      } else {
        issues.push({
          code: 'missing_evidence',
          taskId: task.id,
          line: task.line,
          currentCriteriaSha256: evaluation.criteriaSha256,
          message: `Task '${task.id}' (line ${task.line}) is marked DONE without passing verification evidence for the current criteria.`,
        });
      }
    }

    if (task.state === 'DONE' && children.length && (unfinishedChildren.length || (evaluation.criteriaSha256 === null && !canSummarize))) {
      issues.push({ code: 'unfinished_children', taskId: task.id, line: task.line, message: `Task '${task.id}' cannot be verified from its child tasks.` });
    }
    if (unsatisfiedDependencies.length > 0) {
      issues.push({
        code: 'unsatisfied_dependency',
        taskId: task.id,
        line: task.line,
        dependencies: unsatisfiedDependencies,
        message: `Task '${task.id}' (line ${task.line}) has unsatisfied dependencies: ${unsatisfiedDependencies.join(', ')}.`,
      });
    }

    taskReadinessEntries.push({
      ...evaluation,
      dependencies: [...task.dependencies],
      unsatisfiedDependencies,
      ...(children.length ? { unfinishedChildren, canSummarize } : {}),
      ready: taskReady,
    });
  }

  const doneCount = evaluations.filter(({ task }) => task.state === 'DONE').length;
  const verifiedDoneCount = taskReadinessEntries.filter((entry) => entry.ready).length;
  const total = taskReadinessEntries.length;
  const cancelledCount = evaluations.filter(({ task }) => hasCancellation(task)).length;

  return {
    ready: total > 0 && verifiedDoneCount + cancelledCount === total && issues.length === 0,
    total,
    doneCount,
    verifiedDoneCount,
    ...(evaluations.some(({ task }) => task.position !== undefined) ? { cancelledCount, closedCount: verifiedDoneCount + cancelledCount } : {}),
    tasks: taskReadinessEntries,
    issues,
  };
}
