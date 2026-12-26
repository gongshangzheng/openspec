import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { ArchiveCommand, type ArchiveResult, type QuickSyncResult } from '../core/archive.js';
import { createChange, resolveSchemaArtifactFormat, validateChangeName, changeArtifactFormat } from '../utils/change-utils.js';
import { readProjectConfig } from '../core/project-config.js';
import {
  resolveRootForCommand,
  toRootOutput,
  withStoreFlag,
  type ResolvedOpenSpecRoot,
} from '../core/root-selection.js';
import { discoverSpecFiles } from '../utils/spec-discovery.js';
import { Validator } from '../core/validation/validator.js';
import type { ValidationIssue } from '../core/validation/types.js';
import { asStatus } from './shared-output.js';
import {
  applyFsmDeltaToBaseline,
  discoverChangeFsmFiles,
  resolveSafeFsmPath,
  validateChangeFsmFile,
} from '../core/models-apply.js';
import { type FsmLifecycle, isValidFsmSlug, parseStateMachineModel } from '../core/model/index.js';
import { readChangeMetadata, METADATA_FILENAME } from '../utils/change-metadata.js';
import { readChangeLifecycleMetadata } from '../core/change-metadata/lifecycle.js';

const execFileAsync = promisify(execFile);
const GIT_MAX_BUFFER = 32 * 1024 * 1024;
const FORBIDDEN_PATH_PREFIXES = ['src/', 'schemas/', 'skills/', 'bin/', 'packages/'];
const FORBIDDEN_PATHS = new Set(['package.json', 'pnpm-lock.yaml']);
const CAPABILITY_SEGMENT_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

interface FsmCreationRequest {
  slug: string;
  lifecycle?: FsmLifecycle;
}

interface WritableFsmCreationRequest extends FsmCreationRequest {
  content: string;
}

export interface ChangeQuickOptions {
  summary?: string;
  spec?: string[];
  fsm?: string[];
  apply?: boolean;
  json?: boolean;
  store?: string;
}

interface QuickArtifact {
  kind: 'proposal' | 'spec' | 'fsm';
  path: string;
  relativePath: string;
  capability?: string;
  name?: string;
}

interface QuickChangeInfo {
  id: string;
  path: string;
  metadataPath: string;
  schema: string;
  quick: true;
}

export interface QuickBoundaryViolation {
  kind: 'forbidden_path' | 'fsm_state_change';
  path: string;
  detail: string;
}

export class QuickChangeError extends Error {
  readonly diagnostic: { severity: 'error'; code: string; message: string; fix?: string };
  readonly issues?: ValidationIssue[];
  readonly violations?: QuickBoundaryViolation[];

  constructor(
    code: string,
    message: string,
    options: { fix?: string; issues?: ValidationIssue[]; violations?: QuickBoundaryViolation[] } = {}
  ) {
    super(message);
    this.name = 'QuickChangeError';
    this.diagnostic = {
      severity: 'error',
      code,
      message,
      ...(options.fix ? { fix: options.fix } : {}),
    };
    this.issues = options.issues;
    this.violations = options.violations;
  }
}

function toPosix(value: string): string {
  return value.split(path.sep).join('/');
}

function isMissingPathError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

function artifactRecord(artifact: QuickArtifact): Record<string, unknown> {
  return {
    kind: artifact.kind,
    path: artifact.path,
    relativePath: artifact.relativePath,
    ...(artifact.capability ? { capability: artifact.capability } : {}),
    ...(artifact.name ? { name: artifact.name } : {}),
  };
}

function changeInfo(root: ResolvedOpenSpecRoot, name: string, schema: string): QuickChangeInfo {
  const changeDir = path.join(root.changesDir, name);
  return {
    id: name,
    path: changeDir,
    metadataPath: path.join(changeDir, METADATA_FILENAME),
    schema,
    quick: true,
  };
}

function failurePayload(
  change: QuickChangeInfo | null,
  skipSpecs: boolean,
  root: ResolvedOpenSpecRoot | null
): Record<string, unknown> {
  return {
    change,
    artifacts: [],
    skipSpecs,
    applied: false,
    sync: null,
    archive: null,
    root: root ? toRootOutput(root) : null,
  };
}

function parseCapabilities(values: string[] | undefined): string[] {
  const unique: string[] = [];
  for (const raw of values ?? []) {
    const value = raw.trim();
    if (!value || value.startsWith('/') || value.includes('\\')) {
      throw new QuickChangeError(
        'quick_invalid_argument',
        `Invalid --spec capability '${raw}': use a relative kebab-case capability path.`
      );
    }
    const segments = value.split('/');
    if (segments.some((segment) => !CAPABILITY_SEGMENT_PATTERN.test(segment))) {
      throw new QuickChangeError(
        'quick_invalid_argument',
        `Invalid --spec capability '${raw}': each path segment must be kebab-case.`
      );
    }
    const normalized = segments.join('/');
    if (!unique.includes(normalized)) unique.push(normalized);
  }
  return unique;
}

function parseFsmRequests(values: string[] | undefined): FsmCreationRequest[] {
  const requests = new Map<string, FsmCreationRequest>();
  for (const raw of values ?? []) {
    const value = raw.trim();
    const separator = value.indexOf('=');
    const slug = separator < 0 ? value : value.slice(0, separator);
    const lifecycle = separator < 0 ? undefined : value.slice(separator + 1);
    if (
      !isValidFsmSlug(slug) ||
      slug === 'model' ||
      (lifecycle !== undefined && lifecycle !== 'terminating' && lifecycle !== 'persistent')
    ) {
      throw new QuickChangeError(
        'quick_invalid_argument',
        `Invalid --fsm request '${raw}': use --fsm <slug> for a baseline FSM or --fsm <slug>=<terminating|persistent> to create one.`
      );
    }
    const previous = requests.get(slug);
    if (previous && previous.lifecycle !== lifecycle) {
      throw new QuickChangeError(
        'quick_invalid_argument',
        `Conflicting lifecycle declarations for FSM '${slug}'.`
      );
    }
    if (!previous) requests.set(slug, { slug, lifecycle });
  }
  return [...requests.values()];
}

function normalizeSummary(summary: string | undefined): string | undefined {
  if (summary === undefined) return undefined;
  const normalized = summary.replace(/\r\n?/g, '\n').trim();
  if (!normalized) {
    throw new QuickChangeError('quick_invalid_argument', '--summary must not be empty.');
  }
  return normalized;
}

function renderProposal(name: string, summary: string | undefined, specs: string[], fsms: string[]): string {
  const why =
    summary ??
    `为 ~${name}~ 记录一个范围受控的轻量变更，仅更新规格文本或状态机迁移。`;
  const whyBody = `${why}\n\nThis quick change is intentionally limited to lightweight spec and FSM transition edits; it does not change executable source, public interfaces, or FSM state nodes.`;
  const whatChangesBody = summary === undefined
    ? '- 填写本 quick change 的最小规格或状态机迁移说明，并保持范围仅限轻量文档与迁移修订。'
    : /^([-+*]|\d+[.)])\s+/.test(summary) || summary.includes('\n')
      ? summary
      : `- ${summary}`;
  const capabilityLines = specs.length > 0
    ? specs.map((capability) => `- ~tspec/specs/${capability}/spec.org~`).join('\n')
    : '- 无';
  const fsmLines = fsms.length > 0 ? `\n\n- 修订 FSM：${fsms.map((nameValue) => `~${nameValue}~`).join('、')}` : '';
  return `#+TITLE: ${name}

* Why

${whyBody}

* What Changes

${whatChangesBody}${fsmLines}

* Non-Goals

- 不修改业务源码、公共接口，也不新增或删除任何 FSM 状态节点。

* Capabilities

** New Capabilities

- 无

** Modified Capabilities

${capabilityLines}

* Impact

- 仅修改 ~tspec/changes/${name}/~ 下的轻量提案、可选 delta 规格或 FSM 迁移说明。

* Open Questions

- 无
`;
}

function renderSpecSkeleton(capability: string, existsInBaseline: boolean): string {
  const operation = existsInBaseline ? 'MODIFIED' : 'ADDED';
  const purpose = existsInBaseline ? '' : '\n* Purpose\n\n# TODO: Describe the purpose of this new capability.\n';
  return `#+TITLE: ${capability} Specification Delta

# TODO: Replace this skeleton with complete requirement blocks and scenarios before --apply.
${purpose}
* ${operation} Requirements

# TODO: Add ** Requirement: <name> with SHALL/MUST prose and at least one *** Scenario: <name>.
`;
}

async function readGlobalFsm(fsmsDir: string, slug: string): Promise<{ path: string; content: string } | null> {
  const baselinePath = resolveSafeFsmPath(fsmsDir, slug);
  try {
    const content = await fs.readFile(baselinePath, 'utf-8');
    return { path: baselinePath, content };
  } catch (error) {
    if (isMissingPathError(error)) return null;
    throw error;
  }
}

function minimalFsmSkeleton(slug: string, lifecycle: FsmLifecycle): string {
  return `%% tspec-fsm: mode=full slug=${slug} lifecycle=${lifecycle}
stateDiagram-v2
    [*] --> Running : init
    Running --> ${lifecycle === 'persistent' ? 'Running : tick' : '[*] : complete'}
`;
}

async function prepareFsmCreationRequests(
  root: ResolvedOpenSpecRoot,
  fsms: FsmCreationRequest[]
): Promise<WritableFsmCreationRequest[]> {
  const fsmsDir = path.join(path.dirname(root.specsDir), 'fsms');
  return Promise.all(fsms.map(async (request) => {
    const baseline = await readGlobalFsm(fsmsDir, request.slug);
    if (baseline === null) {
      const lifecycle = request.lifecycle;
      if (lifecycle === undefined) {
        throw new QuickChangeError(
          'quick_invalid_argument',
          `FSM '${request.slug}' does not exist. Declare its lifecycle with --fsm ${request.slug}=<terminating|persistent>.`
        );
      }
      return { ...request, lifecycle, content: minimalFsmSkeleton(request.slug, lifecycle) };
    }

    const parsed = parseStateMachineModel(baseline.content, { filePath: baseline.path });
    if (parsed.issues.some((issue) => issue.level === 'ERROR')) {
      throw new QuickChangeError(
        'quick_invalid_argument',
        `Baseline FSM '${request.slug}' is invalid: ${parsed.issues
          .filter((issue) => issue.level === 'ERROR')
          .map((issue) => issue.message)
          .join('; ')}`
      );
    }
    if (
      request.lifecycle !== undefined &&
      parsed.model.metadata.lifecycle !== request.lifecycle
    ) {
      throw new QuickChangeError(
        'quick_invalid_argument',
        `Baseline FSM '${request.slug}' has lifecycle '${parsed.model.metadata.lifecycle}', not '${request.lifecycle}'.`
      );
    }
    return { ...request, content: baseline.content };
  }));
}

async function writeCreationArtifacts(
  root: ResolvedOpenSpecRoot,
  changeDir: string,
  name: string,
  summary: string | undefined,
  specs: string[],
  fsms: WritableFsmCreationRequest[]
): Promise<QuickArtifact[]> {
  const artifacts: QuickArtifact[] = [];
  const proposalPath = path.join(changeDir, 'proposal.org');
  await fs.writeFile(proposalPath, renderProposal(name, summary, specs, fsms.map(fsm => fsm.slug)), 'utf-8');
  artifacts.push({
    kind: 'proposal',
    path: proposalPath,
    relativePath: toPosix(path.relative(root.path, proposalPath)),
  });

  for (const capability of specs) {
    const specPath = path.join(changeDir, 'specs', ...capability.split('/'), 'spec.org');
    await fs.mkdir(path.dirname(specPath), { recursive: true });
    const baselinePath = path.join(root.specsDir, ...capability.split('/'), 'spec.org');
    let existsInBaseline = false;
    try {
      existsInBaseline = (await fs.stat(baselinePath)).isFile();
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
    }
    await fs.writeFile(specPath, renderSpecSkeleton(capability, existsInBaseline), 'utf-8');
    artifacts.push({
      kind: 'spec',
      capability,
      path: specPath,
      relativePath: toPosix(path.relative(root.path, specPath)),
    });
  }

  for (const request of fsms) {
    const fsmPath = path.join(changeDir, 'fsms', `${request.slug}.mmd`);
    await fs.mkdir(path.dirname(fsmPath), { recursive: true });
    await fs.writeFile(fsmPath, request.content, 'utf-8');
    artifacts.push({
      kind: 'fsm',
      name: request.slug,
      path: fsmPath,
      relativePath: toPosix(path.relative(root.path, fsmPath)),
    });
  }

  return artifacts;
}

async function discoverArtifacts(root: ResolvedOpenSpecRoot, changeDir: string): Promise<QuickArtifact[]> {
  const artifacts: QuickArtifact[] = [];
  const proposalPath = path.join(changeDir, 'proposal.org');
  try {
    if ((await fs.stat(proposalPath)).isFile()) {
      artifacts.push({
        kind: 'proposal',
        path: proposalPath,
        relativePath: toPosix(path.relative(root.path, proposalPath)),
      });
    }
  } catch (error) {
    if (!isMissingPathError(error)) throw error;
  }

  const specs = await discoverSpecFiles(path.join(changeDir, 'specs'), 'spec.org');
  for (const spec of specs) {
    artifacts.push({
      kind: 'spec',
      capability: spec.id,
      path: spec.specFile,
      relativePath: toPosix(path.relative(root.path, spec.specFile)),
    });
  }

  for (const fsm of await discoverChangeFsmFiles(changeDir)) {
    artifacts.push({
      kind: 'fsm',
      name: fsm.slug,
      path: fsm.filePath,
      relativePath: toPosix(path.relative(root.path, fsm.filePath)),
    });
  }
  return artifacts;
}

async function runGit(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  try {
    const result = await execFileAsync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: GIT_MAX_BUFFER,
    });
    return { ok: true, stdout: String(result.stdout ?? '') };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string };
    return { ok: false, stdout: String(failed.stdout ?? '') };
  }
}

async function findGitRepoRoot(projectRoot: string): Promise<string | null> {
  const result = await runGit(projectRoot, ['rev-parse', '--show-toplevel']);
  if (!result.ok) return null;
  const value = result.stdout.trim();
  return value ? path.resolve(value) : null;
}

function projectRelativeFromRepo(repoPath: string, projectPrefix: string): string | null {
  const normalized = repoPath.replace(/\\/g, '/');
  if (!projectPrefix) return normalized;
  if (normalized === projectPrefix) return '';
  if (normalized.startsWith(`${projectPrefix}/`)) return normalized.slice(projectPrefix.length + 1);
  return null;
}

interface DiffEntry {
  status: string;
  repoPath: string;
  projectPath: string;
}

interface QuickBoundaryInspection {
  violations: QuickBoundaryViolation[];
  fsmIssues: ValidationIssue[];
}

interface ParsedFsmStates {
  states: Set<string>;
  issues: ValidationIssue[];
}

async function collectDiffEntries(
  repoRoot: string,
  projectPrefix: string,
  args: string[]
): Promise<DiffEntry[]> {
  const result = await runGit(repoRoot, args);
  if (!result.ok) return [];
  const tokens = result.stdout.split('\0');
  const entries: DiffEntry[] = [];
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const status = tokens[index];
    const repoPath = tokens[index + 1];
    if (!status || !repoPath) continue;
    const projectPath = projectRelativeFromRepo(repoPath, projectPrefix);
    if (projectPath !== null) entries.push({ status, repoPath, projectPath });
  }
  return entries;
}

async function collectUntrackedEntries(
  repoRoot: string,
  projectPrefix: string
): Promise<DiffEntry[]> {
  const result = await runGit(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z']);
  if (!result.ok) return [];
  const entries: DiffEntry[] = [];
  for (const repoPath of result.stdout.split('\0')) {
    if (!repoPath) continue;
    const projectPath = projectRelativeFromRepo(repoPath, projectPrefix);
    if (projectPath !== null) entries.push({ status: '?', repoPath, projectPath });
  }
  return entries;
}

async function readGitBlob(repoRoot: string, spec: string): Promise<string | undefined> {
  const result = await runGit(repoRoot, ['show', spec]);
  return result.ok ? result.stdout : undefined;
}

async function readWorktreeFile(repoRoot: string, repoPath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(path.join(repoRoot, ...repoPath.split('/')), 'utf-8');
  } catch (error) {
    if (isMissingPathError(error)) return undefined;
    throw error;
  }
}

function parseFsmStates(content: string | undefined, filePath: string): ParsedFsmStates {
  if (content === undefined) return { states: new Set(), issues: [] };
  const parsed = parseStateMachineModel(content, { filePath });
  return {
    states: new Set(parsed.model.states.map((state) => state.id)),
    issues: parsed.issues,
  };
}

function hasParseError(parsed: ParsedFsmStates): boolean {
  return parsed.issues.some((issue) => issue.level === 'ERROR');
}

function addFsmParseIssues(target: ValidationIssue[], parsed: ParsedFsmStates): void {
  target.push(...parsed.issues.filter((issue) => issue.level === 'ERROR'));
}

function diffStateSets(
  before: Set<string>,
  after: Set<string>
): { added: string[]; removed: string[] } {
  return {
    added: [...after].filter((id) => !before.has(id)).sort(),
    removed: [...before].filter((id) => !after.has(id)).sort(),
  };
}

function isFsmDiffPath(projectPath: string, planningRel: string, changeName: string): boolean {
  if (!projectPath.endsWith('.mmd')) return false;
  const quickPrefix = `${planningRel}/changes/${changeName}/fsms/`;
  if (projectPath.startsWith(quickPrefix)) return false;
  if (projectPath.startsWith(`${planningRel}/fsms/`)) return true;
  const changesPrefix = `${planningRel}/changes/`;
  return (
    projectPath.startsWith(changesPrefix) &&
    /(?:^|\/)fsms\/[^/]+\.mmd$/.test(projectPath.slice(changesPrefix.length))
  );
}

function addViolation(
  violations: QuickBoundaryViolation[],
  violation: QuickBoundaryViolation
): void {
  if (
    violations.some(
      (existing) =>
        existing.kind === violation.kind &&
        existing.path === violation.path &&
        existing.detail === violation.detail
    )
  ) {
    return;
  }
  violations.push(violation);
}

async function inspectFsmsInDiff(
  repoRoot: string,
  projectPrefix: string,
  planningRel: string,
  changeName: string,
  changeDir: string,
  root: ResolvedOpenSpecRoot,
  violations: QuickBoundaryViolation[],
  untrackedEntries: DiffEntry[],
  fsmIssues: ValidationIssue[]
): Promise<void> {
  const stagedEntries = await collectDiffEntries(repoRoot, projectPrefix, [
    'diff',
    '--cached',
    '--name-status',
    '-z',
    '--no-renames',
  ]);
  const unstagedEntries = await collectDiffEntries(repoRoot, projectPrefix, [
    'diff',
    '--name-status',
    '-z',
    '--no-renames',
  ]);

  for (const entry of stagedEntries) {
    if (!isFsmDiffPath(entry.projectPath, planningRel, changeName)) continue;
    const before = parseFsmStates(
      await readGitBlob(repoRoot, `HEAD:${entry.repoPath}`),
      entry.projectPath
    );
    const after = parseFsmStates(
      await readGitBlob(repoRoot, `:${entry.repoPath}`),
      entry.projectPath
    );
    addFsmParseIssues(fsmIssues, after);
    if (hasParseError(before) || hasParseError(after)) continue;
    const changes = diffStateSets(before.states, after.states);
    if (changes.added.length > 0 || changes.removed.length > 0) {
      addViolation(violations, {
        kind: 'fsm_state_change',
        path: entry.projectPath,
        detail: `Staged FSM change adds/removes state nodes: added=[${changes.added.join(', ')}] removed=[${changes.removed.join(', ')}].`,
      });
    }
  }

  for (const entry of unstagedEntries) {
    if (!isFsmDiffPath(entry.projectPath, planningRel, changeName)) continue;
    const before = parseFsmStates(
      await readGitBlob(repoRoot, `:${entry.repoPath}`),
      entry.projectPath
    );
    const after = parseFsmStates(
      await readWorktreeFile(repoRoot, entry.repoPath),
      entry.projectPath
    );
    addFsmParseIssues(fsmIssues, after);
    if (hasParseError(before) || hasParseError(after)) continue;
    const changes = diffStateSets(before.states, after.states);
    if (changes.added.length > 0 || changes.removed.length > 0) {
      addViolation(violations, {
        kind: 'fsm_state_change',
        path: entry.projectPath,
        detail: `Unstaged FSM change adds/removes state nodes: added=[${changes.added.join(', ')}] removed=[${changes.removed.join(', ')}].`,
      });
    }
  }

  for (const entry of untrackedEntries) {
    if (!isFsmDiffPath(entry.projectPath, planningRel, changeName)) continue;
    const after = parseFsmStates(
      await readWorktreeFile(repoRoot, entry.repoPath),
      entry.projectPath
    );
    addFsmParseIssues(fsmIssues, after);
    if (hasParseError(after)) continue;
    const changes = diffStateSets(new Set(), after.states);
    if (changes.added.length > 0) {
      addViolation(violations, {
        kind: 'fsm_state_change',
        path: entry.projectPath,
        detail: `Untracked FSM change adds state nodes: added=[${changes.added.join(', ')}] removed=[].`,
      });
    }
  }

  const fsmsDir = path.join(path.dirname(root.specsDir), 'fsms');
  for (const file of await discoverChangeFsmFiles(changeDir)) {
    let baseline: { path: string; content: string } | null;
    try {
      baseline = await readGlobalFsm(fsmsDir, file.slug);
    } catch {
      continue;
    }
    if (!baseline) continue;
    const baseParsed = parseStateMachineModel(baseline.content, { filePath: baseline.path });
    if (baseParsed.issues.some((issue) => issue.level === 'ERROR')) continue;
    const baselineStates = new Set(baseParsed.model.states.map((state) => state.id));
    const changeContent = await fs.readFile(file.filePath, 'utf-8');
    const changeParsed = parseStateMachineModel(changeContent, { filePath: file.relativePath });
    if (changeParsed.issues.some((issue) => issue.level === 'ERROR')) continue;
    let effectiveStates: Set<string>;
    if (changeParsed.model.metadata.mode === 'delta') {
      const applied = applyFsmDeltaToBaseline(
        changeParsed.model,
        baseParsed.model,
        file.slug,
        file.relativePath
      );
      if (applied.issues.some((issue) => issue.level === 'ERROR')) continue;
      effectiveStates = new Set(applied.model.states.map((state) => state.id));
    } else {
      effectiveStates = new Set(changeParsed.model.states.map((state) => state.id));
    }
    const changes = diffStateSets(baselineStates, effectiveStates);
    if (changes.added.length > 0 || changes.removed.length > 0) {
      addViolation(violations, {
        kind: 'fsm_state_change',
        path: toPosix(path.relative(root.path, file.filePath)),
        detail: `Change FSM modifies baseline state nodes for '${file.slug}': added=[${changes.added.join(', ')}] removed=[${changes.removed.join(', ')}].`,
      });
    }
  }
}

async function inspectQuickBoundary(
  root: ResolvedOpenSpecRoot,
  changeName: string,
  changeDir: string
): Promise<QuickBoundaryInspection> {
  const violations: QuickBoundaryViolation[] = [];
  const fsmIssues: ValidationIssue[] = [];
  const repoRoot = await findGitRepoRoot(root.path);
  if (repoRoot) {
    const projectPrefix = toPosix(path.relative(repoRoot, root.path));
    const planningRoot = path.dirname(root.specsDir);
    const planningRel = toPosix(path.relative(root.path, planningRoot));
    const stagedEntries = await collectDiffEntries(repoRoot, projectPrefix, [
      'diff',
      '--cached',
      '--name-status',
      '-z',
      '--no-renames',
    ]);
    const unstagedEntries = await collectDiffEntries(repoRoot, projectPrefix, [
      'diff',
      '--name-status',
      '-z',
      '--no-renames',
    ]);
    const untrackedEntries = await collectUntrackedEntries(repoRoot, projectPrefix);
    for (const entry of [...stagedEntries, ...unstagedEntries, ...untrackedEntries]) {
      const isForbidden =
        FORBIDDEN_PATHS.has(entry.projectPath) ||
        FORBIDDEN_PATH_PREFIXES.some((prefix) => entry.projectPath.startsWith(prefix));
      if (isForbidden) {
        const detail = entry.status === '?'
          ? `Untracked change touches protected path '${entry.projectPath}'.`
          : `${entry.status.startsWith('A') ? 'Staged' : 'Uncommitted or staged'} change touches protected path '${entry.projectPath}'.`;
        addViolation(violations, {
          kind: 'forbidden_path',
          path: entry.projectPath,
          detail,
        });
      }
    }
    await inspectFsmsInDiff(
      repoRoot,
      projectPrefix,
      planningRel,
      changeName,
      changeDir,
      root,
      violations,
      untrackedEntries,
      fsmIssues
    );
  }
  return { violations, fsmIssues };
}

function formatIssue(issue: ValidationIssue): string {
  const location = issue.line !== undefined ? `${issue.path}:${issue.line}` : issue.path;
  return `${location}: ${issue.message}`;
}

function dedupeIssues(issues: ValidationIssue[]): ValidationIssue[] {
  const seen = new Set<string>();
  const result: ValidationIssue[] = [];
  for (const issue of issues) {
    const key = [issue.level, issue.path, issue.line ?? '', issue.message].join('\0');
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(issue);
  }
  return result;
}

function isFsmIssue(issue: ValidationIssue): boolean {
  const issuePath = issue.path.replace(/\\/g, '/');
  return issuePath.endsWith('.mmd') || issuePath.includes('/fsms/') || issuePath.startsWith('fsms/');
}

async function validateQuickChange(
  root: ResolvedOpenSpecRoot,
  changeDir: string,
  extraIssues: ValidationIssue[] = []
): Promise<void> {
  const format = changeArtifactFormat(root.path, changeDir);
  if (format !== 'org') {
    throw new QuickChangeError(
      'quick_invalid_argument',
      'tspec change quick requires an Org schema (spec-driven-org).'
    );
  }
  const validator = new Validator(true);
  const issues: ValidationIssue[] = [...extraIssues];

  const proposalPath = path.join(changeDir, 'proposal.org');
  const proposalReport = await validator.validateChange(proposalPath, 'org');
  issues.push(...proposalReport.issues);

  const deltaReport = await validator.validateChangeDeltaSpecs(changeDir, {
    mainSpecsDir: root.specsDir,
    projectRoot: root.path,
    format: 'org',
    noCache: true,
    checkOrgMarkup: true,
  });
  issues.push(...deltaReport.issues);

  const fsmsDir = path.join(path.dirname(root.specsDir), 'fsms');
  for (const file of await discoverChangeFsmFiles(changeDir)) {
    const content = await fs.readFile(file.filePath, 'utf-8');
    const report = await validateChangeFsmFile(content, {
      filePath: file.relativePath,
      slug: file.slug,
      fsmsDir,
      strict: true,
    });
    issues.push(...report.issues);
  }

  const failing = dedupeIssues(issues).filter(
    (issue) => issue.level === 'ERROR' || issue.level === 'WARNING'
  );
  if (failing.length === 0) return;
  const code = failing.every(isFsmIssue) ? 'quick_fsm_validation_failed' : 'quick_validation_failed';
  throw new QuickChangeError(
    code,
    `Quick change validation failed: ${failing.map(formatIssue).join('; ')}`,
    { issues: failing, fix: 'Fix the reported validation issues or use a standard Change flow.' }
  );
}

async function assertExistingQuickChange(
  root: ResolvedOpenSpecRoot,
  name: string
): Promise<{ name: string; changeDir: string; metadata: NonNullable<ReturnType<typeof readChangeMetadata>> }> {

  const problem = validateChangeName(name);
  if (!problem.valid) {
    throw new QuickChangeError('quick_change_not_found', problem.error ?? `Invalid change name '${name}'.`);
  }
  const changeDir = path.join(root.changesDir, name);
  try {
    const stat = await fs.lstat(changeDir);
    if (stat.isSymbolicLink()) {
      throw new QuickChangeError(
        'quick_change_not_quick',
        `Change '${name}' is a symbolic link and cannot be applied with quick --apply.`,
        { fix: 'Replace it with a real change directory or use the standard change flow.' }
      );
    }
    if (!stat.isDirectory()) {
      throw new QuickChangeError('quick_change_not_found', `Change '${name}' not found.`);
    }
  } catch (error) {
    if (error instanceof QuickChangeError) throw error;
    if (isMissingPathError(error)) {
      throw new QuickChangeError(
        'quick_change_not_found',
        `Change '${name}' not found in ${root.changesDir}.`,
        { fix: withStoreFlag(root, `tspec change quick ${name} --summary "<org>"`) }
      );
    }
    throw error;
  }
  let metadata: ReturnType<typeof readChangeMetadata>;
  try {
    metadata = readChangeMetadata(changeDir, root.path);
  } catch (error) {
    throw new QuickChangeError(
      'quick_change_not_quick',
      `Change '${name}' is not a valid quick change: ${error instanceof Error ? error.message : String(error)}`,
      { fix: 'Use the standard change validate/sync/archive flow for this change.' }
    );
  }
  if (!metadata || metadata.quick !== true) {
    throw new QuickChangeError(
      'quick_change_not_quick',
      `Change '${name}' was not created by tspec change quick and cannot be applied with quick --apply.`,
      { fix: 'Use the standard tspec change validate/sync/archive flow for this change.' }
    );
  }
  const lifecycle = readChangeLifecycleMetadata(changeDir);
  if (lifecycle.kind !== 'valid') {
    throw new QuickChangeError(
      'quick_change_not_quick',
      `Change '${name}' has invalid lifecycle metadata: ${lifecycle.kind === 'missing' ? 'missing .tspec.yaml' : lifecycle.problems.join('; ')}`,
      { fix: 'Use the standard tspec change validate/sync/archive flow for this change.' }
    );
  }
  if (lifecycle.metadata.state !== 'planning') {
    throw new QuickChangeError(
      'quick_change_not_quick',
      `Change '${name}' is in state '${lifecycle.metadata.state}'; quick --apply only accepts planning quick changes.`,
      { fix: 'Only planning quick changes can be applied with quick --apply; use the standard change flow for other states.' }
    );
  }
  return { name, changeDir, metadata };
}

async function createQuickChange(
  root: ResolvedOpenSpecRoot,
  options: ChangeQuickOptions,
  name: string,
  summary: string | undefined,
  specs: string[],
  fsms: FsmCreationRequest[]
): Promise<{ change: QuickChangeInfo; artifacts: QuickArtifact[]; skipSpecs: boolean }> {
  const projectConfig = readProjectConfig(root.path);
  const schema = projectConfig?.schema ?? root.defaultSchema;
  if (resolveSchemaArtifactFormat(schema, root.path) !== 'org') {
    throw new QuickChangeError(
      'quick_invalid_argument',
      'tspec change quick requires an Org schema (spec-driven-org).'
    );
  }
  const changeDir = path.join(root.changesDir, name);
  try {
    await fs.stat(changeDir);
    throw new QuickChangeError(
      'quick_change_exists',
      `Change '${name}' already exists at ${changeDir}`,
      { fix: withStoreFlag(root, `tspec change quick ${name} --apply`) }
    );
  } catch (error) {
    if (error instanceof QuickChangeError) throw error;
    if (!isMissingPathError(error)) throw error;
  }

  const skipSpecs = specs.length === 0;
  const writableFsms = await prepareFsmCreationRequests(root, fsms);
  let created = false;
  try {
    await createChange(root.path, name, {
      schema,
      defaultSchema: root.defaultSchema,
      changesDir: root.changesDir,
      metadata: { quick: true, ...(skipSpecs ? { skip_specs: true } : {}) },
    });
    created = true;
    const artifacts = await writeCreationArtifacts(root, changeDir, name, summary, specs, writableFsms);
    return { change: changeInfo(root, name, schema), artifacts, skipSpecs };
  } catch (error) {
    if (created) {
      await fs.rm(changeDir, { recursive: true, force: true }).catch(() => undefined);
    }
    if (error instanceof QuickChangeError) throw error;
    throw new QuickChangeError(
      'quick_create_failed',
      error instanceof Error ? error.message : String(error),
      { fix: 'Fix the argument or filesystem issue and rerun, or use the standard tspec change new flow.' }
    );
  }
}

async function applyQuickChange(
  root: ResolvedOpenSpecRoot,
  options: ChangeQuickOptions,
  name: string,
  changeDir: string,
  metadata: NonNullable<ReturnType<typeof readChangeMetadata>>
): Promise<{
  artifacts: QuickArtifact[];
  sync: QuickSyncResult | null;
  archive: ArchiveResult;
  skipSpecs: boolean;
}> {
  const skipSpecs = metadata.skip_specs === true;
  const inspection = await inspectQuickBoundary(root, name, changeDir);
  if (inspection.violations.length > 0) {
    throw new QuickChangeError(
      'quick_boundary_violation',
      `Quick boundary guard rejected ${inspection.violations.length} change(s): ${inspection.violations.map((violation) => violation.detail).join(' ')}`,
      {
        fix: 'Move these source, public-interface, or FSM state-node edits to a standard Change and obtain independent verifier acceptance before applying.',
        violations: inspection.violations,
      }
    );
  }
  await validateQuickChange(root, changeDir, inspection.fsmIssues);

  const artifacts = await discoverArtifacts(root, changeDir);
  const deltaSpecs = await discoverSpecFiles(path.join(changeDir, 'specs'), 'spec.org');
  const skipSpecSync = skipSpecs && deltaSpecs.length === 0;
  try {
    const outcome = await new ArchiveCommand().executeQuick(name, root, {
      skipSpecs: skipSpecSync,
      ...(options.store !== undefined ? { store: options.store } : {}),
    });
    return { artifacts, sync: outcome.sync, archive: outcome.archive, skipSpecs };
  } catch (error) {
    const diagnostic = (error as { diagnostic?: { code?: string; message?: string; fix?: string } }).diagnostic;
    const isSyncError =
      diagnostic?.code === 'archive_spec_update_failed' ||
      diagnostic?.code === 'archive_spec_validation_failed';
    throw new QuickChangeError(
      isSyncError ? 'quick_sync_failed' : 'quick_archive_failed',
      `Quick change ${isSyncError ? 'sync' : 'archive'} failed: ${diagnostic?.message ?? (error instanceof Error ? error.message : String(error))}`,
      {
        ...(diagnostic?.fix ? { fix: diagnostic.fix } : {}),
      }
    );
  }
}

function printQuickErrorHuman(error: unknown): void {
  const status = error instanceof QuickChangeError
    ? error.diagnostic
    : asStatus(error, 'quick_error');
  console.error(`Error: ${status.message}`);
  if (status.fix) console.error(`Fix: ${status.fix}`);
  process.exitCode = 1;
}

export async function changeQuickCommand(
  name: string | undefined,
  options: ChangeQuickOptions = {}
): Promise<void> {
  const json = Boolean(options.json);
  let root: ResolvedOpenSpecRoot | null = null;
  let change: QuickChangeInfo | null = null;
  let skipSpecs = false;
  try {
    root = await resolveRootForCommand(
      options.store !== undefined ? { store: options.store } : {},
      {
        json,
        failurePayload: failurePayload(null, false, null),
        ...(options.apply ? { allowImplicitRoot: false } : {}),
      }
    );
    if (!root) return;

    if (options.apply) {
      if (!name) {
        throw new QuickChangeError('quick_change_not_found', 'Missing required argument <name>');
      }
      const existing = await assertExistingQuickChange(root, name);
      change = changeInfo(root, existing.name, existing.metadata?.schema ?? 'spec-driven-org');
      skipSpecs = existing.metadata?.skip_specs === true;
      const applied = await applyQuickChange(root, options, existing.name, existing.changeDir, existing.metadata);
      const payload = {
        change,
        artifacts: applied.artifacts.map(artifactRecord),
        skipSpecs: applied.skipSpecs,
        applied: true,
        sync: applied.sync,
        archive: applied.archive,
        root: toRootOutput(root),
      };
      if (json) {
        console.log(JSON.stringify(payload, null, 2));
        return;
      }
      console.log(`Applied quick change '${existing.name}' as '${applied.archive.archivedAs}'.`);
      if (applied.sync) {
        console.log(`Synced ${applied.sync.specs.length} spec(s) before archiving.`);
      } else {
        console.log('Skipped sync (no delta specs; skip_specs: true).');
      }
      return;
    }

    if (!name) {
      throw new QuickChangeError('quick_invalid_argument', 'Missing required argument <name>');
    }
    const nameValidation = validateChangeName(name);
    if (!nameValidation.valid) {
      throw new QuickChangeError('quick_invalid_argument', nameValidation.error ?? `Invalid change name '${name}'.`);
    }
    const summary = normalizeSummary(options.summary);
    const specs = parseCapabilities(options.spec);
    const fsms = parseFsmRequests(options.fsm);
    const created = await createQuickChange(root, options, name, summary, specs, fsms);
    change = created.change;
    skipSpecs = created.skipSpecs;
    const payload = {
      change,
      artifacts: created.artifacts.map(artifactRecord),
      skipSpecs,
      applied: false,
      sync: null,
      archive: null,
      root: toRootOutput(root),
    };
    if (json) {
      console.log(JSON.stringify(payload, null, 2));
      return;
    }
    console.log(`Created quick change '${name}' at ${created.change.path}/`);
    for (const artifact of created.artifacts) {
      console.log(`  ${artifact.kind}: ${artifact.relativePath}`);
    }
    if (skipSpecs) console.log('Metadata: skip_specs: true (quick --apply will skip sync)');
    console.log(`Next: ${withStoreFlag(root, `tspec change quick ${name} --apply`)}`);
  } catch (error) {
    if (json) {
      const status = error instanceof QuickChangeError ? error.diagnostic : asStatus(error, 'quick_error');
      const payload: Record<string, unknown> = {
        ...failurePayload(change, skipSpecs, root),
        status: [status],
      };
      if (error instanceof QuickChangeError) {
        if (error.issues && error.issues.length > 0) payload.issues = error.issues;
        if (error.violations && error.violations.length > 0) payload.violations = error.violations;
      }
      console.log(JSON.stringify(payload, null, 2));
      process.exitCode = 1;
      return;
    }
    printQuickErrorHuman(error);
  }
}
