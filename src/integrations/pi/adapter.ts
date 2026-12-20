import path from 'node:path';
import type {
  HostAdapterDefinition,
  HostAdapterSyncContext,
} from '../../core/host-adapters/registry.js';
import { ORG_SKILL_GUIDANCE } from '../../core/org-authoring-guidance.js';

export const PI_EXTENSION_DIR_SEGMENTS = ['.pi', 'extensions', 'openspec'] as const;
export const PI_EXTENSION_FILE_NAMES = [
  'index.ts',
  'tools.ts',
  'harness.ts',
  'plan.ts',
  'question.ts',
  'shared.ts',
] as const;
export const PI_MANAGED_EXTENSION_HEADER = '// Managed by OpenSpec — do not edit manually';

/** Resolve the project-local managed `.pi/extensions/openspec` directory. */
export function resolvePiExtensionDir(projectPath: string): string {
  return path.join(projectPath, ...PI_EXTENSION_DIR_SEGMENTS);
}

/** Resolve one file inside the managed extension directory. */
export function resolvePiExtensionFilePath(projectPath: string, fileName: string): string {
  return path.join(resolvePiExtensionDir(projectPath), fileName);
}

/** Resolve the single-file extension path written by earlier releases. */
export function resolveLegacyPiExtensionPath(projectPath: string): string {
  return path.join(projectPath, '.pi', 'extensions', 'openspec.ts');
}

/** Check whether file content carries OpenSpec's managed header marker. */
export function isManagedPiExtension(content: string): boolean {
  return content.replace(/^\uFEFF/, '').startsWith(PI_MANAGED_EXTENSION_HEADER);
}

export interface PiExtensionFile {
  path: string;
  content: string;
}

/**
 * Render the zero-dependency Pi extension as the managed directory's six files.
 *
 * The entry only wires commands and hooks together; each module owns one
 * concern. Generated modules import each other with explicit `.ts` specifiers
 * and never import a Pi runtime package.
 */
export function renderPiExtensionFiles(): PiExtensionFile[] {
  return [
    {
      path: path.join(...PI_EXTENSION_DIR_SEGMENTS, 'index.ts'),
      content: renderPiExtensionIndexSource(),
    },
    {
      path: path.join(...PI_EXTENSION_DIR_SEGMENTS, 'tools.ts'),
      content: renderPiExtensionToolsSource(),
    },
    {
      path: path.join(...PI_EXTENSION_DIR_SEGMENTS, 'harness.ts'),
      content: renderPiExtensionHarnessSource(),
    },
    {
      path: path.join(...PI_EXTENSION_DIR_SEGMENTS, 'plan.ts'),
      content: renderPiExtensionPlanSource(),
    },
    {
      path: path.join(...PI_EXTENSION_DIR_SEGMENTS, 'question.ts'),
      content: renderPiExtensionQuestionSource(),
    },
    {
      path: path.join(...PI_EXTENSION_DIR_SEGMENTS, 'shared.ts'),
      content: renderPiExtensionSharedSource(),
    },
  ];
}

function renderPiExtensionIndexSource(): string {
  return `// Managed by OpenSpec — do not edit manually
import { registerHarness } from './harness.ts';
import { registerPlan } from './plan.ts';
import { registerQuestionTool } from './question.ts';
import { registerTools } from './tools.ts';
import type { PiExtensionAPI } from './shared.ts';

export { isAllowedPlanCommand, isWritablePlanPath, renderPlanWidgetLines, resolveCurrentPlanDir } from './plan.ts';

export default function openspecExtension(pi: PiExtensionAPI): void {
  registerTools(pi);
  registerQuestionTool(pi);
  registerHarness(pi);
  registerPlan(pi);
}
`;
}

function renderPiExtensionToolsSource(): string {
  return `// Managed by OpenSpec — do not edit manually
import { ORG_AUTHORING_GUIDANCE, appendStoreArg, formatToolResult, optionalString, requireNonEmptyString, resolveWorkingDir, runOpenSpecJson, type PiExtensionAPI } from './shared.ts';

export function registerTools(pi: PiExtensionAPI): void {
  pi.registerTool({
    name: 'openspec_task_list',
    label: 'OpenSpec Task List',
    description: 'List native Org tasks for an OpenSpec change in document order.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        change: { type: 'string', description: 'OpenSpec change ID.' },
        store: { type: 'string', description: 'Optional shared store ID.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
      required: ['change'],
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const change = requireNonEmptyString(params, 'change');
      const args = ['task', 'list', '--change', change, '--json'];
      appendStoreArg(args, params);
      const payload = await runOpenSpecJson(args, {
        cwd: resolveWorkingDir(params, ctx),
        signal,
      });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'openspec_task_show',
    label: 'OpenSpec Task Show',
    description: 'Inspect one Org task by stable id:<id> (or position).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        change: { type: 'string', description: 'OpenSpec change ID.' },
        taskId: { type: 'string', description: 'Stable id:<id> returned by the CLI (or display position).' },
        sections: {
          type: 'string',
          description: 'Optional sections: comma-separated description,criteria,evidence,custom or "all".',
        },
        store: { type: 'string', description: 'Optional shared store ID.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
      required: ['change', 'taskId'],
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const change = requireNonEmptyString(params, 'change');
      const taskId = requireNonEmptyString(params, 'taskId');
      const sections = optionalString(params, 'sections');
      const args = ['task', 'show', taskId, '--change', change, '--json'];
      if (sections !== undefined) {
        args.push('--sections', sections);
      }
      appendStoreArg(args, params);
      const payload = await runOpenSpecJson(args, {
        cwd: resolveWorkingDir(params, ctx),
        signal,
      });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'openspec_task_next',
    label: 'OpenSpec Task Next',
    description:
      'Start or advance the next Org task, list every ready leaf candidate, or explicitly start the next task and return the role contract guidance.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        change: { type: 'string', description: 'OpenSpec change ID.' },
        start: { type: 'boolean', description: 'Explicitly start the next task; omit for a read-only query.' },
        runnable: {
          type: 'boolean',
          description:
            'List every ready, resumable and blocked leaf task without starting a writer.',
        },
        waves: {
          type: 'boolean',
          description:
            'Group the --runnable snapshot into mutex waves; requires runnable: true.',
        },
        role: {
          type: 'string',
          enum: ['solo', 'planner', 'executor', 'verifier'],
          description: 'Execution role contract for --start: solo, planner, executor, or verifier (default: solo).',
        },
        store: { type: 'string', description: 'Optional shared store ID.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
      required: ['change'],
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const change = requireNonEmptyString(params, 'change');
      const args = ['task', 'next', '--change', change, '--json'];
      if (params.start === true) args.push('--start');
      if (params.runnable === true) args.push('--runnable');
      // waves is forwarded as given: pairing it with --runnable stays the
      // CLI rule, so a lone waves value reaches the CLI and surfaces its error.
      if (params.waves === true) args.push('--waves');
      const role = optionalString(params, 'role');
      if (role !== undefined) args.push('--role', role);
      appendStoreArg(args, params);
      const payload = await runOpenSpecJson(args, {
        cwd: resolveWorkingDir(params, ctx),
        signal,
      });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'openspec_task_ready',
    label: 'OpenSpec Task Ready',
    description: 'Check whether all Org tasks in a change are DONE with verified passing evidence.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        change: { type: 'string', description: 'OpenSpec change ID.' },
        store: { type: 'string', description: 'Optional shared store ID.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
      required: ['change'],
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const change = requireNonEmptyString(params, 'change');
      const args = ['task', 'ready', '--change', change, '--json'];
      appendStoreArg(args, params);
      const payload = await runOpenSpecJson(args, {
        cwd: resolveWorkingDir(params, ctx),
        signal,
        allowNonZeroJsonReport: true,
      });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'openspec_validate',
    label: 'OpenSpec Validate',
    description: 'Validate OpenSpec changes and specifications via CLI.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        item: { type: 'string', description: 'Optional change or spec ID to validate.' },
        all: { type: 'boolean', description: 'Validate all active changes and specs.' },
        changes: { type: 'boolean', description: 'Validate all active changes.' },
        specs: { type: 'boolean', description: 'Validate all main specifications.' },
        archived: { type: 'boolean', description: 'Validate archived changes for task completion.' },
        report: {
          type: 'string',
          enum: ['full', 'findings'],
          description: 'Bulk validation report mode.',
        },
        type: {
          type: 'string',
          enum: ['change', 'spec'],
          description: 'Disambiguate item type when ambiguous.',
        },
        strict: { type: 'boolean', description: 'Enable strict validation mode.' },
        store: { type: 'string', description: 'Optional shared store ID.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const item = optionalString(params, 'item');
      const report = optionalString(params, 'report');
      const itemType = optionalString(params, 'type');
      const args = ['validate'];
      if (item !== undefined) args.push(item);
      if (params.all === true) args.push('--all');
      if (params.changes === true) args.push('--changes');
      if (params.specs === true) args.push('--specs');
      if (params.archived === true) args.push('--archived');
      if (report !== undefined) args.push('--report', report);
      if (itemType !== undefined) args.push('--type', itemType);
      if (params.strict === true) args.push('--strict');
      args.push('--no-interactive', '--json');
      appendStoreArg(args, params);
      const payload = await runOpenSpecJson(args, {
        cwd: resolveWorkingDir(params, ctx),
        signal,
        allowNonZeroJsonReport: true,
      });
      return formatToolResult(payload);
    },
  });
}
`;
}

function renderPiExtensionHarnessSource(): string {
  return `// Managed by OpenSpec — do not edit manually
import * as path from 'node:path';
import { HARNESS_NEWLINE, ORG_AUTHORING_GUIDANCE, asHarnessArray, asHarnessNumber, asHarnessRecord, asHarnessString, resolveHarnessCwd, runOpenSpecJson, type PiExtensionAPI, type PiExtensionContext } from './shared.ts';

const HARNESS_CUSTOM_TYPE = 'openspec-harness';
const HARNESS_BINDING_TYPE = 'openspec-harness-binding';
const HARNESS_TIMEOUT_MS = 4000;
const HARNESS_FAILURE_COOLDOWN_MS = 5000;
const HARNESS_LIVING_PLANNING =
  'OpenSpec change documents are living: update proposal, design, specs, or tasks as facts change, then continue.';
const HARNESS_LIVING_EXECUTION =
  'OpenSpec change documents and tasks are living: when new facts, constraints, errors, or missed tasks appear, check and update proposal, design, specs, or tasks to keep them aligned with the work.';
const HARNESS_LIVING_VERIFY =
  'OpenSpec change documents and tasks are living: when verification finds a mismatch or new constraint, update the change and re-verify before archiving.';
const HARNESS_MUTATING_TOKENS = [
  'new',
  'create',
  'edit',
  'remove',
  'reorder',
  'move',
  'split',
  'start',
  '--start',
  'cancel',
  'abort',
  'evidence',
  'done',
  'reopen',
  'archive',
  'update',
  'sync',
  'init',
];

interface PiHarnessActive {
  rootPath: string;
  store?: string;
  changes: string[];
}

interface PiHarnessGuidance {
  code?: string;
  message: string;
}

interface PiHarnessBinding {
  change: string;
  rootPath: string;
  store?: string;
}

interface PiHarnessSnapshot {
  change: string;
  stageKind: string;
  fingerprint: string;
  content: string;
}

interface PiHarnessPendingCall {
  relevant: boolean;
  change?: string;
}

interface PiHarnessPendingReminder {
  change: string;
  fingerprint: string;
  content: string;
}

interface PiHarnessState {
  rootPath?: string;
  store?: string;
  binding?: PiHarnessBinding;
  snapshot?: PiHarnessSnapshot;
  lastInjectedFingerprint?: string;
  pendingTurnUpdate?: PiHarnessSnapshot;
  pendingLivingReminder?: PiHarnessPendingReminder;
  pendingCalls: Map<string, PiHarnessPendingCall>;
  runActivity: boolean;
  settleRemindedFingerprint?: string;
  lastGuidance?: PiHarnessGuidance;
  failureUntil: number;
}

function createHarnessState(): PiHarnessState {
  return {
    pendingCalls: new Map<string, PiHarnessPendingCall>(),
    runActivity: false,
    failureUntil: 0,
  };
}


function harnessClip(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return text.slice(0, Math.max(0, maxLength - 3)) + '...';
}

function harnessSplitWhitespace(text: string): string[] {
  const tokens: string[] = [];
  let current = '';
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 32 || code === 9 || code === 10 || code === 13) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += text[index];
    }
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function harnessStripQuotes(token: string): string {
  if (token.length < 2) return token;
  const first = token[0];
  const last = token[token.length - 1];
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
    return token.slice(1, -1);
  }
  return token;
}

function harnessStoreArgs(store?: string): string[] {
  return store !== undefined ? ['--store', store] : [];
}

function harnessCommand(command: string, store?: string): string {
  return store !== undefined ? command + ' --store ' + store : command;
}

function harnessOptionalGraphView(change: string, store?: string): string {
  return (
    'Optional graph view (not a pre-start step): ' +
    harnessCommand('openspec task graph --change ' + change + ' --json', store) +
    ' (or openspec graph) only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans.'
  );
}


function harnessIsNameChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 45 ||
    code === 46
  );
}

function harnessContainsChangeName(text: string, name: string): boolean {
  if (name.length === 0) return false;
  let start = 0;
  while (start <= text.length - name.length) {
    const index = text.indexOf(name, start);
    if (index === -1) return false;
    const before = index > 0 ? text.charCodeAt(index - 1) : 0;
    const after = index + name.length < text.length ? text.charCodeAt(index + name.length) : 0;
    if (!harnessIsNameChar(before) && !harnessIsNameChar(after)) return true;
    start = index + 1;
  }
  return false;
}

function harnessMatchActiveChanges(prompt: string | undefined, names: readonly string[]): string[] {
  if (!prompt || prompt.length === 0) return [];
  const matched: string[] = [];
  for (const name of names) {
    if (harnessContainsChangeName(prompt, name)) matched.push(name);
  }
  return matched;
}

function harnessToolCallId(event: Record<string, unknown>): string | undefined {
  const value = event.toolCallId;
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function harnessExtractChangeArg(event: Record<string, unknown>): string | undefined {
  const input = asHarnessRecord(event.input);
  if (!input) return undefined;
  const direct = asHarnessString(input.change);
  if (direct && direct.trim().length > 0) return direct.trim();
  const command = asHarnessString(input.command);
  if (!command) return undefined;
  const tokens = harnessSplitWhitespace(command);
  for (let index = 0; index < tokens.length - 1; index += 1) {
    if (tokens[index] === '--change') return harnessStripQuotes(tokens[index + 1]);
  }
  return undefined;
}

function harnessIsChangePath(target: string, rootPath: string): boolean {
  const resolvedTarget = path.resolve(rootPath, target);
  const relative = path.relative(rootPath, resolvedTarget);
  if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
    return false;
  }
  const segments = relative.split(path.sep);
  return segments.length >= 3 && segments[0] === 'openspec' && segments[1] === 'changes';
}

function harnessIsRelevantToolCall(
  event: Record<string, unknown>,
  rootPath?: string
): boolean {
  const toolName = asHarnessString(event.toolName) || '';
  if (toolName.indexOf('openspec_') === 0) return true;
  const input = asHarnessRecord(event.input);
  if (!input) return false;
  const command = asHarnessString(input.command);
  if (command && command.indexOf('openspec') !== -1) return true;
  if (toolName === 'edit' || toolName === 'write') {
    const target = asHarnessString(input.path) || asHarnessString(input.file_path);
    if (target && rootPath && harnessIsChangePath(target, rootPath)) return true;
  }
  return false;
}

function harnessIsMutatingCommand(command: string): boolean {
  if (command.indexOf('openspec') === -1) return false;
  const tokens = harnessSplitWhitespace(command);
  for (const token of tokens) {
    if (HARNESS_MUTATING_TOKENS.indexOf(harnessStripQuotes(token)) !== -1) return true;
  }
  return false;
}

function harnessFindGuidance(value: unknown): PiHarnessGuidance | undefined {
  const record = asHarnessRecord(value);
  if (!record) return undefined;
  const candidates: unknown[] = [record.guidance];
  const details = asHarnessRecord(record.details);
  if (details) {
    candidates.push(details.guidance);
    for (const item of asHarnessArray(details.started)) {
      const started = asHarnessRecord(item);
      if (started) candidates.push(started.guidance);
    }
  }
  for (const candidate of candidates) {
    const guidanceRecord = asHarnessRecord(candidate);
    if (!guidanceRecord) continue;
    const message = asHarnessString(guidanceRecord.message);
    if (!message || message.trim().length === 0) continue;
    const code = asHarnessString(guidanceRecord.code);
    return code !== undefined ? { code, message } : { message };
  }
  return undefined;
}

function harnessGuidanceFromText(text: string): PiHarnessGuidance | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return harnessFindGuidance(parsed);
  } catch {
    return undefined;
  }
}

function harnessGuidanceFromEvent(event: Record<string, unknown>): PiHarnessGuidance | undefined {
  for (const source of [event.details, event.structuredContent]) {
    const found = harnessFindGuidance(source);
    if (found) return found;
  }
  const detailsRecord = asHarnessRecord(event.details);
  if (detailsRecord) {
    const output = asHarnessString(detailsRecord.output);
    if (output) {
      const found = harnessGuidanceFromText(output);
      if (found) return found;
    }
  }
  for (const block of asHarnessArray(event.content)) {
    const blockRecord = asHarnessRecord(block);
    const text = blockRecord ? asHarnessString(blockRecord.text) : undefined;
    if (!text) continue;
    const found = harnessGuidanceFromText(text);
    if (found) return found;
  }
  return undefined;
}

function harnessLivingReminder(stageKind: string): string {
  if (stageKind === 'planning') return HARNESS_LIVING_PLANNING;
  if (stageKind === 'verify-archive') return HARNESS_LIVING_VERIFY;
  return HARNESS_LIVING_EXECUTION;
}

function harnessLivingReminderMessage(change: string, stageKind: string): string {
  return (
    'OpenSpec harness - change ' +
    change +
    ' [living change] ' +
    harnessLivingReminder(stageKind)
  );
}

function harnessIsLivingChangeActivity(
  event: Record<string, unknown>,
  rootPath: string | undefined,
  isError: boolean
): boolean {
  if (isError) return false;
  const toolName = asHarnessString(event.toolName) || '';
  const input = asHarnessRecord(event.input);
  if (toolName === 'edit' || toolName === 'write') {
    return harnessIsRelevantToolCall(event, rootPath);
  }
  if (toolName === 'openspec_task_next') return input !== undefined && input.start === true;
  if (toolName === 'bash') {
    const command = input ? asHarnessString(input.command) : undefined;
    return command !== undefined && harnessIsMutatingCommand(command);
  }
  return false;
}

function harnessDescribeCandidate(value: unknown): string {
  const record = asHarnessRecord(value);
  if (!record) return 'unknown task';
  const position = asHarnessString(record.position);
  const orgId = asHarnessString(record.orgId) || asHarnessString(record.id);
  const title = asHarnessString(record.title);
  let label = position || (orgId ? 'id:' + orgId : 'unknown task');
  if (position && orgId) label += ' id:' + orgId;
  if (title && title.trim().length > 0) label += ' "' + title + '"';
  return label;
}

function harnessDescribeCandidateList(values: readonly unknown[], limit: number): string {
  const parts: string[] = [];
  for (let index = 0; index < values.length && index < limit; index += 1) {
    parts.push(harnessDescribeCandidate(values[index]));
  }
  if (values.length > limit) parts.push('+' + String(values.length - limit) + ' more');
  return parts.join('; ');
}

function harnessDescribeWaves(waves: readonly unknown[], limit: number, taskLimit: number): string {
  const parts: string[] = [];
  for (let index = 0; index < waves.length && index < limit; index += 1) {
    const record = asHarnessRecord(waves[index]);
    const waveIndex = record ? asHarnessNumber(record.index) : undefined;
    const tasks = record ? asHarnessArray(record.tasks) : [];
    parts.push(
      'Wave ' +
        String(waveIndex === undefined ? index + 1 : waveIndex) +
        ': ' +
        harnessDescribeCandidateList(tasks, taskLimit)
    );
  }
  if (waves.length > limit) parts.push('+' + String(waves.length - limit) + ' more waves');
  return parts.join('; ');
}

function harnessDescribeBlockedList(values: readonly unknown[], limit: number): string {
  const parts: string[] = [];
  for (let index = 0; index < values.length && index < limit; index += 1) {
    const record = asHarnessRecord(values[index]);
    let text = harnessDescribeCandidate(values[index]);
    if (record) {
      const blockers = asHarnessArray(record.blockedBy);
      if (blockers.length > 0) {
        const blocker = asHarnessRecord(blockers[0]);
        if (blocker) {
          const dependencyPosition = asHarnessString(blocker.dependencyPosition);
          const dependencyId = asHarnessString(blocker.dependencyId);
          const reason = asHarnessString(blocker.reason);
          const target = dependencyPosition || dependencyId || 'unknown dependency';
          text += ' waits on ' + target + (reason ? ' (' + reason + ')' : '');
        }
      } else {
        const reason = asHarnessString(record.reason);
        if (reason) text += ' waits on ' + reason;
        else text += ' is blocked';
      }
    }
    parts.push(text);
  }
  if (values.length > limit) parts.push('+' + String(values.length - limit) + ' more');
  return parts.join('; ');
}

function harnessCandidateIds(values: readonly unknown[]): string {
  const ids: string[] = [];
  for (const value of values) {
    const record = asHarnessRecord(value);
    const orgId = record ? asHarnessString(record.orgId) || asHarnessString(record.id) : undefined;
    if (orgId) ids.push(orgId);
  }
  return ids.join(',');
}

async function loadHarnessActive(
  cwd: string,
  signal?: AbortSignal
): Promise<PiHarnessActive | undefined> {
  let payload: Record<string, unknown>;
  try {
    payload = await runOpenSpecJson(['list', '--json'], {
      cwd,
      signal,
      timeoutMs: HARNESS_TIMEOUT_MS,
    });
  } catch {
    return undefined;
  }
  const changesRaw = payload.changes;
  if (!Array.isArray(changesRaw)) return undefined;
  const root = asHarnessRecord(payload.root);
  const rootPath = root ? asHarnessString(root.path) : undefined;
  if (!root || !rootPath || rootPath.trim().length === 0) return undefined;
  const changes: string[] = [];
  for (const item of changesRaw) {
    const record = asHarnessRecord(item);
    const name = record ? asHarnessString(record.name) : undefined;
    if (name && name.length > 0 && changes.indexOf(name) === -1) changes.push(name);
  }
  changes.sort();
  const store = asHarnessString(root.store_id);
  const active: PiHarnessActive = { rootPath: path.resolve(rootPath), changes };
  if (store && store.length > 0) active.store = store;
  return active;
}

function readHarnessBinding(
  ctx: PiExtensionContext | undefined,
  active: PiHarnessActive
): string | undefined {
  try {
    const manager = ctx && ctx.sessionManager ? ctx.sessionManager : undefined;
    if (!manager || typeof manager.getEntries !== 'function') return undefined;
    const entries = manager.getEntries();
    if (!Array.isArray(entries)) return undefined;
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = asHarnessRecord(entries[index]);
      if (!entry || entry.type !== 'custom' || entry.customType !== HARNESS_BINDING_TYPE) {
        continue;
      }
      const data = asHarnessRecord(entry.data);
      if (!data) return undefined;
      const change = data.change;
      if (typeof change !== 'string' || change.length === 0) return undefined;
      const rootPath = asHarnessString(data.rootPath);
      if (!rootPath || path.resolve(rootPath) !== path.resolve(active.rootPath)) return undefined;
      const store = asHarnessString(data.store);
      if ((store || undefined) !== (active.store || undefined)) return undefined;
      return active.changes.indexOf(change) !== -1 ? change : undefined;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function buildHarnessSnapshot(
  cwd: string,
  active: PiHarnessActive,
  change: string,
  guidance: PiHarnessGuidance | undefined,
  signal?: AbortSignal
): Promise<PiHarnessSnapshot | undefined> {
  const store = active.store;
  const storeArgs = harnessStoreArgs(store);
  let status: Record<string, unknown>;
  try {
    status = await runOpenSpecJson(['status', '--change', change, '--json', ...storeArgs], {
      cwd,
      signal,
      timeoutMs: HARNESS_TIMEOUT_MS,
    });
  } catch {
    return undefined;
  }
  const isPlanningComplete = status.isPlanningComplete;
  if (typeof isPlanningComplete !== 'boolean') return undefined;
  if (!isPlanningComplete) {
    const artifacts = asHarnessArray(status.artifacts);
    let target: Record<string, unknown> | undefined;
    for (const item of artifacts) {
      const record = asHarnessRecord(item);
      if (record && record.status === 'ready' && record.optional !== true) {
        target = record;
        break;
      }
    }
    if (!target) {
      for (const item of artifacts) {
        const record = asHarnessRecord(item);
        if (record && record.status === 'ready') {
          target = record;
          break;
        }
      }
    }
    if (!target) {
      for (const item of artifacts) {
        const record = asHarnessRecord(item);
        if (record && record.status === 'blocked') {
          target = record;
          break;
        }
      }
    }
    if (!target) {
      for (const item of artifacts) {
        const record = asHarnessRecord(item);
        if (record && record.status !== 'done' && record.status !== 'skipped') {
          target = record;
          break;
        }
      }
    }
    if (!target) return undefined;
    const artifactId = asHarnessString(target.id);
    if (!artifactId) return undefined;
    const artifactStatus = asHarnessString(target.status) || 'unknown';
    const outputPath = asHarnessString(target.outputPath) || '';
    const missingDeps = asHarnessArray(target.missingDeps).filter(
      (value): value is string => typeof value === 'string'
    );
    const lines = ['OpenSpec harness - change ' + change + ' [planning: ' + artifactId + ']'];
    if (missingDeps.length > 0) {
      lines.push('Missing dependencies: ' + missingDeps.join(', ') + '.');
    }
    if (outputPath.length > 0) {
      lines.push('Next artifact: ' + artifactId + ' -> ' + outputPath);
    }
    if (outputPath.toLowerCase().endsWith('.org')) {
      lines.push(ORG_AUTHORING_GUIDANCE);
    }
    if (artifactId === 'tasks') {
      lines.push(
        'Before creating tasks, confirm each leaf covers one smallest coherent behavior and preview structure changes as instructed.'
      );
    }
    lines.push(HARNESS_LIVING_PLANNING);
    lines.push(
      'Start or advance the current task with ' +
        harnessCommand('openspec task next --start --change ' + change + ' --json', store) +
        ' (returns roleContract and start guidance).'
    );
    lines.push(
      'Inspect waves: ' +
        harnessCommand(
          'openspec task next --runnable --waves --change ' + change + ' --json',
          store
        )
    );
    lines.push(
      'Run: ' +
        harnessCommand(
          'openspec instructions ' + artifactId + ' --change ' + change + ' --json',
          store
        )
    );
    if (guidance && guidance.message.length > 0) {
      lines.push('CLI guidance: ' + guidance.message);
    }
    const fingerprint = [
      'planning',
      change,
      artifactId,
      artifactStatus,
      outputPath,
      missingDeps.join(','),
      guidance ? (guidance.code || '') + ':' + guidance.message : '',
    ].join('|');
    return {
      change,
      stageKind: 'planning',
      fingerprint,
      content: lines.join(HARNESS_NEWLINE),
    };
  }
  let runnablePayload: Record<string, unknown>;
  let readyPayload: Record<string, unknown>;
  try {
    runnablePayload = await runOpenSpecJson(
      ['task', 'next', '--runnable', '--waves', '--change', change, '--json', ...storeArgs],
      { cwd, signal, timeoutMs: HARNESS_TIMEOUT_MS }
    );
    readyPayload = await runOpenSpecJson(
      ['task', 'ready', '--change', change, '--json', ...storeArgs],
      { cwd, signal, timeoutMs: HARNESS_TIMEOUT_MS, allowNonZeroJsonReport: true }
    );
  } catch {
    return undefined;
  }
  const runnable = asHarnessRecord(runnablePayload.runnable);
  if (!runnable) return undefined;
  const runnableState = asHarnessString(runnable.state);
  if (
    runnableState !== 'empty' &&
    runnableState !== 'all_done' &&
    runnableState !== 'runnable' &&
    runnableState !== 'blocked'
  ) {
    return undefined;
  }
  const startable = asHarnessArray(runnable.startable);
  const resumable = asHarnessArray(runnable.resumable);
  const blocked = asHarnessArray(runnable.blocked);
  const waves = asHarnessArray(runnablePayload.waves);
  const wavePart = waves.length > 0 ? harnessDescribeWaves(waves, 5, 5) : '';
  const ready = readyPayload.ready;
  if (typeof ready !== 'boolean') return undefined;
  const verifiedDoneCount = asHarnessNumber(readyPayload.verifiedDoneCount) || 0;
  const total = asHarnessNumber(readyPayload.total) || 0;
  const issueCodes: string[] = [];
  const issueLines: string[] = [];
  let firstIssueTaskId: string | undefined;
  for (const item of asHarnessArray(readyPayload.issues)) {
    const record = asHarnessRecord(item);
    if (!record) continue;
    const code = asHarnessString(record.code) || 'issue';
    const message = asHarnessString(record.message) || '';
    issueCodes.push(code);
    if (issueLines.length < 2) {
      issueLines.push('[' + code + '] ' + harnessClip(message, 180));
    }
    if (!firstIssueTaskId) {
      firstIssueTaskId = asHarnessString(record.taskId);
    }
  }
  const guidancePart = guidance
    ? (guidance.code || '') + ':' + guidance.message
    : '';
  if (ready) {
    const lines = [
      'OpenSpec harness - change ' + change + ' [verify and archive]',
      'All Org tasks are verified ready (' + String(verifiedDoneCount) + '/' + String(total) + ').',
      HARNESS_LIVING_VERIFY,
      'Next: run ' + harnessCommand('openspec validate ' + change + ' --strict --json', store),
      'After validation passes and the user confirms: ' + harnessCommand('openspec archive ' + change, store),
    ];
    const fingerprint = ['verify-archive', change, String(verifiedDoneCount), String(total)].join('|');
    return {
      change,
      stageKind: 'verify-archive',
      fingerprint,
      content: lines.join(HARNESS_NEWLINE),
    };
  }
  if (resumable.length > 0) {
    const lines = ['OpenSpec harness - change ' + change + ' [tasks: in progress]'];
    lines.push('Doing: ' + harnessDescribeCandidateList(resumable, 3) + '.');
    if (waves.length > 0) {
      lines.push('Parallel waves: ' + harnessDescribeWaves(waves, 3, 3) + '.');
    }
    lines.push(
      'Start or advance the current task with ' +
        harnessCommand('openspec task next --start --change ' + change + ' --json', store) +
        ' to get the roleContract and start guidance; a manual task start follows the same role contract and scope review.'
    );
    lines.push('Next: verify against acceptance criteria, record evidence, then mark the task done.');
    lines.push(HARNESS_LIVING_EXECUTION);
    const firstCandidate = asHarnessRecord(resumable[0]);
    const firstOrgId = firstCandidate
      ? asHarnessString(firstCandidate.orgId) || asHarnessString(firstCandidate.id)
      : undefined;
    if (firstOrgId) {
      const selector = 'id:' + firstOrgId;
      lines.push(
        'Inspect: ' +
          harnessCommand(
            'openspec task show ' + selector + ' --change ' + change + ' --sections criteria,evidence --json',
            store
          )
      );
      lines.push(
        'Evidence: ' +
          harnessCommand(
            'openspec task evidence ' + selector + ' --change ' + change + ' --result pass --body "<evidence>"',
            store
          )
      );
      lines.push(
        'Complete: ' +
          harnessCommand('openspec task done ' + selector + ' --change ' + change + ' --json', store)
      );
    }
    if (guidance && guidance.message.length > 0) {
      lines.push('CLI guidance: ' + guidance.message);
    }
    const fingerprint = [
      'implementation',
      change,
      runnableState,
      harnessCandidateIds(startable),
      harnessCandidateIds(resumable),
      harnessCandidateIds(blocked),
      String(ready),
      String(verifiedDoneCount),
      String(total),
      issueCodes.join(','),
      wavePart,
      guidancePart,
    ].join('|');
    return {
      change,
      stageKind: 'implementation',
      fingerprint,
      content: lines.join(HARNESS_NEWLINE),
    };
  }
  if (startable.length > 0) {
    const lines = ['OpenSpec harness - change ' + change + ' [tasks: ready to start]'];
    if (waves.length > 0) {
      lines.push('Parallel waves: ' + harnessDescribeWaves(waves, 3, 3) + '.');
    } else {
      lines.push('Ready leaf tasks: ' + harnessDescribeCandidateList(startable, 5) + '.');
    }
    lines.push(
      'Before start, confirm the leaf covers one smallest coherent behavior and has clear acceptance criteria.'
    );
    lines.push(HARNESS_LIVING_EXECUTION);
    lines.push(
      'Recommended start or advance: ' +
        harnessCommand('openspec task next --start --change ' + change + ' --json', store) +
        ' (returns roleContract and start guidance).'
    );
    lines.push(
      'Inspect waves: ' +
        harnessCommand(
          'openspec task next --runnable --waves --change ' + change + ' --json',
          store
        )
    );
    lines.push(harnessOptionalGraphView(change, store));
    lines.push(
      'Document order: ' + harnessCommand('openspec task list --change ' + change + ' --json', store) +
        '; advance the non-conflicting leaves of a wave in parallel.'
    );
    if (guidance && guidance.message.length > 0) {
      lines.push('CLI guidance: ' + guidance.message);
    }
    const fingerprint = [
      'ready-tasks',
      change,
      runnableState,
      harnessCandidateIds(startable),
      harnessCandidateIds(resumable),
      harnessCandidateIds(blocked),
      String(ready),
      String(verifiedDoneCount),
      String(total),
      issueCodes.join(','),
      wavePart,
      guidancePart,
    ].join('|');
    return {
      change,
      stageKind: 'ready-tasks',
      fingerprint,
      content: lines.join(HARNESS_NEWLINE),
    };
  }
  if (runnableState === 'empty') {
    const lines = [
      'OpenSpec harness - change ' + change + ' [tasks: empty]',
      'No Org tasks have been defined yet.',
      ORG_AUTHORING_GUIDANCE,
      HARNESS_LIVING_EXECUTION,
      'Next: create leaf tasks for the change, inspect waves with ' +
        harnessCommand(
          'openspec task next --runnable --waves --change ' + change + ' --json',
          store
        ) +
        ', and start or advance the current task with ' +
        harnessCommand('openspec task next --start --change ' + change + ' --json', store) +
        ' to get the roleContract and start guidance.',
      'Instructions: ' +
        harnessCommand('openspec instructions tasks --change ' + change + ' --json', store),
    ];
    const fingerprint = ['empty-tasks', change, runnableState, String(ready), issueCodes.join(',')].join('|');
    return {
      change,
      stageKind: 'empty-tasks',
      fingerprint,
      content: lines.join(HARNESS_NEWLINE),
    };
  }
  if (runnableState === 'blocked' || blocked.length > 0) {
    const blockedText = harnessDescribeBlockedList(blocked, 3);
    const lines = [
      'OpenSpec harness - change ' + change + ' [tasks: blocked]',
      'Blocked: ' + blockedText + '.',
      HARNESS_LIVING_EXECUTION,
      'Inspect waves: ' +
        harnessCommand(
          'openspec task next --runnable --waves --change ' + change + ' --json',
          store
        ),
      harnessOptionalGraphView(change, store),
    ];
    const fingerprint = [
      'blocked',
      change,
      runnableState,
      harnessCandidateIds(blocked),
      harnessDescribeBlockedList(blocked, 5),
      String(ready),
      issueCodes.join(','),
      wavePart,
    ].join('|');
    return {
      change,
      stageKind: 'blocked',
      fingerprint,
      content: lines.join(HARNESS_NEWLINE),
    };
  }
  const lines = [
    'OpenSpec harness - change ' + change + ' [verify: tasks not ready]',
    'Progress: ' + String(verifiedDoneCount) + '/' + String(total) + ' verified DONE.',
  ];
  if (issueLines.length > 0) lines.push('Issues: ' + issueLines.join('; '));
  lines.push(HARNESS_LIVING_EXECUTION);
  lines.push(
    'Run: ' + harnessCommand('openspec task ready --change ' + change + ' --json', store)
  );
  if (firstIssueTaskId) {
    lines.push(
      'Inspect: ' +
        harnessCommand(
          'openspec task show id:' +
            firstIssueTaskId +
            ' --change ' +
            change +
            ' --sections criteria,evidence --json',
          store
        )
    );
  }
  const fingerprint = [
    'readiness',
    change,
    runnableState,
    String(ready),
    String(verifiedDoneCount),
    String(total),
    issueCodes.join(','),
  ].join('|');
  return {
    change,
    stageKind: 'readiness',
    fingerprint,
    content: lines.join(HARNESS_NEWLINE),
  };
}

export function registerHarness(pi: PiExtensionAPI): void {
  let harnessState = createHarnessState();

  function persistHarnessBinding(
    binding: PiHarnessBinding | undefined,
    scope: { rootPath: string; store?: string }
  ): void {
    if (typeof pi.appendEntry !== 'function') return;
    try {
      const data: Record<string, unknown> = binding
        ? { change: binding.change, rootPath: binding.rootPath }
        : { change: null, rootPath: scope.rootPath };
      const store = binding ? binding.store : scope.store;
      if (store !== undefined) data.store = store;
      pi.appendEntry(HARNESS_BINDING_TYPE, data);
    } catch {
      return;
    }
  }

  function applyHarnessScope(active: PiHarnessActive): void {
    if (harnessState.rootPath === active.rootPath && harnessState.store === active.store) {
      return;
    }
    harnessState.rootPath = active.rootPath;
    harnessState.store = active.store;
    harnessState.binding = undefined;
    harnessState.snapshot = undefined;
    harnessState.lastInjectedFingerprint = undefined;
    harnessState.pendingTurnUpdate = undefined;
    harnessState.pendingLivingReminder = undefined;
    harnessState.pendingCalls.clear();
    harnessState.lastGuidance = undefined;
    harnessState.settleRemindedFingerprint = undefined;
  }

  function setHarnessBinding(change: string, active: PiHarnessActive): void {
    const binding: PiHarnessBinding = { change, rootPath: active.rootPath };
    if (active.store !== undefined) binding.store = active.store;
    harnessState.binding = binding;
    harnessState.snapshot = undefined;
    harnessState.lastInjectedFingerprint = undefined;
    harnessState.pendingTurnUpdate = undefined;
    harnessState.pendingLivingReminder = undefined;
    harnessState.lastGuidance = undefined;
    harnessState.settleRemindedFingerprint = undefined;
    persistHarnessBinding(binding, active);
  }

  function clearHarnessBinding(active: PiHarnessActive): void {
    const hadBinding = harnessState.binding !== undefined;
    harnessState.binding = undefined;
    harnessState.snapshot = undefined;
    harnessState.lastInjectedFingerprint = undefined;
    harnessState.pendingTurnUpdate = undefined;
    harnessState.pendingLivingReminder = undefined;
    harnessState.lastGuidance = undefined;
    harnessState.settleRemindedFingerprint = undefined;
    if (hadBinding) persistHarnessBinding(undefined, active);
  }

  async function handleSessionStart(
    event: Record<string, unknown>,
    ctx?: PiExtensionContext
  ): Promise<unknown> {
    harnessState = createHarnessState();
    const cwd = resolveHarnessCwd(ctx);
    const active = await loadHarnessActive(cwd, ctx && ctx.signal ? ctx.signal : undefined);
    if (!active) {
      harnessState.failureUntil = Date.now() + HARNESS_FAILURE_COOLDOWN_MS;
      return undefined;
    }
    harnessState.rootPath = active.rootPath;
    harnessState.store = active.store;
    harnessState.failureUntil = 0;
    const reason = asHarnessString(event.reason);
    if (reason !== 'new') {
      const restored = readHarnessBinding(ctx, active);
      if (restored) {
        const binding: PiHarnessBinding = { change: restored, rootPath: active.rootPath };
        if (active.store !== undefined) binding.store = active.store;
        harnessState.binding = binding;
      }
    }
    return undefined;
  }

  async function handleBeforeAgentStart(
    event: Record<string, unknown>,
    ctx?: PiExtensionContext
  ): Promise<unknown> {
    harnessState.runActivity = false;
    harnessState.pendingTurnUpdate = undefined;
    harnessState.pendingLivingReminder = undefined;
    harnessState.settleRemindedFingerprint = undefined;
    harnessState.pendingCalls.clear();
    if (event.messageType !== 'user') return undefined;
    if (Date.now() < harnessState.failureUntil) return undefined;
    const cwd = resolveHarnessCwd(ctx);
    const signal = ctx && ctx.signal ? ctx.signal : undefined;
    const active = await loadHarnessActive(cwd, signal);
    if (!active) {
      harnessState.failureUntil = Date.now() + HARNESS_FAILURE_COOLDOWN_MS;
      return undefined;
    }
    harnessState.failureUntil = 0;
    applyHarnessScope(active);
    if (
      harnessState.binding &&
      active.changes.indexOf(harnessState.binding.change) === -1
    ) {
      clearHarnessBinding(active);
    }
    const prompt = asHarnessString(event.prompt);
    if (!harnessState.binding) {
      if (active.changes.length === 0) {
        harnessState.snapshot = undefined;
        harnessState.lastInjectedFingerprint = undefined;
        harnessState.lastGuidance = undefined;
        return undefined;
      }
      if (active.changes.length === 1) {
        setHarnessBinding(active.changes[0], active);
      } else {
        const matched = harnessMatchActiveChanges(prompt, active.changes);
        if (matched.length === 1) {
          setHarnessBinding(matched[0], active);
        } else {
          const lines = [
            'OpenSpec harness - no target change bound.',
            'Active changes: ' + active.changes.join(', '),
            'Name exactly one active change in your next message to follow it.',
            'Run: ' + harnessCommand('openspec list --json', active.store),
          ];
          const fingerprint = [
            'unbound',
            active.rootPath,
            active.store || '',
            active.changes.join(','),
          ].join('|');
          if (harnessState.lastInjectedFingerprint === fingerprint) return undefined;
          harnessState.lastInjectedFingerprint = fingerprint;
          return {
            message: {
              customType: HARNESS_CUSTOM_TYPE,
              content: lines.join(HARNESS_NEWLINE),
              display: false,
            },
          };
        }
      }
    } else {
      const matchedOnBound = harnessMatchActiveChanges(prompt, active.changes);
      if (
        matchedOnBound.length === 1 &&
        matchedOnBound[0] !== harnessState.binding.change
      ) {
        setHarnessBinding(matchedOnBound[0], active);
      }
    }
    if (!harnessState.binding) return undefined;
    const snapshot = await buildHarnessSnapshot(
      cwd,
      active,
      harnessState.binding.change,
      harnessState.lastGuidance,
      signal
    );
    if (!snapshot) {
      harnessState.failureUntil = Date.now() + HARNESS_FAILURE_COOLDOWN_MS;
      return undefined;
    }
    harnessState.snapshot = snapshot;
    if (
      snapshot.stageKind !== 'implementation' &&
      snapshot.stageKind !== 'ready-tasks' &&
      snapshot.stageKind !== 'planning'
    ) {
      harnessState.lastGuidance = undefined;
    }
    if (harnessState.lastInjectedFingerprint === snapshot.fingerprint) return undefined;
    harnessState.lastInjectedFingerprint = snapshot.fingerprint;
    return {
      message: {
        customType: HARNESS_CUSTOM_TYPE,
        content: snapshot.content,
        display: false,
      },
    };
  }

  async function handleToolCall(
    event: Record<string, unknown>,
    _ctx?: PiExtensionContext
  ): Promise<undefined> {
    const id = harnessToolCallId(event);
    if (!id) return undefined;
    const relevant = harnessIsRelevantToolCall(event, harnessState.rootPath);
    const toolName = asHarnessString(event.toolName) || '';
    if (
      !relevant &&
      toolName !== 'edit' &&
      toolName !== 'write' &&
      toolName !== 'bash' &&
      toolName !== 'openspec_task_next'
    ) {
      return undefined;
    }
    const pending: PiHarnessPendingCall = { relevant };
    const change = harnessExtractChangeArg(event);
    if (change !== undefined) pending.change = change;
    harnessState.pendingCalls.set(id, pending);
    return undefined;
  }

  async function handleToolResult(
    event: Record<string, unknown>,
    ctx?: PiExtensionContext
  ): Promise<undefined> {
    const id = harnessToolCallId(event);
    const pending = id ? harnessState.pendingCalls.get(id) : undefined;
    if (id) harnessState.pendingCalls.delete(id);
    const toolName = asHarnessString(event.toolName) || '';
    const input = asHarnessRecord(event.input) || {};
    const isError = event.isError === true;
    if (!isError) {
      if (toolName === 'edit' || toolName === 'write') harnessState.runActivity = true;
      if (toolName === 'openspec_task_next' && input.start === true) {
        harnessState.runActivity = true;
      }
      if (toolName === 'bash') {
        const command = asHarnessString(input.command);
        if (command && harnessIsMutatingCommand(command)) harnessState.runActivity = true;
      }
    }
    const relevant = pending
      ? pending.relevant
      : harnessIsRelevantToolCall(event, harnessState.rootPath);
    if (!relevant) return undefined;
    const callChange =
      pending && pending.change !== undefined ? pending.change : harnessExtractChangeArg(event);
    if (!isError && harnessState.binding) {
      const guidance = harnessGuidanceFromEvent(event);
      if (
        guidance &&
        (callChange === undefined || callChange === harnessState.binding.change)
      ) {
        harnessState.lastGuidance = guidance;
      }
    }
    if (!harnessState.binding) return undefined;
    if (callChange !== undefined && callChange !== harnessState.binding.change) {
      return undefined;
    }
    if (Date.now() < harnessState.failureUntil) return undefined;
    const cwd = resolveHarnessCwd(ctx);
    const signal = ctx && ctx.signal ? ctx.signal : undefined;
    const active = await loadHarnessActive(cwd, signal);
    if (!active) {
      harnessState.failureUntil = Date.now() + HARNESS_FAILURE_COOLDOWN_MS;
      return undefined;
    }
    harnessState.failureUntil = 0;
    if (active.changes.indexOf(harnessState.binding.change) === -1) {
      clearHarnessBinding(active);
      return undefined;
    }
    const snapshot = await buildHarnessSnapshot(
      cwd,
      active,
      harnessState.binding.change,
      harnessState.lastGuidance,
      signal
    );
    if (!snapshot) {
      harnessState.failureUntil = Date.now() + HARNESS_FAILURE_COOLDOWN_MS;
      return undefined;
    }
    harnessState.snapshot = snapshot;
    if (
      snapshot.stageKind !== 'implementation' &&
      snapshot.stageKind !== 'ready-tasks' &&
      snapshot.stageKind !== 'planning'
    ) {
      harnessState.lastGuidance = undefined;
    }
    if (snapshot.fingerprint !== harnessState.lastInjectedFingerprint) {
      harnessState.pendingTurnUpdate = snapshot;
      harnessState.pendingLivingReminder = undefined;
    } else if (
      harnessIsLivingChangeActivity(event, harnessState.rootPath, isError) &&
      harnessState.settleRemindedFingerprint !== snapshot.fingerprint
    ) {
      harnessState.pendingLivingReminder = {
        change: snapshot.change,
        fingerprint: snapshot.fingerprint,
        content: harnessLivingReminderMessage(snapshot.change, snapshot.stageKind),
      };
    }
    return undefined;
  }

  async function handleTurnEnd(event: Record<string, unknown>): Promise<unknown> {
    const pending = harnessState.pendingTurnUpdate;
    const living = harnessState.pendingLivingReminder;
    harnessState.pendingTurnUpdate = undefined;
    harnessState.pendingLivingReminder = undefined;
    if (asHarnessArray(event.toolResults).length === 0) return undefined;
    if (pending && pending.fingerprint !== harnessState.lastInjectedFingerprint) {
      harnessState.lastInjectedFingerprint = pending.fingerprint;
      const entries = asHarnessArray(event.entries).slice();
      entries.push({
        type: 'custom_message',
        customType: HARNESS_CUSTOM_TYPE,
        content: pending.content,
        display: false,
      });
      return { entries };
    }
    if (!living || living.fingerprint !== harnessState.lastInjectedFingerprint) {
      return undefined;
    }
    if (harnessState.settleRemindedFingerprint === living.fingerprint) return undefined;
    harnessState.settleRemindedFingerprint = living.fingerprint;
    const entries = asHarnessArray(event.entries).slice();
    entries.push({
      type: 'custom_message',
      customType: HARNESS_CUSTOM_TYPE,
      content: living.content,
      display: false,
    });
    return { entries };
  }

  async function handleBeforeSettle(
    event: Record<string, unknown>,
    ctx?: PiExtensionContext
  ): Promise<unknown> {
    if (event.aborted === true) return undefined;
    harnessState.pendingLivingReminder = undefined;
    if (!harnessState.runActivity || !harnessState.binding) return undefined;
    if (Date.now() < harnessState.failureUntil) return undefined;
    const cwd = resolveHarnessCwd(ctx);
    const signal = ctx && ctx.signal ? ctx.signal : undefined;
    const active = await loadHarnessActive(cwd, signal);
    if (!active) {
      harnessState.failureUntil = Date.now() + HARNESS_FAILURE_COOLDOWN_MS;
      return undefined;
    }
    harnessState.failureUntil = 0;
    if (active.changes.indexOf(harnessState.binding.change) === -1) {
      clearHarnessBinding(active);
      return undefined;
    }
    const snapshot = await buildHarnessSnapshot(
      cwd,
      active,
      harnessState.binding.change,
      harnessState.lastGuidance,
      signal
    );
    if (!snapshot) {
      harnessState.failureUntil = Date.now() + HARNESS_FAILURE_COOLDOWN_MS;
      return undefined;
    }
    harnessState.snapshot = snapshot;
    if (
      snapshot.stageKind !== 'implementation' &&
      snapshot.stageKind !== 'ready-tasks' &&
      snapshot.stageKind !== 'planning'
    ) {
      harnessState.lastGuidance = undefined;
    }
    if (harnessState.settleRemindedFingerprint === snapshot.fingerprint) {
      return undefined;
    }
    harnessState.settleRemindedFingerprint = snapshot.fingerprint;
    harnessState.lastInjectedFingerprint = snapshot.fingerprint;
    const entries = asHarnessArray(event.entries).slice();
    entries.push({
      type: 'custom_message',
      customType: HARNESS_CUSTOM_TYPE,
      content: snapshot.content,
      display: false,
    });
    return { entries };
  }

  async function handleAgentSettled(): Promise<undefined> {
    harnessState.runActivity = false;
    harnessState.pendingTurnUpdate = undefined;
    harnessState.pendingLivingReminder = undefined;
    harnessState.pendingCalls.clear();
    harnessState.settleRemindedFingerprint = undefined;
    return undefined;
  }

  async function handleSessionCompact(): Promise<undefined> {
    harnessState.lastInjectedFingerprint = undefined;
    harnessState.settleRemindedFingerprint = undefined;
    harnessState.pendingLivingReminder = undefined;
    if (harnessState.snapshot) {
      harnessState.pendingTurnUpdate = harnessState.snapshot;
    }
    return undefined;
  }

  async function handleSessionShutdown(): Promise<undefined> {
    harnessState = createHarnessState();
    return undefined;
  }

  function guardHarnessHandler(
    handler: (event: Record<string, unknown>, ctx?: PiExtensionContext) => Promise<unknown>
  ): (event: Record<string, unknown>, ctx?: PiExtensionContext) => Promise<unknown> {
    return async (event, ctx) => {
      try {
        const safeEvent =
          event && typeof event === 'object' && !Array.isArray(event)
            ? event
            : ({} as Record<string, unknown>);
        return await handler(safeEvent, ctx);
      } catch {
        return undefined;
      }
    };
  }

  const on = pi.on;
  if (typeof on === 'function') {
    on.call(pi, 'session_start', guardHarnessHandler(handleSessionStart));
    on.call(pi, 'before_agent_start', guardHarnessHandler(handleBeforeAgentStart));
    on.call(pi, 'tool_call', guardHarnessHandler(handleToolCall));
    on.call(pi, 'tool_result', guardHarnessHandler(handleToolResult));
    on.call(pi, 'turn_end', guardHarnessHandler(handleTurnEnd));
    on.call(pi, 'agent_before_settle', guardHarnessHandler(handleBeforeSettle));
    on.call(pi, 'agent_settled', guardHarnessHandler(handleAgentSettled));
    on.call(pi, 'session_compact', guardHarnessHandler(handleSessionCompact));
    on.call(pi, 'session_shutdown', guardHarnessHandler(handleSessionShutdown));
  }
}
`;
}

function renderPiExtensionPlanSource(): string {
  return `// Managed by OpenSpec — do not edit manually
import * as fs from 'node:fs';
import * as path from 'node:path';
import { asHarnessRecord, asHarnessString, resolveHarnessCwd, type PiExtensionAPI, type PiExtensionContext } from './shared.ts';

const PLAN_ENTRY_TYPE = 'openspec-plan-mode';
const PLAN_WRITABLE_DIR = 'openspec';
const PLAN_DIRS_ROOT = path.join('openspec', 'plans');
const PLAN_CURRENT_FILE = 'current.md';
const PLAN_WIDGET_KEY = 'openspec-plan';
const PLAN_DISCUSS_TOOLS = ['openspec_plan_ask'];
export const PLAN_ASK_OTHER_OPTION = 'Other (write your own answer)';
const PLAN_SHELL_WRITES = [/(^|[^<])>(?!>)/, />>/, /\\btee\\b/, /\\bsed\\s+-i\\b/];
const PLAN_READ_ONLY_SEGMENT =
  /^\\s*(cat|rg|fd|ls|pwd|wc|nl|head|tail|sort|uniq|diff|jq|file|stat|tree)\\b/;
const PLAN_READ_ONLY_GIT =
  /^\\s*git\\s+(status|log|diff|show|branch|ls-files|rev-parse|grep|blame|cat-file|show-ref)\\b/;
const PLAN_READ_ONLY_MYCONF =
  /^\\s*myconf\\s+(check-\\S+|drift-audit|help|version|check-all)\\b/;
const PLAN_READ_ONLY_OPENSPEC =
  /^\\s*openspec\\s+(?!init\\b)\\S+/;
const PLAN_READ_ONLY_TORCHO =
  /^\\s*torcho\\s+(get|ls|graph|wait|show|delegate|decide|report|reap|close|send|workspace|lease|doctor)\\b/;
const PLAN_WRITE_BLOCK_REASON =
  'Plan mode: only paths under openspec/ are writable. Discuss the OpenSpec change, then exit plan mode to touch code.';
const PLAN_ASK_BLOCK_REASON =
  'Plan mode is off: openspec_plan_ask is only available inside plan mode. Run /plan to ask the user there.';
const PLAN_SHELL_BLOCK_REASON =
  'Plan mode: this shell command may write files. Use read-only commands, openspec/torcho CLI, or exit plan mode.';

export function isWritablePlanPath(target: string, cwd: string): boolean {
  const relativePath = path.relative(path.join(cwd, PLAN_WRITABLE_DIR), path.resolve(cwd, target));
  return relativePath.length > 0 && !relativePath.startsWith('..') && !path.isAbsolute(relativePath);
}

function isHardBlockedPlanCommand(command: string): boolean {
  if (PLAN_SHELL_WRITES.some((pattern) => pattern.test(command))) return true;
  if (/\\bopenspec\\s+init\\b/.test(command)) return true;
  return false;
}

export function isAllowedPlanCommand(command: string): boolean {
  if (isHardBlockedPlanCommand(command)) return false;
  return command
    .split(/&&|\\|\\||;|\\|/)
    .every(
      (segment) =>
        PLAN_READ_ONLY_SEGMENT.test(segment) ||
        PLAN_READ_ONLY_GIT.test(segment) ||
        PLAN_READ_ONLY_MYCONF.test(segment) ||
        PLAN_READ_ONLY_OPENSPEC.test(segment) ||
        PLAN_READ_ONLY_TORCHO.test(segment)
    );
}

function todayStamp(): string {
  const now = new Date();
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return \`\${year}-\${month}-\${day}\`;
}

function sanitizePlanSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'plan';
}

function planPlansRoot(cwd: string): string {
  return path.join(cwd, PLAN_DIRS_ROOT);
}

function currentPointerPath(cwd: string): string {
  return path.join(planPlansRoot(cwd), PLAN_CURRENT_FILE);
}

export function resolveCurrentPlanDir(cwd: string): string | undefined {
  const pointer = currentPointerPath(cwd);
  if (!fs.existsSync(pointer)) return undefined;
  const rel = fs.readFileSync(pointer, 'utf-8').trim();
  if (!rel) return undefined;
  const target = path.resolve(planPlansRoot(cwd), rel);
  const check = path.relative(planPlansRoot(cwd), target);
  if (check.length === 0 || check.startsWith('..') || path.isAbsolute(check)) return undefined;
  return fs.existsSync(target) ? target : undefined;
}

function ensurePlanFiles(dir: string, slug: string): void {
  fs.mkdirSync(dir, { recursive: true });
  const planFile = path.join(dir, 'plan.md');
  if (!fs.existsSync(planFile)) {
    fs.writeFileSync(
      planFile,
      [
        \`#+TITLE: \${slug}\`,
        '',
        '## 目标',
        '',
        '',
        '## 背景',
        '',
        '',
        '## 讨论记录',
        '',
        '',
        '## 开放问题',
        '',
      ].join('\\n'),
      'utf-8'
    );
  }
  const todoFile = path.join(dir, 'todo.md');
  if (!fs.existsSync(todoFile)) {
    fs.writeFileSync(todoFile, ['# Todo', ''].join('\\n'), 'utf-8');
  }
}

export function createPlanDirectory(cwd: string, rawSlug: string): string {
  const slug = sanitizePlanSlug(rawSlug);
  const dirName = \`\${todayStamp()}-\${slug}\`;
  const targetDir = path.join(planPlansRoot(cwd), dirName);
  ensurePlanFiles(targetDir, slug);
  fs.writeFileSync(currentPointerPath(cwd), \`\${dirName}\\n\`, 'utf-8');
  return targetDir;
}

function ensureCurrentPlanDirectory(cwd: string): string {
  const existing = resolveCurrentPlanDir(cwd);
  if (existing) {
    ensurePlanFiles(existing, path.basename(existing));
    return existing;
  }
  return createPlanDirectory(cwd, 'plan');
}

function extractTodoItemsFromFile(filePath: string): Array<{ id: number; done: boolean; text: string }> {
  if (!fs.existsSync(filePath)) return [];
  const items: Array<{ id: number; done: boolean; text: string }> = [];
  for (const line of fs.readFileSync(filePath, 'utf-8').split(/\\r?\\n/)) {
    const match = line.match(/^\\s*-\\s+\\[([ xX])\\]\\s+(.*)$/);
    if (!match) continue;
    items.push({ id: items.length + 1, done: match[1].toLowerCase() === 'x', text: match[2].trim() });
  }
  return items;
}

function readTodoLines(todoFile: string): Array<{ id: number; done: boolean; text: string }> {
  return extractTodoItemsFromFile(todoFile);
}

function syncTodosFromPlan(planFile: string, todoFile: string): boolean {
  const fromPlan = extractTodoItemsFromFile(planFile);
  if (fromPlan.length === 0) return false;
  writeTodoLines(todoFile, fromPlan);
  return true;
}

function writeTodoLines(todoFile: string, items: Array<{ done: boolean; text: string }>): void {
  const lines = ['# Todo', ''];
  for (const item of items) {
    lines.push(\`- [\${item.done ? 'x' : ' '}] \${item.text}\`);
  }
  fs.writeFileSync(todoFile, \`\${lines.join('\\n')}\\n\`, 'utf-8');
}

function extractPlanSummary(planFile: string): string {
  if (!fs.existsSync(planFile)) return 'Plan';
  const lines = fs.readFileSync(planFile, 'utf-8').split(/\\r?\\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (/^#\\+TITLE:\\s*/i.test(trimmed)) {
      const value = trimmed.replace(/^#\\+TITLE:\\s*/i, '').trim();
      if (value) return value;
    }
    if (/^##\\s*(目标|Goal)/i.test(trimmed)) {
      for (let j = i + 1; j < lines.length; j += 1) {
        const next = lines[j].trim();
        if (!next) continue;
        if (next.startsWith('#')) break;
        return next;
      }
    }
  }
  return path.basename(path.dirname(planFile));
}

function extractOpenQuestions(planFile: string): string[] {
  if (!fs.existsSync(planFile)) return [];
  const lines = fs.readFileSync(planFile, 'utf-8').split(/\\r?\\n/);
  const result: string[] = [];
  let inSection = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^##\\s*(开放问题|Open Questions)/i.test(trimmed)) {
      inSection = true;
      continue;
    }
    if (inSection && trimmed.startsWith('##')) break;
    if (inSection && trimmed.length > 0) {
      result.push(trimmed);
      if (result.length >= 3) break;
    }
  }
  return result;
}

export function renderPlanWidgetLines(cwd: string): string[] {
  const dir = resolveCurrentPlanDir(cwd);
  if (!dir) return [];
  const planFile = path.join(dir, 'plan.md');
  const todoFile = path.join(dir, 'todo.md');
  const lines: string[] = [\`📋 \${extractPlanSummary(planFile)} (\${path.basename(dir)})\`];
  const todos = readTodoLines(todoFile);
  for (const item of todos) {
    lines.push(\`\${item.done ? '☑' : '☐'} \${item.id}. \${item.text}\`);
  }
  const questions = extractOpenQuestions(planFile);
  if (questions.length > 0) {
    lines.push('Open:');
    for (const q of questions) lines.push(\`  \${q}\`);
  }
  return lines;
}

function isInsideCurrentPlanDir(target: string, cwd: string): boolean {
  const dir = resolveCurrentPlanDir(cwd);
  if (!dir) return false;
  const rel = path.relative(dir, path.resolve(cwd, target));
  return rel.length > 0 && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function registerPlan(pi: PiExtensionAPI): void {
  let planModeEnabled = false;
  let todosVisible = false;

  function refreshPlanWidget(ctx?: PiExtensionContext): void {
    if (!ctx || !ctx.ui || typeof ctx.ui.setWidget !== 'function') return;
    if (!todosVisible) {
      ctx.ui.setWidget(PLAN_WIDGET_KEY, undefined);
      return;
    }
    const cwd = resolveHarnessCwd(ctx);
    const lines = renderPlanWidgetLines(cwd);
    ctx.ui.setWidget(PLAN_WIDGET_KEY, lines.length > 0 ? lines : undefined);
  }

  function applyPlanModeStatus(ctx?: PiExtensionContext): void {
    if (typeof pi.getActiveTools === 'function' && typeof pi.setActiveTools === 'function') {
      const active = pi.getActiveTools();
      const missing = PLAN_DISCUSS_TOOLS.filter((name) => active.indexOf(name) === -1);
      const next = planModeEnabled
        ? active.concat(missing)
        : active.filter((name) => PLAN_DISCUSS_TOOLS.indexOf(name) === -1);
      if (next.join() !== active.join()) pi.setActiveTools(next);
    }
    if (ctx && ctx.ui && typeof ctx.ui.setStatus === 'function') {
      ctx.ui.setStatus('plan-mode', planModeEnabled ? '📋 plan' : undefined);
    }
    refreshPlanWidget(ctx);
  }

  function setPlanMode(enabled: boolean, ctx?: PiExtensionContext): void {
    planModeEnabled = enabled;
    todosVisible = enabled;
    if (enabled) ensureCurrentPlanDirectory(resolveHarnessCwd(ctx));
    if (typeof pi.appendEntry === 'function') {
      try {
        pi.appendEntry(PLAN_ENTRY_TYPE, { enabled });
      } catch {
        return;
      }
    }
    applyPlanModeStatus(ctx);
  }

  function restorePlanMode(ctx?: PiExtensionContext): void {
    planModeEnabled = false;
    if (ctx && ctx.sessionManager && typeof ctx.sessionManager.getEntries === 'function') {
      const entries = ctx.sessionManager.getEntries();
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          const record = asHarnessRecord(entry);
          if (!record || record.customType !== PLAN_ENTRY_TYPE) continue;
          const data = asHarnessRecord(record.data);
          planModeEnabled = data !== undefined && data.enabled === true;
        }
      }
    }
    todosVisible = planModeEnabled;
    applyPlanModeStatus(ctx);
  }

  pi.registerTool({
    name: 'todo',
    label: 'Todo',
    description: 'Manage the todo.md checklist in the current plan directory.',
    parameters: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'toggle', 'clear'] },
        text: { type: 'string' },
        id: { type: 'number' },
      },
    },
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      const cwd = resolveHarnessCwd(ctx);
      const dir = ensureCurrentPlanDirectory(cwd);
      const todoFile = path.join(dir, 'todo.md');
      const action = asHarnessString(params.action) || 'list';
      const items = readTodoLines(todoFile);
      if (action === 'add') {
        const text = (asHarnessString(params.text) || '').trim();
        if (!text) return { content: [{ type: 'text', text: 'Missing todo text.' }] };
        items.push({ id: items.length + 1, done: false, text });
        writeTodoLines(todoFile, items);
      } else if (action === 'toggle') {
        const id = typeof params.id === 'number' ? params.id : Number(params.id);
        const found = items.find((item) => item.id === id);
        if (!found) return { content: [{ type: 'text', text: \`Todo \${id} not found.\` }] };
        found.done = !found.done;
        writeTodoLines(todoFile, items);
      } else if (action === 'clear') {
        writeTodoLines(todoFile, []);
      }
      refreshPlanWidget(ctx);
      const current = readTodoLines(todoFile);
      const body =
        current.length === 0
          ? '(empty)'
          : current.map((item) => \`\${item.id}. [\${item.done ? 'x' : ' '}] \${item.text}\`).join('\\n');
      return { content: [{ type: 'text', text: body }] };
    },
  });

  async function handlePlanExit(ctx?: PiExtensionContext): Promise<void> {
    const cwd = resolveHarnessCwd(ctx);
    const dir = resolveCurrentPlanDir(cwd);
    const pending = dir ? readTodoLines(path.join(dir, 'todo.md')).filter((item) => !item.done) : [];
    if (pending.length === 0) {
      if (ctx && ctx.ui && typeof ctx.ui.notify === 'function') {
        ctx.ui.notify('清单为空，未执行任何事项。', 'info');
      }
      return;
    }
    const confirmed =
      ctx && ctx.ui && typeof ctx.ui.confirm === 'function'
        ? await ctx.ui.confirm(
            \`按清单执行 \${pending.length} 项？\`,
            pending.map((item) => \`\${item.id}. \${item.text}\`).join('\\n')
          )
        : false;
    if (!confirmed) {
      if (ctx && ctx.ui && typeof ctx.ui.notify === 'function') {
        ctx.ui.notify('Plan mode off: skipped todo execution.', 'info');
      }
      return;
    }
    if (typeof pi.sendUserMessage === 'function') {
      const relDir = dir ? path.relative(cwd, dir) : PLAN_DIRS_ROOT;
      pi.sendUserMessage(
        \`按 \${relDir}/todo.md 顺序逐项执行，每完成一项调用 todo toggle 勾选。\`,
        { deliverAs: 'followUp' }
      );
    }
  }

  if (typeof pi.registerCommand === 'function') {
    pi.registerCommand('todos', {
      description: 'Toggle the current plan todo list widget.',
      handler: async (_args, ctx) => {
        todosVisible = !todosVisible;
        refreshPlanWidget(ctx);
        if (ctx && ctx.ui && typeof ctx.ui.notify === 'function') {
          const dir = resolveCurrentPlanDir(resolveHarnessCwd(ctx));
          const count = dir ? readTodoLines(path.join(dir, 'todo.md')).length : 0;
          ctx.ui.notify(
            todosVisible
              ? count > 0
                ? \`已显示 todo 列表（\${count} 项）。\`
                : '当前 todo 列表为空。'
              : '已隐藏 todo 列表。',
            'info'
          );
        }
      },
    });
    pi.registerCommand('plan', {
      description: 'Toggle plan mode or create/switch to a named plan directory under openspec/plans/.',
      handler: async (args, ctx) => {
        const raw = typeof args === 'string' ? args.trim() : '';
        if (raw.length > 0) {
          const dir = createPlanDirectory(resolveHarnessCwd(ctx), raw);
          setPlanMode(true, ctx);
          if (ctx && ctx.ui && typeof ctx.ui.notify === 'function') {
            ctx.ui.notify(\`Plan mode on: switched to \${path.basename(dir)}.\`, 'info');
          }
          return;
        }
        const nextEnabled = !planModeEnabled;
        setPlanMode(nextEnabled, ctx);
        if (nextEnabled) {
          if (ctx && ctx.ui && typeof ctx.ui.notify === 'function') {
            ctx.ui.notify('Plan mode on: only openspec/ is writable.', 'info');
          }
          return;
        }
        await handlePlanExit(ctx);
      },
    });
  }

  const planOn = pi.on;
  if (typeof planOn === 'function') {
    planOn.call(pi, 'session_start', (_event: Record<string, unknown>, ctx?: PiExtensionContext) => {
      restorePlanMode(ctx);
      return undefined;
    });
    planOn.call(pi, 'before_agent_start', (_event: Record<string, unknown>, ctx?: PiExtensionContext) => {
      if (planModeEnabled) refreshPlanWidget(ctx);
      return undefined;
    });
    planOn.call(pi, 'tool_result', (event: Record<string, unknown>, ctx?: PiExtensionContext) => {
      const toolName = asHarnessString(event.toolName) || '';
      if (toolName !== 'edit' && toolName !== 'write') return undefined;
      const input = asHarnessRecord(event.input) || {};
      const target = asHarnessString(input.path) || '';
      const cwd = resolveHarnessCwd(ctx);
      if (target && isInsideCurrentPlanDir(target, cwd)) {
        const resolved = path.resolve(cwd, target);
        if (path.basename(resolved) === 'plan.md') {
          syncTodosFromPlan(resolved, path.join(path.dirname(resolved), 'todo.md'));
        }
        refreshPlanWidget(ctx);
      }
      return undefined;
    });
    planOn.call(pi, 'tool_call', async (event: Record<string, unknown>, ctx?: PiExtensionContext) => {
      const toolName = asHarnessString(event.toolName) || '';
      if (!planModeEnabled) {
        return toolName !== 'openspec_plan_ask'
          ? undefined
          : { block: true, reason: PLAN_ASK_BLOCK_REASON };
      }
      const input = asHarnessRecord(event.input) || {};
      if (toolName === 'edit' || toolName === 'write') {
        const target = asHarnessString(input.path) || '';
        if (isWritablePlanPath(target, resolveHarnessCwd(ctx))) return undefined;
        return { block: true, reason: PLAN_WRITE_BLOCK_REASON };
      }
      if (toolName === 'bash' || toolName === 'job_start') {
        const command = asHarnessString(input.command) || '';
        if (isHardBlockedPlanCommand(command)) {
          return { block: true, reason: PLAN_SHELL_BLOCK_REASON };
        }
        if (isAllowedPlanCommand(command)) return undefined;
        if (ctx && ctx.ui && typeof ctx.ui.confirm === 'function') {
          const allowed = await ctx.ui.confirm(
            'Allow non-allowlisted command in plan mode?',
            command
          );
          if (allowed) return undefined;
        }
        return { block: true, reason: PLAN_SHELL_BLOCK_REASON };
      }
      return undefined;
    });
  }
}
`;
}

function renderPiExtensionQuestionSource(): string {
  return `// Managed by OpenSpec — do not edit manually
import { HARNESS_NEWLINE, OpenSpecCliError, optionalString, requireNonEmptyString, type PiExtensionAPI } from './shared.ts';
import { PLAN_ASK_OTHER_OPTION } from './plan.ts';

export function registerQuestionTool(pi: PiExtensionAPI): void {
  pi.registerTool({
    name: 'openspec_plan_ask',
    label: 'OpenSpec Plan Ask',
    description:
      'Ask the user one question with two or more options while plan mode is on; returns the answer and whether the recommended option was adopted.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        question: { type: 'string', description: 'Question shown to the user.' },
        options: {
          type: 'array',
          minItems: 2,
          items: { type: 'string' },
          description: 'Candidate answers; at least two.',
        },
        recommended: { type: 'string', description: 'Option the model recommends, if any.' },
        multiple: { type: 'boolean', description: 'Collect several answers through the editor.' },
        allowOther: { type: 'boolean', description: 'Allow a self-written answer (default true).' },
      },
      required: ['question', 'options'],
    },
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const question = requireNonEmptyString(params, 'question');
      const rawOptions = params.options;
      if (
        !Array.isArray(rawOptions) ||
        rawOptions.length < 2 ||
        !rawOptions.every((option) => typeof option === 'string' && option.trim().length > 0)
      ) {
        throw new OpenSpecCliError(
          'invalid_tool_input',
          'Parameter "options" must list at least two non-empty strings.'
        );
      }
      const options = rawOptions.map((option) => option.trim());
      const recommended = optionalString(params, 'recommended');
      const multiple = params.multiple === true;
      const allowOther = params.allowOther !== false;
      const ui = ctx && ctx.ui;
      if (!ui) {
        throw new OpenSpecCliError(
          'ui_unavailable',
          'openspec_plan_ask requires an interactive Pi UI.'
        );
      }
      const answers: string[] = [];
      if (multiple) {
        if (typeof ui.editor !== 'function') {
          throw new OpenSpecCliError('ui_unavailable', 'Multiple answers require ctx.ui.editor.');
        }
        const listing = options
          .map((option, index) => String(index + 1) + '. ' + option)
          .join(HARNESS_NEWLINE);
        const typed = await ui.editor(
          question +
            HARNESS_NEWLINE +
            HARNESS_NEWLINE +
            listing +
            HARNESS_NEWLINE +
            'Answer with option numbers, separated by commas' +
            (allowOther ? ', and add any other answer on its own line' : '') +
            '. Empty input cancels the question.'
        );
        if (typeof typed === 'string') {
          for (const rawLine of typed.split(String.fromCharCode(10))) {
            const line = rawLine.trim();
            if (line.length === 0) continue;
            const parts = line.split(',').map((part) => part.trim());
            if (parts.every((part) => part.length > 0 && Number.isInteger(Number(part)))) {
              for (const part of parts) {
                const option = options[Number(part) - 1];
                if (option !== undefined && answers.indexOf(option) === -1) answers.push(option);
              }
              continue;
            }
            if (allowOther && answers.indexOf(line) === -1) answers.push(line);
          }
        }
      } else {
        if (typeof ui.select !== 'function') {
          throw new OpenSpecCliError('ui_unavailable', 'openspec_plan_ask requires ctx.ui.select.');
        }
        const choices = allowOther ? options.concat([PLAN_ASK_OTHER_OPTION]) : options;
        let choice = await ui.select(question, choices);
        if (choice === PLAN_ASK_OTHER_OPTION) {
          if (typeof ui.input !== 'function') {
            throw new OpenSpecCliError(
              'ui_unavailable',
              'A self-written answer requires ctx.ui.input.'
            );
          }
          const typed = await ui.input(question, 'Type your own answer');
          choice = typed === undefined ? undefined : typed.trim();
        }
        if (typeof choice === 'string' && choice.length > 0) answers.push(choice);
      }
      const adopted = recommended !== undefined && answers.indexOf(recommended) !== -1;
      const lines = [
        'Question: ' + question,
        'Answer: ' + (answers.length > 0 ? answers.join('; ') : 'none (the user cancelled)'),
      ];
      if (recommended !== undefined) {
        lines.push('Recommended: ' + recommended);
        lines.push('Recommendation adopted: ' + (adopted ? 'yes' : 'no'));
        if (!adopted && answers.length > 0) lines.push('The user chose another answer.');
      } else {
        lines.push('Recommendation adopted: n/a (no recommended option was given)');
      }
      return {
        content: [{ type: 'text', text: lines.join(HARNESS_NEWLINE) }],
        details: { question, answers, recommended, recommendationAdopted: adopted, multiple },
      };
    },
  });
}
`;
}

function renderPiExtensionSharedSource(): string {
  return `// Managed by OpenSpec — do not edit manually
import { execFile } from 'node:child_process';
import * as path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
export const ORG_AUTHORING_GUIDANCE = ${JSON.stringify(ORG_SKILL_GUIDANCE)};

export interface PiToolContent {
  type: 'text';
  text: string;
}

export interface PiToolResult {
  content: PiToolContent[];
  details?: unknown;
}

export interface PiExtensionContext {
  cwd?: string;
  signal?: AbortSignal;
  sessionManager?: {
    getEntries?: () => unknown;
  };
  ui?: {
    notify?: (message: string, level?: 'info' | 'warning' | 'error') => void;
    setStatus?: (key: string, text: string | undefined) => void;
    setWidget?: (key: string, lines: string[] | undefined) => void;
    confirm?: (title: string, message: string) => Promise<boolean>;
    select?: (title: string, options: string[]) => Promise<string | undefined>;
    input?: (title: string, placeholder?: string) => Promise<string | undefined>;
    editor?: (title: string, prefilled?: string) => Promise<string | undefined>;
  };
}

export interface PiToolDefinition {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    onUpdate?: unknown,
    ctx?: PiExtensionContext
  ) => Promise<PiToolResult>;
}

export interface PiExtensionAPI {
  registerTool(tool: PiToolDefinition): void;
  registerCommand?: (
    name: string,
    definition: { description?: string; handler: (args?: unknown, ctx?: PiExtensionContext) => unknown }
  ) => void;
  getActiveTools?: () => string[];
  setActiveTools?: (tools: string[]) => void;
  on?: (
    event: string,
    handler: (event: Record<string, unknown>, ctx: PiExtensionContext) => unknown
  ) => unknown;
  appendEntry?: (customType: string, data?: unknown) => void;
  sendUserMessage?: (content: string, options?: { deliverAs?: 'steer' | 'followUp' }) => void;
}

export class OpenSpecCliError extends Error {
  readonly code: string;
  readonly fix?: string;
  readonly target?: string;
  readonly exitCode?: number;
  readonly stderr?: string;

  constructor(
    code: string,
    message: string,
    options: { fix?: string; target?: string; exitCode?: number; stderr?: string } = {}
  ) {
    const parts = [\`[\${code}] \${message}\`];
    if (options.target) parts.push(\`Target: \${options.target}\`);
    if (options.fix) parts.push(\`Fix: \${options.fix}\`);
    super(parts.join(' '));
    this.name = 'OpenSpecCliError';
    this.code = code;
    this.fix = options.fix;
    this.target = options.target;
    this.exitCode = options.exitCode;
    this.stderr = options.stderr;
  }
}

export function requireNonEmptyString(params: Record<string, unknown>, field: string): string {
  const value = params[field];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new OpenSpecCliError(
      'invalid_tool_input',
      \`Parameter "\${field}" must be a non-empty string.\`
    );
  }
  return value.trim();
}

export function optionalString(params: Record<string, unknown>, field: string): string | undefined {
  const value = params[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new OpenSpecCliError('invalid_tool_input', \`Parameter "\${field}" must be a string.\`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function resolveWorkingDir(params: Record<string, unknown>, ctx?: PiExtensionContext): string {
  const paramCwd = optionalString(params, 'cwd');
  const ctxCwd =
    typeof ctx?.cwd === 'string' && ctx.cwd.trim().length > 0 ? ctx.cwd.trim() : undefined;
  return path.resolve(paramCwd ?? ctxCwd ?? process.cwd());
}

export function resolveOpenSpecCommand(): { bin: string; prefixArgs: string[] } {
  const rawBin = process.env.OPENSPEC_BIN?.trim();
  const bin = rawBin && rawBin.length > 0 ? rawBin : 'openspec';
  const rawArgs = process.env.OPENSPEC_CLI_ARGS?.trim();
  if (!rawArgs) {
    return { bin, prefixArgs: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawArgs);
  } catch (error) {
    throw new OpenSpecCliError(
      'invalid_cli_args_env',
      \`OPENSPEC_CLI_ARGS must be a valid JSON string array: \${error instanceof Error ? error.message : String(error)}\`
    );
  }
  if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== 'string')) {
    throw new OpenSpecCliError(
      'invalid_cli_args_env',
      'OPENSPEC_CLI_ARGS must be a JSON array of strings.'
    );
  }
  return { bin, prefixArgs: parsed };
}

export function tryParseJson(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Caller inspects raw output on failure.
  }
  return undefined;
}

export function parseCliError(
  stdout: string,
  stderr: string,
  exitCode: number
): OpenSpecCliError {
  for (const raw of [stdout, stderr]) {
    const parsed = tryParseJson(raw);
    const statusList = Array.isArray(parsed?.status) ? parsed.status : undefined;
    const first =
      statusList && statusList[0] && typeof statusList[0] === 'object'
        ? (statusList[0] as Record<string, unknown>)
        : undefined;
    if (first && typeof first.code === 'string' && typeof first.message === 'string') {
      return new OpenSpecCliError(first.code, first.message, {
        fix: typeof first.fix === 'string' ? first.fix : undefined,
        target: typeof first.target === 'string' ? first.target : undefined,
        exitCode,
        stderr: stderr || undefined,
      });
    }
  }

  const detail =
    stderr.trim() || stdout.trim() || \`OpenSpec CLI exited with code \${exitCode}.\`;
  return new OpenSpecCliError('cli_execution_failed', detail, {
    exitCode,
    stderr: stderr || undefined,
  });
}

export function isNonZeroReportPayload(parsed: Record<string, unknown>): boolean {
  if (Array.isArray(parsed.status) && parsed.status.length > 0) {
    return false;
  }
  return (
    typeof parsed.ready === 'boolean' ||
    Array.isArray(parsed.items) ||
    Array.isArray(parsed.itemFindings)
  );
}

export async function runOpenSpecJson(
  args: readonly string[],
  options: {
    cwd: string;
    signal?: AbortSignal;
    allowNonZeroJsonReport?: boolean;
    timeoutMs?: number;
  }
): Promise<Record<string, unknown>> {
  const { bin, prefixArgs } = resolveOpenSpecCommand();
  try {
    const { stdout, stderr } = await execFileAsync(bin, [...prefixArgs, ...args], {
      cwd: options.cwd,
      env: process.env,
      signal: options.signal,
      windowsHide: true,
      ...(options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
    });
    const parsed = tryParseJson(stdout);
    if (!parsed) {
      throw new OpenSpecCliError(
        'invalid_cli_json',
        'OpenSpec CLI returned non-JSON output on stdout.',
        { exitCode: 0, stderr: stderr || undefined }
      );
    }
    return parsed;
  } catch (error) {
    if (error instanceof OpenSpecCliError) {
      throw error;
    }
    const failed = error as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    if (typeof failed.code === 'number') {
      const stdout = failed.stdout ?? '';
      const stderr = failed.stderr ?? '';
      if (options.allowNonZeroJsonReport) {
        const report = tryParseJson(stdout);
        if (report && isNonZeroReportPayload(report)) {
          return report;
        }
      }
      throw parseCliError(stdout, stderr, failed.code);
    }
    throw new OpenSpecCliError(
      'cli_spawn_failed',
      failed.message ?? String(error),
      { stderr: failed.stderr }
    );
  }
}

export function formatToolResult(payload: Record<string, unknown>): PiToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    details: payload,
  };
}

export function appendStoreArg(args: string[], params: Record<string, unknown>): void {
  const store = optionalString(params, 'store');
  if (store !== undefined) {
    args.push('--store', store);
  }
}

export const HARNESS_NEWLINE = String.fromCharCode(10);

export function asHarnessRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

export function asHarnessString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function asHarnessNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function asHarnessArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function resolveHarnessCwd(ctx?: PiExtensionContext): string {
  const cwd = ctx && typeof ctx.cwd === 'string' ? ctx.cwd.trim() : '';
  return path.resolve(cwd.length > 0 ? cwd : process.cwd());
}
`;
}

/** Project-scoped Pi host adapter synchronized by `openspec init` and `openspec update`. */
export const piHostAdapter: HostAdapterDefinition = {
  id: 'pi',
  toolIds: ['pi'],
  managedPaths: ['.pi/extensions/openspec'],
  async sync(context: HostAdapterSyncContext): Promise<readonly string[]> {
    const dir = resolvePiExtensionDir(context.projectPath);
    if (context.view.exists(dir) && !context.view.isDirectory(dir)) {
      return [];
    }
    const pending: PiExtensionFile[] = [];
    for (const file of renderPiExtensionFiles()) {
      const target = path.join(context.projectPath, file.path);
      if (context.view.exists(target)) {
        if (context.view.isDirectory(target)) return [];
        const existing = context.view.read(target);
        if (!isManagedPiExtension(existing)) return [];
        if (existing === file.content) continue;
      }
      pending.push({ path: target, content: file.content });
    }
    for (const file of pending) {
      await context.ops.writeFile(file.path, file.content, 'pi');
    }
    const touched = pending.map((file) => file.path);
    const legacy = resolveLegacyPiExtensionPath(context.projectPath);
    if (
      context.view.exists(legacy) &&
      !context.view.isDirectory(legacy) &&
      isManagedPiExtension(context.view.read(legacy))
    ) {
      await context.ops.removeFile(legacy, 'pi');
      touched.push(legacy);
    }
    return touched;
  },
  async remove(context: HostAdapterSyncContext): Promise<readonly string[]> {
    const touched: string[] = [];
    const dir = resolvePiExtensionDir(context.projectPath);
    if (context.view.exists(dir) && context.view.isDirectory(dir)) {
      const names = context.view.listDirectory?.(dir) ?? [];
      const managed =
        names.length > 0 &&
        names.every((name) => {
          const entry = path.join(dir, name);
          return !context.view.isDirectory(entry) && isManagedPiExtension(context.view.read(entry));
        });
      if (managed) {
        await context.ops.removeDirectory(dir, 'pi');
        touched.push(dir);
      }
    }
    const legacy = resolveLegacyPiExtensionPath(context.projectPath);
    if (
      context.view.exists(legacy) &&
      !context.view.isDirectory(legacy) &&
      isManagedPiExtension(context.view.read(legacy))
    ) {
      await context.ops.removeFile(legacy, 'pi');
      touched.push(legacy);
    }
    return touched;
  },
};
