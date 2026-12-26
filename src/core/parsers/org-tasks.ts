import {
  isValidTaskSlug,
  parseOrgHeadlineTags,
  resolveOrgTaskDependencyValue,
} from '../org-task-dependencies.js';
import { orgTaskPosition } from '../org-task-identity.js';
import {
  LEGACY_ENTRY_TITLE_PREFIX_PATTERN,
  ORG_TASK_CRITERIA_SECTION,
  ORG_TASK_EVIDENCES_SECTION,
  OrgTaskCriterionParseError,
  parseCriterionEntry,
  parseEvidenceEntry,
  parseOrgTaskEntryProperties,
  type OrgTaskCriterion,
  type OrgTaskEvidenceMaterial,
} from './org-task-criterion.js';
import { getOrgTaskPriorityPropertyError } from './org-task-priority.js';
import { hasResearchTypTodoDeclaration } from '../research/org-entity-model.js';
import { OrgDocument, type Heading } from './org-structure.js';

export const ORG_TASK_MODEL_DIRECTIVE = 'TSPEC_TASK_MODEL';
export const ORG_TASK_MODEL_WORKFLOW_V1 = 'workflow-v1' as const;
export type OrgTaskModel = typeof ORG_TASK_MODEL_WORKFLOW_V1;

export const ORG_WORKFLOW_NODE_KINDS = ['task', 'decision', 'gate', 'join'] as const;
export type OrgWorkflowNodeKind = (typeof ORG_WORKFLOW_NODE_KINDS)[number];

export const ORG_JOIN_MODES = ['all', 'best_of_n'] as const;
export type OrgJoinMode = (typeof ORG_JOIN_MODES)[number];

export const ORG_WORKFLOW_BRANCH_PREFIX = 'BRANCH_';

export const ORG_WORKFLOW_NODE_KEYS = {
  task: {
    required: [] as const,
    optional: ['REVISITS', 'MAX_ROUNDS', 'UNTIL', 'ROUND'] as const,
  },
  decision: {
    required: ['OPTIONS'] as const,
    optional: ['REASON', 'RESUME_STATE'] as const,
    dynamicPrefixes: [ORG_WORKFLOW_BRANCH_PREFIX] as const,
  },
  gate: {
    required: ['CHECK'] as const,
    optional: [] as const,
  },
  join: {
    required: [] as const,
    optional: ['JOIN_MODE'] as const,
  },
} as const satisfies Record<
  OrgWorkflowNodeKind,
  {
    required: readonly string[];
    optional: readonly string[];
    dynamicPrefixes?: readonly string[];
  }
>;

export interface ParseOrgTasksOptions {
  expectedTaskModel?: OrgTaskModel;
  expectedTaskModelSource?: { path: string; line?: number };
}

export const ORG_TASK_STATES = ['TODO', 'DOING', 'VERIFY', 'WAITING', 'DONE', 'CANCELLED', 'ABORTED'] as const;

export type OrgTaskState = (typeof ORG_TASK_STATES)[number];

export interface OrgTask {
  id: string;
  handle?: string;
  title: string;
  state: OrgTaskState;
  position?: string;
  parentId?: string;
  dependencies: string[];
  tags?: string[];
  files?: string[];
  resources?: string[];
  driver?: string;
  role?: string;
  effort?: string;
  priority?: string;
  kind?: OrgWorkflowNodeKind;
  options?: string[];
  reason?: string;
  resumeState?: string;
  branches?: Record<string, string[]>;
  check?: string;
  revisits?: string;
  maxRounds?: number;
  until?: string;
  round?: number;
  joinMode?: OrgJoinMode;
  line: number;
  description: string;
  criteria: string;
  criteriaEntries: OrgTaskCriterion[];
  evidence?: string;
  evidenceEntries: OrgTaskEvidenceMaterial[];
  cancellation?: string;
  custom: Array<{ title: string; content: string }>;
}

export type OrgTaskNext =
  | { state: 'empty' | 'all_done' }
  | { state: 'ready'; taskId: string; position?: string; orgId?: string; taskState?: OrgTaskState }
  | { state: 'blocked'; taskId: string; incomplete: string[]; unknown: string[]; position?: string; orgId?: string; reason?: string };

export type OrgTaskSectionKind = 'criteria' | 'evidence' | 'cancellation' | 'custom';

export interface OrgLine {
  text: string;
  eol: string;
  raw: string;
}

export interface OrgTaskSectionSpan {
  kind: OrgTaskSectionKind;
  title: string;
  level: number;
  startLine: number;
  endLine: number;
  contentStartLine: number;
}

export interface OrgPropertyEntry {
  key: string;
  value: string;
  line: number;
}

export interface OrgTaskDirectBodySpan {
  startLine: number;
  endLine: number;
}

export interface OrgTaskStructure {
  task: OrgTask;
  level: number;
  startLine: number;
  endLine: number;
  headingLine: number;
  planningEndLine: number;
  propertyDrawer?: {
    startLine: number;
    endLine: number;
    properties: OrgPropertyEntry[];
  };
  directBodyStartLine: number;
  directBodyEndLine: number;
  sections: OrgTaskSectionSpan[];
  subheadings: Array<{ line: number; level: number; title: string }>;
}

export interface OrgTasksDocument {
  sourcePath: string;
  taskModel: OrgTaskModel;
  todoDeclaration?: {
    value: string;
    line: number;
    includesVerify: boolean;
  };
  hasBom: boolean;
  eol: '\r\n' | '\n';
  trailingNewline: boolean;
  firstHeadingLine: number;
  lines: OrgLine[];
  tasks: OrgTaskStructure[];
}

export class OrgTaskParseError extends Error {
  readonly sourcePath: string;
  readonly line: number;

  constructor(sourcePath: string, line: number, detail: string) {
    super(`${sourcePath}:${line}: ${detail}`);
    this.name = 'OrgTaskParseError';
    this.sourcePath = sourcePath;
    this.line = line;
  }
}

const NATIVE_TASK_HEADING_PATTERN = /^(TODO|DOING|VERIFY|WAITING|DONE|CANCELLED|ABORTED)(?:[ \t]+(.+))?$/;

const ORG_TASK_STATE_SET: ReadonlySet<string> = new Set(ORG_TASK_STATES);

export const ORG_TASK_TODO_DIRECTIVE = 'TODO';
export const NATIVE_TODO_DIRECTIVE_VALUE = 'TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED';

function readNativeTodoDirective(
  doc: OrgDocument,
  firstHeadingLine: number,
  sourcePath: string
): OrgTasksDocument['todoDeclaration'] {
  const declarations = doc.keywords.filter((entry) => entry.key === ORG_TASK_TODO_DIRECTIVE);
  if (declarations.length > 1) {
    throw new OrgTaskParseError(
      sourcePath,
      declarations[1].line,
      `duplicate #+${ORG_TASK_TODO_DIRECTIVE} declaration (first defined at line ${declarations[0].line})`
    );
  }
  const [declaration] = declarations;
  if (!declaration) return undefined;
  if (declaration.index >= firstHeadingLine) {
    throw new OrgTaskParseError(
      sourcePath,
      declaration.line,
      `#+${ORG_TASK_TODO_DIRECTIVE} declaration must appear before the first heading`
    );
  }
  const [signalSide = ''] = declaration.value.split('|');
  const tokens = declaration.value.split(/[\s|]+/).filter(Boolean);
  if (tokens.length === 0) {
    throw new OrgTaskParseError(
      sourcePath,
      declaration.line,
      `#+${ORG_TASK_TODO_DIRECTIVE} declaration lists no task keywords (expected '${NATIVE_TODO_DIRECTIVE_VALUE}')`
    );
  }
  const unknown = tokens.filter((token) => !ORG_TASK_STATE_SET.has(token));
  if (unknown.length > 0) {
    throw new OrgTaskParseError(
      sourcePath,
      declaration.line,
      `unsupported #+${ORG_TASK_TODO_DIRECTIVE} keyword${unknown.length === 1 ? '' : 's'} ${unknown.map((token) => `'${token}'`).join(', ')}; expected keywords from '${NATIVE_TODO_DIRECTIVE_VALUE}'`
    );
  }
  return {
    value: declaration.value,
    line: declaration.line,
    includesVerify: signalSide.split(/\s+/).filter(Boolean).includes('VERIFY'),
  };
}

const ORG_TASK_DISPATCH_KEYS = ['FILES', 'RESOURCES', 'DRIVER', 'ROLE', 'EFFORT', 'PRIORITY'] as const;
type OrgTaskDispatchPropertyKey = (typeof ORG_TASK_DISPATCH_KEYS)[number];

const ORG_WORKFLOW_NODE_KIND_SET: ReadonlySet<string> = new Set(ORG_WORKFLOW_NODE_KINDS);
const ORG_JOIN_MODE_SET: ReadonlySet<string> = new Set(ORG_JOIN_MODES);
const ORG_ALL_WORKFLOW_PROPERTY_KEYS: ReadonlySet<string> = new Set(
  ORG_WORKFLOW_NODE_KINDS.flatMap((kind) => [
    ...ORG_WORKFLOW_NODE_KEYS[kind].required,
    ...ORG_WORKFLOW_NODE_KEYS[kind].optional,
  ])
);

type OrgTaskWorkflowDeclaration = Partial<
  Pick<
    OrgTask,
    | 'kind'
    | 'options'
    | 'reason'
    | 'resumeState'
    | 'branches'
    | 'check'
    | 'revisits'
    | 'maxRounds'
    | 'until'
    | 'round'
    | 'joinMode'
  >
>;

function isOrgWorkflowPropertyKey(key: string): boolean {
  return key === 'KIND' || ORG_ALL_WORKFLOW_PROPERTY_KEYS.has(key) || key.startsWith(ORG_WORKFLOW_BRANCH_PREFIX);
}

function isKeyAllowedForWorkflowKind(key: string, kind: OrgWorkflowNodeKind): boolean {
  const spec = ORG_WORKFLOW_NODE_KEYS[kind];
  if ((spec.required as readonly string[]).includes(key)) return true;
  if ((spec.optional as readonly string[]).includes(key)) return true;
  if ('dynamicPrefixes' in spec) {
    return spec.dynamicPrefixes.some((prefix) => key.startsWith(prefix));
  }
  return false;
}

function parseRawPropertyKey(visibleLine: string | undefined, fallbackKey: string): string {
  if (!visibleLine) return fallbackKey;
  const match = /^\s*:([\w_-]+):/.exec(visibleLine);
  return match ? match[1] : fallbackKey;
}

function parseCommaSeparatedEntries(
  key: string,
  property: OrgPropertyEntry,
  sourcePath: string,
  taskId: string
): string[] {
  const items = property.value.split(',').map((item) => item.trim());
  const emptyIndex = items.findIndex((item) => item === '');
  if (emptyIndex !== -1) {
    throw new OrgTaskParseError(
      sourcePath,
      property.line + 1,
      `invalid :${key}: value in task ${taskId}: entry ${emptyIndex + 1} is empty; comma-separated entries must not be empty`
    );
  }
  return items;
}

function parseNonEmptyScalar(
  key: string,
  property: OrgPropertyEntry,
  sourcePath: string,
  taskId: string
): string {
  if (property.value === '') {
    throw new OrgTaskParseError(
      sourcePath,
      property.line + 1,
      `invalid :${key}: value in task ${taskId}: must not be empty`
    );
  }
  if (/[\r\n]/.test(property.value)) {
    throw new OrgTaskParseError(
      sourcePath,
      property.line + 1,
      `invalid :${key}: value in task ${taskId}: must be a single-line value; line breaks are not allowed`
    );
  }
  return property.value;
}

function parseOrgTaskWorkflowDeclaration(
  drawer: OrgTaskStructure['propertyDrawer'],
  visibleLines: readonly string[],
  sourcePath: string,
  taskId: string,
  taskLine: number,
  continuations: readonly OrgTaskDrawerContinuation[]
): OrgTaskWorkflowDeclaration {
  const workflowEntries = (drawer?.properties ?? []).filter((entry) => isOrgWorkflowPropertyKey(entry.key));

  const continued = continuations.find((entry) => isOrgWorkflowPropertyKey(entry.key));
  if (continued) {
    throw new OrgTaskParseError(
      sourcePath,
      continued.propertyLine + 1,
      `invalid :${continued.key}: value in task ${taskId}: must be a single-line value; line breaks are not allowed`
    );
  }

  const seenByKey = new Map<string, OrgPropertyEntry>();
  for (const entry of workflowEntries) {
    const previous = seenByKey.get(entry.key);
    if (previous) {
      const rawKey = parseRawPropertyKey(visibleLines[entry.line], entry.key);
      throw new OrgTaskParseError(
        sourcePath,
        entry.line + 1,
        `duplicate :${rawKey}: declaration in task ${taskId} (first defined at line ${previous.line + 1})`
      );
    }
    seenByKey.set(entry.key, entry);
  }

  const declaration: OrgTaskWorkflowDeclaration = {};
  const kindEntry = seenByKey.get('KIND');
  let effectiveKind: OrgWorkflowNodeKind = 'task';
  if (kindEntry) {
    if (!ORG_WORKFLOW_NODE_KIND_SET.has(kindEntry.value)) {
      const shown = kindEntry.value === '' ? '(empty)' : `'${kindEntry.value}'`;
      throw new OrgTaskParseError(
        sourcePath,
        kindEntry.line + 1,
        `invalid :KIND: value ${shown} in task ${taskId}: expected one of ${ORG_WORKFLOW_NODE_KINDS.join(', ')}`
      );
    }
    effectiveKind = kindEntry.value as OrgWorkflowNodeKind;
    declaration.kind = effectiveKind;
  }

  for (const entry of workflowEntries) {
    if (entry.key === 'KIND') continue;
    if (!isKeyAllowedForWorkflowKind(entry.key, effectiveKind)) {
      const rawKey = parseRawPropertyKey(visibleLines[entry.line], entry.key);
      throw new OrgTaskParseError(
        sourcePath,
        entry.line + 1,
        `:${rawKey}: is not allowed on :KIND: ${effectiveKind} task ${taskId}`
      );
    }
  }

  for (const requiredKey of ORG_WORKFLOW_NODE_KEYS[effectiveKind].required) {
    if (!seenByKey.has(requiredKey)) {
      throw new OrgTaskParseError(
        sourcePath,
        taskLine,
        `missing required :${requiredKey}: property for :KIND: ${effectiveKind} in task ${taskId}`
      );
    }
  }

  const branches: Record<string, string[]> = {};
  let hasBranches = false;
  for (const entry of workflowEntries) {
    if (entry.key === 'KIND') continue;
    if (entry.key.startsWith(ORG_WORKFLOW_BRANCH_PREFIX)) {
      const rawKey = parseRawPropertyKey(visibleLines[entry.line], entry.key);
      const slug = rawKey.slice(ORG_WORKFLOW_BRANCH_PREFIX.length);
      if (slug === '') {
        throw new OrgTaskParseError(
          sourcePath,
          entry.line + 1,
          `invalid branch property ':${rawKey}:' in task ${taskId}: branch slug must not be empty`
        );
      }
      branches[slug] = parseCommaSeparatedEntries(rawKey, entry, sourcePath, taskId);
      hasBranches = true;
      continue;
    }

    switch (entry.key) {
      case 'OPTIONS':
        declaration.options = parseCommaSeparatedEntries('OPTIONS', entry, sourcePath, taskId);
        break;
      case 'REASON':
        declaration.reason = parseNonEmptyScalar('REASON', entry, sourcePath, taskId);
        break;
      case 'RESUME_STATE':
        declaration.resumeState = parseNonEmptyScalar('RESUME_STATE', entry, sourcePath, taskId);
        break;
      case 'CHECK':
        declaration.check = parseNonEmptyScalar('CHECK', entry, sourcePath, taskId);
        break;
      case 'REVISITS':
        declaration.revisits = parseNonEmptyScalar('REVISITS', entry, sourcePath, taskId);
        break;
      case 'UNTIL':
        declaration.until = parseNonEmptyScalar('UNTIL', entry, sourcePath, taskId);
        break;
      case 'MAX_ROUNDS': {
        const value = parseNonEmptyScalar('MAX_ROUNDS', entry, sourcePath, taskId);
        if (!/^[1-9]\d*$/.test(value)) {
          throw new OrgTaskParseError(
            sourcePath,
            entry.line + 1,
            `invalid :MAX_ROUNDS: value '${value}' in task ${taskId}: must be a positive integer`
          );
        }
        declaration.maxRounds = Number.parseInt(value, 10);
        break;
      }
      case 'ROUND': {
        const value = parseNonEmptyScalar('ROUND', entry, sourcePath, taskId);
        if (!/^\d+$/.test(value)) {
          throw new OrgTaskParseError(
            sourcePath,
            entry.line + 1,
            `invalid :ROUND: value '${value}' in task ${taskId}: must be a non-negative integer`
          );
        }
        declaration.round = Number.parseInt(value, 10);
        break;
      }
      case 'JOIN_MODE': {
        const value = parseNonEmptyScalar('JOIN_MODE', entry, sourcePath, taskId);
        if (!ORG_JOIN_MODE_SET.has(value)) {
          throw new OrgTaskParseError(
            sourcePath,
            entry.line + 1,
            `invalid :JOIN_MODE: value '${value}' in task ${taskId}: expected one of ${ORG_JOIN_MODES.join(', ')}`
          );
        }
        declaration.joinMode = value as OrgJoinMode;
        break;
      }
    }
  }

  if (hasBranches) {
    declaration.branches = branches;
  }
  if (effectiveKind === 'join' && declaration.joinMode === undefined) {
    declaration.joinMode = 'all';
  }
  return declaration;
}

// ROLE, EFFORT, and PRIORITY are single-value properties; they must never reach the RESOURCES branch that yields arrays.
const ORG_TASK_SINGLE_LINE_KEYS: ReadonlySet<string> = new Set(['ROLE', 'EFFORT', 'PRIORITY']);

type OrgTaskDispatchDeclaration = Partial<
  Pick<OrgTask, 'files' | 'resources' | 'driver' | 'role' | 'effort' | 'priority'>
>;

interface OrgTaskDrawerContinuation {
  key: string;
  propertyLine: number;
}

function orgTaskProperties(
  drawer: OrgTaskStructure['propertyDrawer'],
  key: OrgTaskDispatchPropertyKey
): OrgPropertyEntry[] {
  if (!drawer) return [];
  return drawer.properties.filter((property) => property.key === key);
}

function splitOrgTaskFilesProperty(value: string): string[] {
  const items: string[] = [];
  let current = '';
  let braceDepth = 0;
  for (const character of value) {
    if (character === '{') braceDepth++;
    else if (character === '}' && braceDepth > 0) braceDepth--;
    if (character === ',' && braceDepth === 0) {
      items.push(current.trim());
      current = '';
      continue;
    }
    current += character;
  }
  items.push(current.trim());
  return items;
}

function parseOrgTaskHintValue(
  key: OrgTaskDispatchPropertyKey,
  property: OrgPropertyEntry,
  sourcePath: string,
  taskId: string
): string {
  const value = property.value;
  if (value === '') {
    throw new OrgTaskParseError(
      sourcePath,
      property.line + 1,
      `invalid :${key}: value in task ${taskId}: must not be empty`
    );
  }
  if (/[\r\n]/.test(value)) {
    throw new OrgTaskParseError(
      sourcePath,
      property.line + 1,
      `invalid :${key}: value in task ${taskId}: must be a single-line value; line breaks are not allowed`
    );
  }
  if (value.includes(',')) {
    throw new OrgTaskParseError(
      sourcePath,
      property.line + 1,
      `invalid :${key}: value in task ${taskId}: must be a single value; commas are not allowed`
    );
  }
  return value;
}

function parseOrgTaskDispatchDeclaration(
  drawer: OrgTaskStructure['propertyDrawer'],
  sourcePath: string,
  taskId: string,
  position: string | undefined,
  hasChildTasks: boolean,
  continuations: readonly OrgTaskDrawerContinuation[] = []
): OrgTaskDispatchDeclaration {
  const continued = continuations.find((entry) => ORG_TASK_SINGLE_LINE_KEYS.has(entry.key));
  if (continued) {
    throw new OrgTaskParseError(
      sourcePath,
      continued.propertyLine + 1,
      `invalid :${continued.key}: value in task ${taskId}: must be a single-line value; line breaks are not allowed`
    );
  }

  const declarations = ORG_TASK_DISPATCH_KEYS.flatMap((key) => {
    const properties = orgTaskProperties(drawer, key);
    if (properties.length > 1) {
      const [first, duplicate] = properties;
      throw new OrgTaskParseError(
        sourcePath,
        duplicate.line + 1,
        `duplicate :${key}: declaration in task ${taskId} (first defined at line ${first.line + 1})`
      );
    }
    return properties.length === 1 ? [{ key, property: properties[0] }] : [];
  }).sort((left, right) => left.property.line - right.property.line);

  if (hasChildTasks && declarations.length > 0) {
    const [{ key, property }] = declarations;
    throw new OrgTaskParseError(
      sourcePath,
      property.line + 1,
      `:${key}: is only allowed on leaf tasks; task ${taskId} at '${position}' has child tasks`
    );
  }

  const declaration: OrgTaskDispatchDeclaration = {};
  for (const { key, property } of declarations) {
    if (key === 'DRIVER') {
      if (property.value === '') {
        throw new OrgTaskParseError(
          sourcePath,
          property.line + 1,
          `invalid :DRIVER: value in task ${taskId}: must not be empty`
        );
      }
      declaration.driver = property.value;
      continue;
    }

    // Independent scalar branch: ROLE and EFFORT never enter the array-producing RESOURCES path.
    if (key === 'ROLE' || key === 'EFFORT') {
      const value = parseOrgTaskHintValue(key, property, sourcePath, taskId);
      if (key === 'ROLE') declaration.role = value;
      else declaration.effort = value;
      continue;
    }

    if (key === 'PRIORITY') {
      const detail = getOrgTaskPriorityPropertyError(property.value);
      if (detail !== undefined) {
        throw new OrgTaskParseError(
          sourcePath,
          property.line + 1,
          `invalid :PRIORITY: value in task ${taskId}: ${detail}`
        );
      }
      declaration.priority = property.value;
      continue;
    }

    const items = key === 'FILES'
      ? splitOrgTaskFilesProperty(property.value)
      : property.value.split(',').map((item) => item.trim());
    const emptyIndex = items.findIndex((item) => item === '');
    if (emptyIndex !== -1) {
      throw new OrgTaskParseError(
        sourcePath,
        property.line + 1,
        `invalid :${key}: value in task ${taskId}: entry ${emptyIndex + 1} is empty; comma-separated entries must not be empty`
      );
    }
    if (key === 'FILES') {
      for (const item of items) {
        const pathValue = item.startsWith('!') ? item.slice(1) : item;
        if (pathValue.startsWith('/') || pathValue.startsWith('~')) {
          throw new OrgTaskParseError(
            sourcePath,
            property.line + 1,
            `invalid :FILES: value in task ${taskId}: entry '${item}' must be relative to the change's tspec root; absolute paths and paths starting with ~ are not allowed`
          );
        }
      }
    }
    if (key === 'FILES' && !items.some((item) => !item.startsWith('!'))) {
      throw new OrgTaskParseError(
        sourcePath,
        property.line + 1,
        `invalid :FILES: value in task ${taskId}: at least one non-excluded entry is required when using ! exclusions`
      );
    }
    if (key === 'FILES') declaration.files = items;
    else {
      // Resources are identifiers, not paths: a leading ! is part of the name and is not a picomatch exclusion.
      declaration.resources = items;
    }
  }
  return declaration;
}

function parseOrgTaskModel(
  doc: OrgDocument,
  firstHeadingLine: number,
  sourcePath: string,
  options?: ParseOrgTasksOptions
): OrgTaskModel {
  const legacy = doc.keywords.find((entry) => entry.key === 'OPENSPEC_TASK_MODEL');
  if (legacy) {
    throw new OrgTaskParseError(
      sourcePath,
      legacy.line,
      `legacy #+OPENSPEC_TASK_MODEL directive is not supported; use #+${ORG_TASK_MODEL_DIRECTIVE}: ${ORG_TASK_MODEL_WORKFLOW_V1}`
    );
  }

  const declarations = doc.keywords.filter((entry) => entry.key === ORG_TASK_MODEL_DIRECTIVE);
  const expected = options?.expectedTaskModel;
  const expectedSource = options?.expectedTaskModelSource;
  const expectedLocation = expectedSource
    ? expectedSource.line !== undefined
      ? `${expectedSource.path}:${expectedSource.line}`
      : expectedSource.path
    : undefined;

  if (declarations.length === 0) {
    if (expectedLocation) {
      throw new OrgTaskParseError(
        sourcePath,
        1,
        `missing #+${ORG_TASK_MODEL_DIRECTIVE}: ${expected} declaration (metadata ${expectedLocation} declares task_model: ${expected})`
      );
    }
    throw new OrgTaskParseError(
      sourcePath,
      1,
      `missing #+${ORG_TASK_MODEL_DIRECTIVE}: ${expected ?? ORG_TASK_MODEL_WORKFLOW_V1} declaration`
    );
  }
  if (declarations.length > 1) {
    throw new OrgTaskParseError(
      sourcePath,
      declarations[1].line,
      `duplicate #+${ORG_TASK_MODEL_DIRECTIVE} declaration (first defined at line ${declarations[0].line})`
    );
  }
  const [declaration] = declarations;
  if (declaration.index >= firstHeadingLine) {
    throw new OrgTaskParseError(
      sourcePath,
      declaration.line,
      `#+${ORG_TASK_MODEL_DIRECTIVE} declaration must appear before the first heading`
    );
  }
  if (declaration.value !== ORG_TASK_MODEL_WORKFLOW_V1) {
    const shown = declaration.value === '' ? '(empty)' : `'${declaration.value}'`;
    throw new OrgTaskParseError(
      sourcePath,
      declaration.line,
      `unsupported #+${ORG_TASK_MODEL_DIRECTIVE} value ${shown} (expected '${ORG_TASK_MODEL_WORKFLOW_V1}')`
    );
  }
  if (expected !== undefined && declaration.value !== expected) {
    const metadataPath = expectedSource?.path ?? '.tspec.yaml';
    const locationSuffix = expectedLocation ? ` at ${expectedLocation}` : '';
    throw new OrgTaskParseError(
      sourcePath,
      declaration.line,
      `#+${ORG_TASK_MODEL_DIRECTIVE} declares '${declaration.value}', which does not match task_model '${expected}'${locationSuffix}; update the directive to '${expected}' or change task_model in ${metadataPath}`
    );
  }
  return declaration.value;
}

export function getOrgTaskDirectBodySpan(
  structure: Pick<OrgTaskStructure, 'directBodyStartLine' | 'directBodyEndLine'>
): OrgTaskDirectBodySpan {
  return {
    startLine: structure.directBodyStartLine,
    endLine: structure.directBodyEndLine,
  };
}

export function readOrgTaskDirectBody(
  lines: readonly OrgLine[],
  span: OrgTaskDirectBodySpan
): string {
  return lines
    .slice(span.startLine, span.endLine)
    .map((line) => line.text)
    .join('\n')
    .trim();
}

export const ORG_TASK_HISTORICAL_EVIDENCE = 'Historical Evidence';
export const ORG_TASK_CANCELLATION = 'Cancellation';

const SPECIAL_SECTIONS = new Map<string, Exclude<OrgTaskSectionKind, 'custom'>>([
  [ORG_TASK_CRITERIA_SECTION, 'criteria'],
  [ORG_TASK_EVIDENCES_SECTION, 'evidence'],
  [ORG_TASK_CANCELLATION, 'cancellation'],
]);

const LEGACY_SECTION_DIAGNOSTICS = new Map<string, string>([
  ['Description', 'use direct body prose after the task properties instead'],
  ['描述', 'use direct body prose after the task properties instead'],
  ['Acceptance Criteria', "use the direct 'Criteria' container instead"],
  ['Evidence', "use the direct 'Evidences' container instead"],
  ['验收标准', "use the direct 'Criteria' container instead"],
  ['验收结果', "use the direct 'Evidences' container instead"],
]);

export function isReservedOrgTaskSectionTitle(title: string): boolean {
  return SPECIAL_SECTIONS.has(title) || LEGACY_SECTION_DIAGNOSTICS.has(title);
}

function classifySection(title: string): OrgTaskSectionKind {
  return SPECIAL_SECTIONS.get(title) ?? 'custom';
}

function splitRawLines(withoutBom: string): {
  lines: OrgLine[];
  eol: '\r\n' | '\n';
  trailingNewline: boolean;
} {
  const parts = withoutBom.split(/(\r\n|\r|\n)/);
  let crlfCount = 0;
  let lfCount = 0;
  const allLines: OrgLine[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const text = parts[i] ?? '';
    const eol = parts[i + 1] ?? '';
    if (eol === '\r\n') crlfCount++;
    else if (eol === '\n') lfCount++;
    allLines.push({ text, eol, raw: text + eol });
  }
  const trailingNewline = /(?:\r\n|\r|\n)$/.test(withoutBom);
  const lines = trailingNewline ? allLines.slice(0, -1) : allLines;
  const eol: '\r\n' | '\n' = crlfCount > lfCount ? '\r\n' : '\n';
  return { lines, eol, trailingNewline };
}

function collectSubheadings(
  headings: Heading[],
  out: Array<{ line: number; level: number; title: string }>
): void {
  for (const h of headings) {
    out.push({ line: h.index, level: h.level, title: h.title });
    collectSubheadings(h.children, out);
  }
}

function parseEntryDrawer(
  doc: OrgDocument,
  heading: Heading,
  headingEnd: number,
  sourcePath: string
): {
  properties: Map<string, { value: string; line: number }>;
  bodyStartLine: number;
} {
  let start = heading.index + 1;
  const drawerStart = start;
  const properties = new Map<string, { value: string; line: number }>();
  if (
    start >= headingEnd ||
    !/^\s*:PROPERTIES:\s*$/i.test(doc.visible[start])
  ) {
    throw new OrgTaskParseError(sourcePath, heading.index + 1, `entry '${heading.title}' is missing a PROPERTIES drawer`);
  }
  start += 1;
  while (start < headingEnd && !/^\s*:END:\s*$/i.test(doc.visible[start])) {
    const property = /^\s*:([\w_-]+):[ \t]*(.*)$/.exec(doc.visible[start]);
    if (!property) {
      throw new OrgTaskParseError(
        sourcePath,
        start + 1,
        `invalid PROPERTIES drawer in entry '${heading.title}': only single-line properties are allowed`
      );
    }
    const key = property[1].toUpperCase();
    if (properties.has(key)) {
      throw new OrgTaskParseError(
        sourcePath,
        start + 1,
        `duplicate :${key}: declaration in entry '${heading.title}' (first defined at line ${properties.get(key)!.line})`
      );
    }
    properties.set(key, { value: property[2].trim(), line: start + 1 });
    start += 1;
  }
  if (start >= headingEnd) {
    throw new OrgTaskParseError(sourcePath, heading.index + 1, `unclosed PROPERTIES drawer in entry '${heading.title}'`);
  }
  void drawerStart;
  return { properties, bodyStartLine: start + 1 };
}

function assertNoNestedTasks(
  headings: Heading[],
  sourcePath: string,
  ownerTaskId: string,
  ownerLine: number,
  enclosingSection: { title: string; line: number },
  taskPattern: RegExp,
  taskModel: OrgTaskModel
): void {
  for (const child of headings) {
    const match = taskPattern.exec(child.title);
    if (match) {
      throw new OrgTaskParseError(
        sourcePath,
        child.index + 1,
        `nested ${match[1]} heading inside non-task heading '${enclosingSection.title}' (line ${enclosingSection.line}) of task ${ownerTaskId} (line ${ownerLine}) is not allowed; pure grouping layers are not allowed in ${taskModel}`
      );
    }
    assertNoNestedTasks(
      child.children,
      sourcePath,
      ownerTaskId,
      ownerLine,
      { title: child.title, line: child.index + 1 },
      taskPattern,
      taskModel
    );
  }
}

export function parseOrgTasksDocument(
  content: string,
  sourcePath: string,
  options?: ParseOrgTasksOptions
): OrgTasksDocument {
  if (hasResearchTypTodoDeclaration(content)) {
    throw new OrgTaskParseError(
      sourcePath,
      1,
      'file declares a research #+TYP_TODO: header; research records are not task statistics input'
    );
  }
  const hasBom = content.startsWith('\uFEFF');
  const withoutBom = hasBom ? content.slice(1) : content;
  const doc = new OrgDocument(content);
  const { lines, eol, trailingNewline } = splitRawLines(withoutBom);
  const logicalLineCount = lines.length;
  const clampEnd = (end: number) => Math.min(end, logicalLineCount);
  const rawBody = (heading: Heading) =>
    lines
      .slice(heading.index + 1, clampEnd(heading.end))
      .map((line) => line.raw)
      .join('');

  const taskById = new Map<string, OrgTask>();
  const tasks: OrgTaskStructure[] = [];
  const entryIdById = new Map<string, { slug: string; line: number }>();

  function readTaskBody(heading: Heading) {
    const directEnd = clampEnd(heading.children[0]?.index ?? heading.end);
    let start = heading.index + 1;
    while (start < directEnd && /^\s*(?:(?:CLOSED|SCHEDULED|DEADLINE):.*)?$/.test(doc.lines[start])) {
      start++;
    }
    const planningEndLine = start;
    const properties = new Map<string, string>();
    const continuations: OrgTaskDrawerContinuation[] = [];
    let propertyDrawer: OrgTaskStructure['propertyDrawer'];
    if (start < directEnd && /^\s*:PROPERTIES:\s*$/i.test(doc.visible[start])) {
      const drawerStart = start;
      const propEntries: OrgPropertyEntry[] = [];
      let lastProperty: { key: string; line: number } | undefined;
      start++;
      while (start < directEnd && !/^\s*:END:\s*$/i.test(doc.visible[start])) {
        const property = /^\s*:([\w_-]+):[ \t]*(.*)$/.exec(doc.visible[start]);
        if (property) {
          const key = property[1].toUpperCase();
          const value = property[2].trim();
          if (key === 'ID' && properties.has('ID')) {
            throw new OrgTaskParseError(sourcePath, start + 1, `duplicate ID property in task at line ${heading.index + 1}`);
          }
          properties.set(key, value);
          propEntries.push({ key, value, line: start });
          lastProperty = { key, line: start };
        } else if (lastProperty && doc.visible[start].trim() !== '') {
          // A non-property drawer line following a property is read as a continuation of its value.
          continuations.push({ key: lastProperty.key, propertyLine: lastProperty.line });
          lastProperty = undefined;
        }
        start++;
      }
      if (start === directEnd) {
        throw new OrgTaskParseError(sourcePath, heading.index + 1, 'unclosed PROPERTIES drawer');
      }
      propertyDrawer = { startLine: drawerStart, endLine: start, properties: propEntries };
      start++;
    }

    return { start, directEnd, planningEndLine, properties, propertyDrawer, continuations };
  }

  const firstHeadingLine = doc.roots[0]?.index ?? logicalLineCount;
  const taskModel = parseOrgTaskModel(doc, firstHeadingLine, sourcePath, options);
  const todoDeclaration = readNativeTodoDirective(doc, firstHeadingLine, sourcePath);
  const taskPattern = NATIVE_TASK_HEADING_PATTERN;
  const identityKey = 'ID';

  function visit(
    headings: Heading[],
    parentPosition?: string,
    parentId?: string
  ): void {
    for (const [index, heading] of headings.entries()) {
      const position = orgTaskPosition(parentPosition, index);
      const match = taskPattern.exec(heading.title);
      if (!match) {
        throw new OrgTaskParseError(
          sourcePath,
          heading.index + 1,
          `pure grouping heading '${heading.title}' is not allowed in ${taskModel}; every task-tree level must be a task heading with :ID:`
        );
      }

      const taskEnd = clampEnd(heading.end);
      const { start, directEnd, planningEndLine, properties, propertyDrawer, continuations } = readTaskBody(heading);
      const line = heading.index + 1;
      const { title: taskTitle, tags } = parseOrgHeadlineTags(match[2] ?? '', sourcePath, line);
      if (properties.has('TASK_ID')) {
        throw new OrgTaskParseError(sourcePath, line, `legacy TASK_ID property is not supported in ${taskModel}; use :ID:`);
      }
      const id = properties.get(identityKey);
      if (!id) throw new OrgTaskParseError(sourcePath, line, `${match[1]} heading is missing ${identityKey}`);
      const handleProperty = properties.get('HANDLE');
      if (handleProperty !== undefined && !isValidTaskSlug(handleProperty)) {
        throw new OrgTaskParseError(
          sourcePath,
          line,
          `invalid :HANDLE: value '${handleProperty}' in task ${id}: expected a slug`
        );
      }
      const previous = taskById.get(id);
      if (previous) {
        throw new OrgTaskParseError(sourcePath, line, `duplicate ${identityKey} ${id} (first defined at line ${previous.line})`);
      }

      const task: OrgTask = {
        id,
        ...(handleProperty ? { handle: handleProperty } : {}),
        title: taskTitle,
        state: match[1] as OrgTaskState,
        position,
        ...(parentId !== undefined ? { parentId } : {}),
        dependencies: [
          ...new Set(
            (properties.get('DEPENDS_ON') ?? '')
              .split(',')
              .map((value) => value.trim())
              .filter(Boolean)
          ),
        ],
        tags,
        line,
        description: readOrgTaskDirectBody(lines, { startLine: start, endLine: directEnd }),
        criteria: '',
        criteriaEntries: [],
        custom: [],
        evidenceEntries: [],
      };

      const sections: OrgTaskSectionSpan[] = [];
      const childTasks: Heading[] = [];
      let seenCriteriaLine: number | undefined;
      let seenEvidenceLine: number | undefined;

      for (const child of heading.children) {
        const childLine = child.index + 1;
        const nestedTaskMatch = taskPattern.exec(child.title);
        if (nestedTaskMatch) {
          childTasks.push(child);
          continue;
        }

        const kind = classifySection(child.title);
        const legacyGuidance = LEGACY_SECTION_DIAGNOSTICS.get(child.title);
        if (legacyGuidance !== undefined) {
          throw new OrgTaskParseError(
            sourcePath,
            childLine,
            `legacy section heading '${child.title}' in task ${id} is not supported in ${taskModel}; ${legacyGuidance}`
          );
        }
        if (LEGACY_ENTRY_TITLE_PREFIX_PATTERN.test(child.title.trim())) {
          throw new OrgTaskParseError(
            sourcePath,
            childLine,
            `direct entry heading '${child.title}' in task ${id} is not allowed; place entries under the 'Criteria' or 'Evidences' container without a legacy 'Criterion:' or 'Evidence:' prefix`
          );
        }
        if (kind !== 'evidence' && child.title !== ORG_TASK_HISTORICAL_EVIDENCE) {
          assertNoNestedTasks(child.children, sourcePath, id, line, { title: child.title, line: childLine }, taskPattern, taskModel);
        }

        if (kind === 'criteria' || kind === 'evidence') {
          const childEnd = clampEnd(child.end);
          if (
            child.index + 1 < childEnd &&
            /^\s*:PROPERTIES:\s*$/i.test(doc.visible[child.index + 1])
          ) {
            throw new OrgTaskParseError(
              sourcePath,
              childLine,
              `container '${child.title}' in task ${id} must not have a PROPERTIES drawer`
            );
          }
        }

        if (kind === 'criteria') {
          if (seenCriteriaLine !== undefined) {
            throw new OrgTaskParseError(
              sourcePath,
              childLine,
              `duplicate acceptance criteria section (${child.title}) in task ${id} (first defined at line ${seenCriteriaLine})`
            );
          }
          seenCriteriaLine = childLine;
          const criteriaBySlug = new Map<string, number>();
          for (const entryHeading of child.children) {
            const entryLine = entryHeading.index + 1;
            if (taskPattern.exec(entryHeading.title)) {
              throw new OrgTaskParseError(
                sourcePath,
                entryLine,
                `task heading inside Criteria of task ${id} is not allowed; Criteria contains only criterion entries`
              );
            }
            const { title, tags } = parseOrgHeadlineTags(entryHeading.title, sourcePath, entryLine);
            if (tags.length > 0) {
              throw new OrgTaskParseError(sourcePath, entryLine, `Criterion '${title}' must not have headline tags`);
            }
            const drawer = parseEntryDrawer(doc, entryHeading, clampEnd(entryHeading.end), sourcePath);
            let entry;
            try {
              entry = parseOrgTaskEntryProperties(sourcePath, entryLine, drawer.properties, title);
            } catch (error) {
              if (error instanceof OrgTaskCriterionParseError) {
                throw new OrgTaskParseError(error.sourcePath, error.line, error.detail);
              }
              throw error;
            }
            const previousEntry = entryIdById.get(entry.id);
            if (previousEntry) {
              throw new OrgTaskParseError(
                sourcePath,
                entryLine,
                `duplicate entry ID ${entry.id} (first defined at line ${previousEntry.line})`
              );
            }
            entryIdById.set(entry.id, { slug: entry.slug, line: entryLine });
            if (criteriaBySlug.has(entry.slug)) {
              throw new OrgTaskParseError(
                sourcePath,
                entryLine,
                `duplicate Criterion slug '${entry.slug}' in task ${id} (first defined at line ${criteriaBySlug.get(entry.slug)})`
              );
            }
            criteriaBySlug.set(entry.slug, entryLine);
            const body = lines
              .slice(drawer.bodyStartLine, clampEnd(entryHeading.end))
              .map((entryLine2) => entryLine2.raw)
              .join('')
              .trim();
            try {
              task.criteriaEntries.push({ ...parseCriterionEntry(entry, body, sourcePath), line: entryLine });
            } catch (error) {
              if (error instanceof OrgTaskCriterionParseError) {
                throw new OrgTaskParseError(error.sourcePath, error.line, error.detail);
              }
              throw error;
            }
          }
          task.criteria = rawBody(child).trim();
        } else if (kind === 'evidence') {
          if (seenEvidenceLine !== undefined) {
            throw new OrgTaskParseError(
              sourcePath,
              childLine,
              `duplicate evidence section (${child.title}) in task ${id} (first defined at line ${seenEvidenceLine})`
            );
          }
          seenEvidenceLine = childLine;
          const evidenceBySlug = new Map<string, number>();
          for (const entryHeading of child.children) {
            const entryLine = entryHeading.index + 1;
            if (taskPattern.exec(entryHeading.title)) {
              throw new OrgTaskParseError(
                sourcePath,
                entryLine,
                `task heading inside Evidences of task ${id} is not allowed; Evidences contains only material entries`
              );
            }
            const { title, tags } = parseOrgHeadlineTags(entryHeading.title, sourcePath, entryLine);
            if (tags.length > 0) {
              throw new OrgTaskParseError(sourcePath, entryLine, `Evidence material '${title}' must not have headline tags`);
            }
            const drawer = parseEntryDrawer(doc, entryHeading, clampEnd(entryHeading.end), sourcePath);
            let entry;
            try {
              entry = parseOrgTaskEntryProperties(sourcePath, entryLine, drawer.properties, title);
            } catch (error) {
              if (error instanceof OrgTaskCriterionParseError) {
                throw new OrgTaskParseError(error.sourcePath, error.line, error.detail);
              }
              throw error;
            }
            const previousEntry = entryIdById.get(entry.id);
            if (previousEntry) {
              throw new OrgTaskParseError(
                sourcePath,
                entryLine,
                `duplicate entry ID ${entry.id} (first defined at line ${previousEntry.line})`
              );
            }
            entryIdById.set(entry.id, { slug: entry.slug, line: entryLine });
            if (evidenceBySlug.has(entry.slug)) {
              throw new OrgTaskParseError(
                sourcePath,
                entryLine,
                `duplicate Evidence slug '${entry.slug}' in task ${id} (first defined at line ${evidenceBySlug.get(entry.slug)})`
              );
            }
            evidenceBySlug.set(entry.slug, entryLine);
            const body = lines
              .slice(drawer.bodyStartLine, clampEnd(entryHeading.end))
              .map((entryLine2) => entryLine2.raw)
              .join('')
              .trim();
            try {
              task.evidenceEntries.push({ ...parseEvidenceEntry(entry, body, sourcePath), line: entryLine });
            } catch (error) {
              if (error instanceof OrgTaskCriterionParseError) {
                throw new OrgTaskParseError(error.sourcePath, error.line, error.detail);
              }
              throw error;
            }
          }
          task.evidence = rawBody(child);
        } else if (kind === 'cancellation') {
          if (task.cancellation !== undefined) {
            throw new OrgTaskParseError(sourcePath, childLine, `duplicate Cancellation section in task ${id}`);
          }
          task.cancellation = rawBody(child);
        } else {
          task.custom.push({ title: child.title, content: rawBody(child) });
        }

        sections.push({
          kind,
          title: child.title,
          level: child.level,
          startLine: child.index,
          endLine: clampEnd(child.end),
          contentStartLine: child.index + 1,
        });
      }

      Object.assign(
        task,
        parseOrgTaskDispatchDeclaration(
          propertyDrawer,
          sourcePath,
          id,
          position,
          childTasks.length > 0,
          continuations
        ),
        parseOrgTaskWorkflowDeclaration(
          propertyDrawer,
          doc.visible,
          sourcePath,
          id,
          line,
          continuations
        )
      );

      const subheadings: Array<{ line: number; level: number; title: string }> = [];
      collectSubheadings(heading.children, subheadings);

      const allowsLeafWaiting = task.kind === 'decision';
      if (task.state === 'WAITING' && childTasks.length === 0 && !allowsLeafWaiting) {
        throw new OrgTaskParseError(
          sourcePath,
          line,
          `WAITING is only allowed on parent tasks; task ${id} at '${position}' has no child tasks`
        );
      }
      if (task.state === 'ABORTED' && childTasks.length > 0) {
        throw new OrgTaskParseError(
          sourcePath,
          line,
          `ABORTED is only allowed on leaf tasks; task ${id} at '${position}' has child tasks`
        );
      }
      if (task.state === 'VERIFY' && childTasks.length > 0) {
        throw new OrgTaskParseError(
          sourcePath,
          line,
          `VERIFY is only allowed on leaf tasks; task ${id} at '${position}' has child tasks`
        );
      }

      taskById.set(id, task);
      tasks.push({
        task,
        level: heading.level,
        startLine: heading.index,
        endLine: taskEnd,
        headingLine: heading.index,
        planningEndLine,
        ...(propertyDrawer ? { propertyDrawer } : {}),
        directBodyStartLine: start,
        directBodyEndLine: directEnd,
        sections,
        subheadings,
      });
      visit(childTasks, position, id);
    }
  }

  visit(doc.roots);

  const tasksByHandle = new Map<string, string>();
  for (const { task } of tasks) {
    if (!task.handle) continue;
    const previousTaskId = tasksByHandle.get(task.handle);
    if (previousTaskId) {
      throw new OrgTaskParseError(
        sourcePath,
        task.line,
        `duplicate :HANDLE: ${task.handle} in task ${task.id} (first assigned to task ${previousTaskId})`
      );
    }
    tasksByHandle.set(task.handle, task.id);
  }

  const tasksById = new Map(tasks.map(({ task }) => [task.id, task]));
  const dependencyHandleTasks = new Map(
    tasks.flatMap(({ task }) => (task.handle ? [[task.handle, task] as const] : []))
  );
  for (const { task } of tasks) {
    for (const dependency of task.dependencies) {
      try {
        resolveOrgTaskDependencyValue(dependency, tasksById, dependencyHandleTasks);
      } catch (error) {
        throw new OrgTaskParseError(
          sourcePath,
          task.line,
          error instanceof Error ? error.message : String(error)
        );
      }
    }
  }

  return {
    sourcePath,
    taskModel,
    ...(todoDeclaration ? { todoDeclaration } : {}),
    hasBom,
    eol,
    trailingNewline,
    firstHeadingLine,
    lines,
    tasks,
  };
}

export function parseOrgTasksDocumentOrEmpty(
  content: string,
  sourcePath: string,
  options?: ParseOrgTasksOptions
): OrgTasksDocument {
  const hasBom = content.startsWith('\uFEFF');
  const withoutBom = hasBom ? content.slice(1) : content;
  if (withoutBom.trim() === '') {
    return {
      sourcePath,
      taskModel: options?.expectedTaskModel ?? ORG_TASK_MODEL_WORKFLOW_V1,
      hasBom,
      eol: withoutBom.includes('\r\n') ? '\r\n' : '\n',
      trailingNewline: true,
      firstHeadingLine: 0,
      lines: [],
      tasks: [],
    };
  }
  return parseOrgTasksDocument(content, sourcePath, options);
}

export function readOrgTasks(
  content: string,
  sourcePath: string,
  options?: ParseOrgTasksOptions
): OrgTask[] {
  return parseOrgTasksDocument(content, sourcePath, options).tasks.map((entry) => entry.task);
}
