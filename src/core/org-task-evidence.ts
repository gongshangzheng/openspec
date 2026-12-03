import { createHash } from 'node:crypto';
import { OrgDocument } from './parsers/org-structure.js';
import type { OrgTask, OrgTasksDocument } from './parsers/org-tasks.js';
import {
  evaluateOrgTaskExecution,
  type OrgTaskDeliveryReason,
  type OrgTaskEntryBlocker,
  type OrgTaskExecutionGraph,
  type OrgTaskExecutionRole,
  type OrgTaskSubtreeSummary,
} from './org-task-execution.js';
import type {
  PersistedOrgTaskEvidenceSummary,
  PersistedOrgTaskGraph,
} from './org-task-graph-store.js';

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
  | 'aborted_task'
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

export interface OrgTaskParentReadinessEntry {
  taskId: string;
  position?: string;
  state: OrgTask['state'];
  line: number;
  dependencies: string[];
  unsatisfiedDependencies: string[];
  childIds: string[];
  undeliveredChildIds: string[];
  delivered: boolean;
  closed: boolean;
  reason: OrgTaskDeliveryReason;
  summary: OrgTaskSubtreeSummary;
}

export interface OrgTaskReadinessEntry extends OrgTaskEvidenceEvaluation {
  position?: string;
  dependencies: string[];
  unsatisfiedDependencies: string[];
  cancelled?: boolean;
  closed?: boolean;
  delivered?: boolean;
  ready: boolean;
}

export interface OrgTaskGraphReadinessEntry extends PersistedOrgTaskEvidenceSummary {
  taskId: string;
  state: OrgTask['state'];
  line: number;
  position?: string;
  dependencies: string[];
  unsatisfiedDependencies: string[];
  cancelled?: boolean;
  closed?: boolean;
  delivered?: boolean;
  ready: boolean;
}

export interface OrgTasksReadinessBase<TEntry> {
  ready: boolean;
  total: number;
  doneCount: number;
  verifiedDoneCount: number;
  cancelledCount?: number;
  abortedCount: number;
  closedCount?: number;
  tasks: TEntry[];
  parents?: OrgTaskParentReadinessEntry[];
  issues: OrgTaskReadinessIssue[];
}

export type OrgTasksReadiness = OrgTasksReadinessBase<OrgTaskReadinessEntry>;
export type OrgTasksGraphReadiness = OrgTasksReadinessBase<OrgTaskGraphReadinessEntry>;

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

export function hasValidOrgTaskCancellation(task: OrgTask): boolean {
  return task.state === 'CANCELLED' && Boolean(task.cancellation?.trim());
}

function toOrgTasksDocument(tasks: readonly OrgTask[]): OrgTasksDocument {
  return {
    sourcePath: 'tasks.org',
    taskModel: 'leaf-v1',
    hasBom: false,
    eol: '\n',
    trailingNewline: true,
    firstHeadingLine: 0,
    lines: [],
    tasks: tasks.map((task) => ({
      task,
      level: 1,
      startLine: task.line,
      endLine: task.line + 1,
      headingLine: task.line,
      planningEndLine: task.line,
      directBodyStartLine: task.line,
      directBodyEndLine: task.line,
      sections: [],
      subheadings: [],
    })),
  };
}

interface ReadinessEvaluationNode {
  taskId: string;
  position: string;
  line: number;
  state: OrgTask['state'];
  role: OrgTaskExecutionRole;
  childIds: readonly string[];
  entry: {
    ownDependencies: readonly string[];
    blockedBy: readonly OrgTaskEntryBlocker[];
  };
  delivery: {
    delivered: boolean;
    closed: boolean;
    cancelled: boolean;
    reason: OrgTaskDeliveryReason;
    undeliveredChildIds: readonly string[];
  };
  summary: OrgTaskSubtreeSummary;
  evidenceSummary?: PersistedOrgTaskEvidenceSummary;
  fullEvidence?: OrgTaskEvidenceEvaluation;
}

function evaluateReadinessNodes<TEntry>(
  nodes: readonly ReadinessEvaluationNode[],
  summary: OrgTaskSubtreeSummary,
  mapEntry: (
    node: ReadinessEvaluationNode,
    state: { unsatisfiedDependencies: string[]; cancelled: boolean }
  ) => TEntry
): OrgTasksReadinessBase<TEntry> {
  if (nodes.length === 0) {
    return {
      ready: false,
      total: 0,
      doneCount: 0,
      verifiedDoneCount: 0,
      cancelledCount: 0,
      abortedCount: 0,
      closedCount: 0,
      tasks: [],
      issues: [
        {
          code: 'empty_tasks',
          message: 'No Org tasks have been defined.',
        },
      ],
    };
  }

  const byId = new Map(nodes.map((node) => [node.taskId, node]));
  const issues: OrgTaskReadinessIssue[] = [];
  const taskReadinessEntries: TEntry[] = [];
  const parentEntries: OrgTaskParentReadinessEntry[] = [];
  let doneCount = 0;
  let abortedCount = 0;

  for (const node of nodes) {
    if (node.role === 'parent') {
      parentEntries.push({
        taskId: node.taskId,
        ...(node.position ? { position: node.position } : {}),
        state: node.state,
        line: node.line,
        dependencies: [...node.entry.ownDependencies],
        unsatisfiedDependencies: [
          ...new Set(node.entry.blockedBy.map((blocker) => blocker.dependencyId)),
        ],
        childIds: [...node.childIds],
        undeliveredChildIds: [...node.delivery.undeliveredChildIds],
        delivered: node.delivery.delivered,
        closed: node.delivery.closed,
        reason: node.delivery.reason,
        summary: { ...node.summary },
      });
      continue;
    }

    const evidence = node.evidenceSummary!;
    const cancelled = node.delivery.cancelled;
    const unsatisfiedDependencies = cancelled
      ? []
      : [...new Set(node.entry.blockedBy.map((blocker) => blocker.dependencyId))];

    if (node.state === 'DONE') {
      doneCount++;
    }
    if (node.state === 'ABORTED') {
      abortedCount++;
    }

    if (node.state === 'CANCELLED' && !cancelled) {
      issues.push({
        code: 'invalid_cancellation',
        taskId: node.taskId,
        line: node.line,
        message: `Task '${node.taskId}' (line ${node.line}) is CANCELLED without a valid cancellation record.`,
      });
    } else if (!cancelled) {
      if (evidence.criteriaSha256 === null) {
        issues.push({
          code: 'missing_criteria',
          taskId: node.taskId,
          line: node.line,
          message: `Task '${node.taskId}' (line ${node.line}) is missing acceptance criteria.`,
        });
      }

      if (node.state === 'ABORTED') {
        issues.push({
          code: 'aborted_task',
          taskId: node.taskId,
          line: node.line,
          message: `Task '${node.taskId}' (line ${node.line}) is ABORTED (failed); reopen it to retry or cancel it before this change can be verified.`,
        });
      } else if (node.state !== 'DONE') {
        issues.push({
          code: 'incomplete_task',
          taskId: node.taskId,
          line: node.line,
          message: `Task '${node.taskId}' (line ${node.line}) is ${node.state === 'TODO' ? 'still TODO' : node.state}.`,
        });
      } else if (!evidence.validPass && evidence.criteriaSha256 !== null) {
        if (evidence.status === 'stale_evidence') {
          issues.push({
            code: 'stale_evidence',
            taskId: node.taskId,
            line: node.line,
            currentCriteriaSha256: evidence.criteriaSha256,
            ...(evidence.latestPassCriteriaSha256
              ? { latestPassCriteriaSha256: evidence.latestPassCriteriaSha256 }
              : {}),
            message: `Task '${node.taskId}' (line ${node.line}) has stale evidence because its acceptance criteria changed (current SHA-256: ${evidence.criteriaSha256}).`,
          });
        } else if (evidence.status === 'latest_not_pass') {
          issues.push({
            code: 'latest_evidence_not_pass',
            taskId: node.taskId,
            line: node.line,
            currentCriteriaSha256: evidence.criteriaSha256,
            ...(evidence.latestMatchingResult
              ? { latestResult: evidence.latestMatchingResult }
              : {}),
            message: `Task '${node.taskId}' (line ${node.line}) has latest matching evidence '${evidence.latestMatchingResult ?? 'unknown'}', not 'pass'.`,
          });
        } else {
          issues.push({
            code: 'missing_evidence',
            taskId: node.taskId,
            line: node.line,
            currentCriteriaSha256: evidence.criteriaSha256,
            message: `Task '${node.taskId}' (line ${node.line}) is marked DONE without passing verification evidence for the current criteria.`,
          });
        }
      }

      if (unsatisfiedDependencies.length > 0) {
        const blockerDetails = node.entry.blockedBy.map((blocker) => {
          const depNode = byId.get(blocker.dependencyId);
          const status =
            blocker.reason === 'cancelled'
              ? 'cancelled'
              : blocker.reason === 'aborted'
                ? 'aborted'
                : blocker.reason === 'unknown'
                  ? 'unknown task'
                  : blocker.reason === 'cycle'
                    ? 'dependency cycle'
                    : depNode?.role === 'parent' &&
                        depNode.delivery.closed &&
                        !depNode.delivery.delivered
                      ? 'parent not delivered: cancelled descendant(s)'
                      : 'not delivered';
          return blocker.inherited
            ? `${blocker.dependencyId} (${status}, inherited from ${blocker.sourceTaskId})`
            : `${blocker.dependencyId} (${status})`;
        });
        issues.push({
          code: 'unsatisfied_dependency',
          taskId: node.taskId,
          line: node.line,
          dependencies: unsatisfiedDependencies,
          message: `Task '${node.taskId}' (line ${node.line}) has unsatisfied dependencies: ${blockerDetails.join('; ')}.`,
        });
      }
    }

    taskReadinessEntries.push(mapEntry(node, { unsatisfiedDependencies, cancelled }));
  }

  const total = summary.leafCount;
  const verifiedDoneCount = summary.deliveredLeafCount;
  const cancelledCount = summary.cancelledLeafCount;
  const closedCount = summary.closedLeafCount;

  return {
    ready: total > 0 && closedCount === total && issues.length === 0,
    total,
    doneCount,
    verifiedDoneCount,
    cancelledCount,
    abortedCount,
    closedCount,
    tasks: taskReadinessEntries,
    ...(parentEntries.length > 0 ? { parents: parentEntries } : {}),
    issues,
  };
}

export function evaluateOrgTasksReadiness(
  tasksOrDoc: readonly OrgTask[] | OrgTasksDocument,
  precomputedExecution?: OrgTaskExecutionGraph
): OrgTasksReadiness {
  const isDoc = isOrgTasksDocument(tasksOrDoc);
  const taskCount = isDoc ? tasksOrDoc.tasks.length : tasksOrDoc.length;

  if (taskCount === 0) {
    return {
      ready: false,
      total: 0,
      doneCount: 0,
      verifiedDoneCount: 0,
      abortedCount: 0,
      ...(isDoc ? { cancelledCount: 0, closedCount: 0 } : {}),
      tasks: [],
      issues: [
        {
          code: 'empty_tasks',
          message: 'No Org tasks have been defined.',
        },
      ],
    };
  }

  const execution =
    precomputedExecution ??
    evaluateOrgTaskExecution(isDoc ? tasksOrDoc : toOrgTasksDocument(tasksOrDoc));

  const nodes: ReadinessEvaluationNode[] = execution.nodes.map((node) => {
    const evidence = node.delivery.evidence;
    return {
      taskId: node.taskId,
      position: node.position,
      line: node.line,
      state: node.state,
      role: node.role,
      childIds: node.childIds,
      entry: node.entry,
      delivery: node.delivery,
      summary: node.summary,
      ...(evidence
        ? {
            fullEvidence: evidence,
            evidenceSummary: {
              criteriaSha256: evidence.criteriaSha256,
              status: evidence.status,
              validPass: evidence.validPass,
              recordCount: evidence.records.length,
              ...(evidence.latestMatchingRecord
                ? { latestMatchingResult: evidence.latestMatchingRecord.result }
                : {}),
              ...(evidence.latestPassRecord
                ? { latestPassCriteriaSha256: evidence.latestPassRecord.criteriaSha256 }
                : {}),
            },
          }
        : {}),
    };
  });

  return evaluateReadinessNodes(nodes, execution.summary, (node, { unsatisfiedDependencies, cancelled }) => ({
    ...node.fullEvidence!,
    ...(node.position ? { position: node.position } : {}),
    dependencies: [...node.entry.ownDependencies],
    unsatisfiedDependencies,
    cancelled,
    closed: node.delivery.closed,
    delivered: node.delivery.delivered,
    ready: node.delivery.delivered,
  }));
}

export function evaluateOrgTasksReadinessFromGraph(
  graph: PersistedOrgTaskGraph
): OrgTasksGraphReadiness {
  const nodes: ReadinessEvaluationNode[] = graph.nodes.map((node) => ({
    taskId: node.taskId,
    position: node.position,
    line: node.line,
    state: node.state,
    role: node.role,
    childIds: node.childIds,
    entry: node.entry,
    delivery: node.delivery,
    summary: node.summary,
    ...(node.delivery.evidence ? { evidenceSummary: node.delivery.evidence } : {}),
  }));

  return evaluateReadinessNodes(nodes, graph.summary, (node, { unsatisfiedDependencies, cancelled }) => ({
    ...node.evidenceSummary!,
    taskId: node.taskId,
    state: node.state,
    line: node.line,
    ...(node.position ? { position: node.position } : {}),
    dependencies: [...node.entry.ownDependencies],
    unsatisfiedDependencies,
    cancelled,
    closed: node.delivery.closed,
    delivered: node.delivery.delivered,
    ready: node.delivery.delivered,
  }));
}
