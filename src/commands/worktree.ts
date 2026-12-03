import { homedir } from 'node:os';
import path from 'node:path';
import {
  executeVisibleHandoff,
  resolveHandoffTarget,
} from '../core/worktree/handoff/index.js';
import {
  applyBatchRemoval,
  applyLocalRemoval,
  applyPairedRemoval,
  applyUnmanagedCheckoutRemoval,
  branchForWorktreeName,
  buildArchiveCloseoutReminder,
  buildPreflight,
  collectSameWorktreePeers,
  createJointAgentObserver,
  createOrcaHandoff,
  createPairingChecks,
  createWorktree,
  finishCheckoutBranch,
  formatWorktreeList,
  inspectWorktrees,
  planWorktreeCreate,
  previewBatchRemoval,
  previewCheckoutRemoval,
  previewLocalRemoval,
  previewPairedRemoval,
  readConfigSnapshot,
  runLocalCommand,
  runRuntimeAction,
  runtimeActions,
  selectWorktreeTarget,
  validateRuntimeInput,
  type PairedRemovalPlan,
  type RuntimeParams,
} from '../core/worktree/index.js';

export interface WorktreeCliOptions {
  readonly json?: boolean;
  readonly preview?: boolean;
  readonly yes?: boolean;
  readonly confirm?: boolean;
  readonly agentDir?: string;
}

export interface WorktreeListOptions extends WorktreeCliOptions {
  readonly detailed?: boolean;
}

export interface WorktreeAddOptions extends WorktreeCliOptions {
  readonly startPoint?: string;
}

export interface WorktreeRemoveOptions extends WorktreeCliOptions {
  readonly keepBranch?: boolean;
  readonly targetBranch?: string;
  readonly recordPath?: string;
  readonly retainRemote?: boolean;
}

export interface WorktreeRemoveBatchOptions extends WorktreeCliOptions {
  readonly reason?: string;
  readonly keepBranch?: boolean;
}

export interface WorktreePairingCheckOptions extends WorktreeCliOptions {
  readonly all?: boolean;
  readonly probe?: boolean;
}

export interface WorktreeSwitchOptions extends WorktreeCliOptions {
  readonly handoff?: boolean;
  readonly summary?: string;
  readonly handoffHost?: string;
  readonly handoffAgent?: string;
  readonly handoffPlace?: string;
  readonly allowBusy?: boolean;
  readonly selfAddress?: string;
}

export interface WorktreeRuntimeOptions extends WorktreeCliOptions {
  readonly target?: string;
  readonly params?: string;
}

export interface WorktreeAgentsOptions extends WorktreeCliOptions {
  readonly brief?: boolean;
  readonly selfAddress?: string;
}

export interface WorktreeWorkspaceOptions extends WorktreeCliOptions {
  readonly intent?: 'continuing' | 'independent';
  readonly selfAddress?: string;
}

function defaultAgentDir(explicit?: string): string {
  return explicit ? path.resolve(explicit) : path.join(homedir(), '.pi', 'agent');
}

function isConfirmed(options: WorktreeCliOptions): boolean {
  return options.yes === true || options.confirm === true;
}

function emitOutput(json: boolean | undefined, payload: unknown, text: string): void {
  if (json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  console.log(text);
}

export async function worktreeListCommand(options: WorktreeListOptions): Promise<void> {
  const cwd = process.cwd();
  const overview = inspectWorktrees(runLocalCommand, cwd);
  emitOutput(options.json, overview, formatWorktreeList(overview, options.detailed === true));
}

export async function worktreeAddCommand(name: string, options: WorktreeAddOptions): Promise<void> {
  const cwd = process.cwd();
  const agentDir = defaultAgentDir(options.agentDir);
  const branch = branchForWorktreeName(name);
  const plan = planWorktreeCreate(runLocalCommand, cwd, agentDir, branch, options.startPoint);
  if (options.preview) {
    emitOutput(
      options.json,
      { preview: true, plan },
      `Preview: create ${branch} at ${plan.root} from ${plan.source} (${plan.startCommit.slice(0, 12)}).`
    );
    return;
  }
  if (!isConfirmed(options)) {
    throw new Error(
      `Confirmation required to create worktree at ${plan.root}. Pass --yes to confirm or --preview to inspect.`
    );
  }
  const created = createWorktree(runLocalCommand, cwd, agentDir, plan, 'approved', options.startPoint);
  emitOutput(
    options.json,
    { preview: false, created },
    `Created ${created.branch} at ${created.root} (${created.startCommit.slice(0, 12)}).`
  );
}

export async function worktreeRemoveCommand(target: string, options: WorktreeRemoveOptions): Promise<void> {
  const cwd = process.cwd();
  const selected = selectWorktreeTarget(runLocalCommand, cwd, target);
  const checkout = previewCheckoutRemoval(
    runLocalCommand,
    cwd,
    selected,
    options.keepBranch === true,
    options.targetBranch
  );
  const snapshot = readConfigSnapshot(selected.path);
  if (snapshot.text !== checkout.config) {
    throw new Error('Worktree configuration changed during inspection; retry.');
  }

  if (!snapshot.config) {
    if (options.preview) {
      emitOutput(
        options.json,
        { preview: true, managed: false, checkout },
        `Preview: remove unmanaged checkout ${selected.path}; branch plan: ${checkout.branch.action}.`
      );
      return;
    }
    if (!isConfirmed(options)) {
      throw new Error(
        `Confirmation required to remove worktree ${selected.path}. Pass --yes to confirm or --preview to inspect.`
      );
    }
    applyUnmanagedCheckoutRemoval(runLocalCommand, cwd, checkout, 'approved');
    const branch = finishCheckoutBranch(runLocalCommand, cwd, checkout, 'approved');
    emitOutput(
      options.json,
      { removed: true, path: selected.path, branch },
      `Removed ${selected.path}; branch cleanup: ${branch.state}.`
    );
    return;
  }

  const config = snapshot.config;
  if (config.remote) {
    if (!options.targetBranch || !options.recordPath || options.retainRemote !== true) {
      throw new Error(
        'Paired removal requires --target-branch <branch>, --record-path <path>, and --retain-remote.'
      );
    }
    const plan = previewPairedRemoval(runLocalCommand, selected.path, {
      targetBranch: options.targetBranch,
      recordPath: options.recordPath,
    });
    if (options.preview) {
      emitOutput(
        options.json,
        { preview: true, managed: true, paired: true, plan },
        `Preview: paired closeout removal for ${selected.path} with evidence ${options.recordPath} (remote retained).`
      );
      return;
    }
    if (!isConfirmed(options)) {
      throw new Error(
        `Confirmation required for paired closeout removal of ${selected.path}. Pass --yes to confirm or --preview to inspect.`
      );
    }
    const result = applyPairedRemoval(runLocalCommand, plan, {
      evidence: 'approved',
      retainRemote: 'approved',
    });
    const branch = finishCheckoutBranch(runLocalCommand, cwd, checkout, 'approved');
    emitOutput(
      options.json,
      { removed: true, path: selected.path, recordPath: result.recordPath, remote: result.remote, branch },
      `Removed ${selected.path}; evidence ${result.recordPath}; remote retained; branch cleanup: ${branch.state}.`
    );
    return;
  }

  const localPreview = previewLocalRemoval(runLocalCommand, config);
  if (options.preview) {
    emitOutput(
      options.json,
      { preview: true, managed: true, paired: false, localPreview, checkout },
      `Preview: remove managed checkout ${selected.path}; preserved links: ${localPreview.preserved.length}.`
    );
    return;
  }
  if (!isConfirmed(options)) {
    throw new Error(
      `Confirmation required to remove managed worktree ${selected.path}. Pass --yes to confirm or --preview to inspect.`
    );
  }
  applyLocalRemoval(runLocalCommand, config, localPreview, 'approved');
  const branch = finishCheckoutBranch(runLocalCommand, cwd, checkout, 'approved');
  emitOutput(
    options.json,
    { removed: true, path: selected.path, branch },
    `Removed ${selected.path}; branch cleanup: ${branch.state}.`
  );
}

export async function worktreeRemoveBatchCommand(
  targets: string[],
  options: WorktreeRemoveBatchOptions
): Promise<void> {
  const cwd = process.cwd();
  const reason = (options.reason ?? 'Batch worktree cleanup via CLI').trim();
  const plan = previewBatchRemoval(
    runLocalCommand,
    cwd,
    targets.map((target) => ({ target, reason }))
  );
  if (options.preview) {
    emitOutput(
      options.json,
      { preview: true, ...plan },
      `Preview batch removal (${plan.rows.length} targets, ready=${plan.ready}).`
    );
    if (!plan.ready) process.exitCode = 1;
    return;
  }
  if (!plan.ready) {
    const blockers = plan.rows
      .filter((row) => row.blocker)
      .map((row) => `${row.target}: ${row.blocker}`)
      .join('; ');
    throw new Error(`Batch removal blocked: ${blockers}`);
  }
  if (!isConfirmed(options)) {
    throw new Error(
      `Confirmation required for batch removal of ${targets.length} worktrees. Pass --yes to confirm or --preview to inspect.`
    );
  }
  const results = applyBatchRemoval(runLocalCommand, plan, 'approved', () => {});
  const allRemoved = results.every((row) => row.state === 'removed');
  emitOutput(
    options.json,
    { ready: true, results },
    results.map((row) => `${row.target}: ${row.state}${row.diagnostic ? ` (${row.diagnostic})` : ''}`).join('\n')
  );
  if (!allRemoved) {
    process.exitCode = 1;
  }
}

export async function worktreePairingCheckCommand(
  target: string | undefined,
  options: WorktreePairingCheckOptions
): Promise<void> {
  const cwd = process.cwd();
  const agentDir = defaultAgentDir(options.agentDir);
  const checks = createPairingChecks(runLocalCommand, () => agentDir);

  if (options.probe) {
    if (!isConfirmed(options)) {
      throw new Error('Probing remote pairing requires --yes to confirm SSH observation.');
    }
    const selection = target ? { target } : { all: true as const };
    const plan = checks.preview(cwd, selection);
    const results = await checks.apply(plan, 'approved', () => {});
    emitOutput(
      options.json,
      { mode: 'probe', results },
      results.map((r) => `${r.path} (${r.branch ?? 'detached'}): ${r.outcome}${r.reason ? ` - ${r.reason}` : ''}`).join('\n')
    );
    return;
  }

  let rows = checks.list(cwd);
  if (target) {
    const resolved = selectWorktreeTarget(runLocalCommand, cwd, target);
    rows = rows.filter((row) => row.path === resolved.path);
  }
  emitOutput(
    options.json,
    { mode: 'cached', rows },
    rows.map((r) => `${r.path} (${r.branch ?? 'detached'}): ${r.state}`).join('\n')
  );
}

/** Handoff refusal that must reach the agent contract with its own code. */
class HandoffGuardError extends Error {
  readonly diagnostic: { severity: 'error'; code: string; message: string; fix?: string };

  constructor(code: string, message: string, options: { fix?: string } = {}) {
    super(message);
    this.name = 'HandoffGuardError';
    this.diagnostic = { severity: 'error', code, message, ...options };
  }
}

/**
 * Refuse to add another writer where someone already works. Failure is closed:
 * an observation that cannot be made is not evidence that the directory is free.
 */
function assertTargetNotShared(targetPath: string, options: WorktreeSwitchOptions): number {
  const observation = createJointAgentObserver(runLocalCommand).observe(targetPath, options.selfAddress);
  const peers = collectSameWorktreePeers(observation);
  if (options.allowBusy === true) return peers.length;
  if (observation.state === 'unknown') {
    throw new HandoffGuardError(
      'agent_observation_unavailable',
      `Cannot observe who else is working in ${targetPath}: ${observation.error ?? 'unknown'}. That is not proof the directory is free.`,
      { fix: 'Make the host observation available, or pass --allow-busy to accept the concurrency risk.' }
    );
  }
  if (peers.length > 0) {
    const detail = peers
      .map((peer) => `${peer.agent}@${peer.source}${peer.status === 'working' ? ' (working)' : ''}`)
      .join('、');
    throw new HandoffGuardError(
      'shared_directory_busy',
      `${targetPath} already has ${peers.length} other visible assistant(s): ${detail}.`,
      { fix: 'Hand off to a different worktree, or pass --allow-busy after confirming the overlap.' }
    );
  }
  return 0;
}

export async function worktreeSwitchCommand(target: string, options: WorktreeSwitchOptions): Promise<void> {
  const cwd = process.cwd();
  const selected = selectWorktreeTarget(runLocalCommand, cwd, target);
  if (!options.handoff) {
    emitOutput(
      options.json,
      { switched: false, target: selected, note: 'Change directory in your shell to switch active cwd.' },
      `Target worktree: ${selected.path} (${selected.record.branch ?? 'detached'})\nRun: cd ${JSON.stringify(selected.path)}`
    );
    return;
  }
  const summary = options.summary ?? `Continue task in ${selected.record.branch ?? selected.path}`;
  const resolution = resolveHandoffTarget(
    {
      target: { path: selected.path, branch: selected.record.branch ?? null },
      summary,
      ...(options.handoffHost === undefined ? {} : { host: options.handoffHost }),
      ...(options.handoffAgent === undefined ? {} : { agent: options.handoffAgent }),
      ...(options.handoffPlace === undefined ? {} : { place: options.handoffPlace }),
    },
    { cwd }
  );

  if (resolution.kind === 'orca') {
    const peerCount = assertTargetNotShared(selected.path, options);
    const handoff = createOrcaHandoff(runLocalCommand);
    const plan = handoff.plan(cwd, selected, summary);
    if (options.preview) {
      emitOutput(options.json, { preview: true, plan }, `Preview: Orca handoff to ${selected.path}.`);
      return;
    }
    if (!isConfirmed(options)) {
      throw new Error('Confirmation required for Orca handoff launch. Pass --yes to confirm or --preview to inspect.');
    }
    const receipt = handoff.start(cwd, plan, 'approved');
    emitOutput(
      options.json,
      { preview: false, receipt: { ...receipt, peers: peerCount } },
      `Started Orca handoff chat ${receipt.sessionId} for ${selected.path}.`
    );
    return;
  }

  const plan = resolution.plan;
  const peerCount = options.preview === true ? 0 : assertTargetNotShared(selected.path, options);
  if (options.preview) {
    emitOutput(
      options.json,
      { preview: true, handoff: { backend: plan.backend, plan } },
      `Preview: ${plan.backend} handoff of ${plan.name} to ${selected.path}.`
    );
    return;
  }
  if (!isConfirmed(options)) {
    throw new Error('Confirmation required for the handoff. Pass --yes to confirm or --preview to inspect.');
  }
  const receipt = { ...executeVisibleHandoff(plan, { cwd }), peers: peerCount };
  emitOutput(
    options.json,
    { preview: false, handoff: receipt },
    `Started ${receipt.backend} terminal ${receipt.terminal ?? receipt.name} in ${selected.path}.`
  );
}

export async function worktreeRuntimeCommand(action: string, options: WorktreeRuntimeOptions): Promise<void> {
  const cwd = process.cwd();
  const agentDir = defaultAgentDir(options.agentDir);
  let extraParams: Record<string, unknown> = {};
  if (options.params !== undefined) {
    const parsed: unknown = JSON.parse(options.params);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('--params must be a JSON object');
    }
    extraParams = parsed as Record<string, unknown>;
  }
  const runtimeInput: Record<string, unknown> = {
    ...extraParams,
    action,
    ...(options.preview ? { previewOnly: true } : {}),
  };
  if (!runtimeActions.includes(action as RuntimeParams['action'])) {
    throw new Error(`Unknown runtime action "${action}". Expected one of: ${runtimeActions.join(', ')}`);
  }
  validateRuntimeInput(runtimeInput);
  const targetCwd = options.target ? selectWorktreeTarget(runLocalCommand, cwd, options.target).path : cwd;
  const confirmed = isConfirmed(options);
  const observer = createJointAgentObserver(runLocalCommand);
  const result = await runRuntimeAction(
    {
      run: runLocalCommand,
      agentDir,
      confirm: async () => (confirmed ? 'approved' : 'cancelled'),
      assertCurrent: () => {},
      observeAgents: (obsCwd, selfAddress) => observer.observe(obsCwd, selfAddress),
    },
    targetCwd,
    runtimeInput as unknown as RuntimeParams
  );
  if (result.state === 'cancelled') {
    throw new Error(result.summary || 'Runtime action requires confirmation (--yes).');
  }
  emitOutput(options.json, result, result.summary);
}

function summarizePeerKinds(peers: readonly { readonly agent: string }[]): string {
  const counts = new Map<string, number>();
  for (const peer of peers) counts.set(peer.agent, (counts.get(peer.agent) ?? 0) + 1);
  return [...counts.entries()].map(([kind, count]) => `${kind}×${count}`).join('、');
}

function peerBrief(
  observation: { readonly state: string; readonly error?: string },
  peers: readonly { readonly agent: string }[]
): string {
  if (observation.state === 'unknown') {
    const reason = observation.error ? `：${observation.error.slice(0, 160)}` : '';
    return `可见助手观测不可用${reason}；这不能证明同目录没有其他助手。`;
  }
  const scope = observation.state === 'partial' ? '部分覆盖' : '仅覆盖 Herdr 与 Orca 的可见终端';
  if (peers.length === 0) return `同工作树没有可见的其他助手（${scope}）。`;
  return `同工作树可见其他助手 ${peers.length} 个（${summarizePeerKinds(peers)}；${scope}）；可见性不构成写作证明。`;
}

/**
 * Report the other assistants visible in this checkout. The command is the shared
 * contract every host calls: Pi injects the brief at session start, MCP hosts see
 * it through the workspace gate, and anyone can run it directly.
 */
export async function worktreeAgentsCommand(options: WorktreeAgentsOptions): Promise<void> {
  const cwd = process.cwd();
  const observation = createJointAgentObserver(runLocalCommand).observe(cwd, options.selfAddress);
  const peers = collectSameWorktreePeers(observation);
  const brief = peerBrief(observation, peers);
  const unavailable = observation.state === 'unknown';
  const payload = {
    observation,
    peers,
    peerCount: peers.length,
    brief,
    ...(unavailable
      ? {
          status: [
            {
              severity: 'error' as const,
              code: 'agent_observation_unavailable',
              message: `${brief} Fix: run this from a Herdr or Orca session, or check the host CLI.`,
            },
          ],
        }
      : {}),
  };
  emitOutput(options.json, payload, brief);
  if (unavailable) process.exitCode = 1;
}

export async function worktreeWorkspaceCommand(options: WorktreeWorkspaceOptions): Promise<void> {
  const cwd = process.cwd();
  const intent = options.intent ?? 'continuing';
  if (intent !== 'continuing' && intent !== 'independent') {
    throw new Error(`Invalid intent "${intent}". Expected "continuing" or "independent".`);
  }
  const preflight = buildPreflight(
    runLocalCommand,
    cwd,
    createJointAgentObserver(runLocalCommand),
    options.selfAddress
  );
  emitOutput(options.json, { intent, ...preflight }, preflight.summary);
}

export async function worktreeArchiveReminderCommand(options: WorktreeCliOptions): Promise<void> {
  const reminder = buildArchiveCloseoutReminder(runLocalCommand, process.cwd());
  emitOutput(options.json, reminder, reminder.message ?? '');
}
