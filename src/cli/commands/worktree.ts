import { Command } from 'commander';
import { runtimeActions } from '../../core/worktree/runtime-schema.js';
import type {
  WorktreeAddOptions,
  WorktreeAgentsOptions,
  WorktreeCliOptions,
  WorktreeLeaseOptions,
  WorktreeListOptions,
  WorktreePairingCheckOptions,
  WorktreeRemoveBatchOptions,
  WorktreeRemoveOptions,
  WorktreeRuntimeOptions,
  WorktreeSwitchOptions,
  WorktreeWorkspaceOptions,
} from '../../commands/worktree.js';

export interface RegisterWorktreeCommandHelpers {
  failWithError: (
    error: unknown,
    json?: { enabled: boolean | undefined; payload?: Record<string, unknown>; fallbackCode?: string }
  ) => Promise<void>;
}

export function registerWorktreeCommand(
  program: Command,
  helpers: RegisterWorktreeCommandHelpers
): void {
  const { failWithError } = helpers;
  const worktree = program
    .command('worktree')
    .description('Manage Git worktrees, remote pairings, and lifecycle runtime');

  const runAction = async <TOptions extends { json?: boolean }>(
    command: Command,
    fallbackCode: string,
    fn: (options: TOptions) => Promise<void>
  ): Promise<void> => {
    const options = command.opts<TOptions>();
    try {
      await fn(options);
    } catch (error) {
      await failWithError(error, { enabled: options.json, fallbackCode });
      process.exitCode = 1;
    }
  };

  const listCmd = worktree
    .command('list')
    .description('List registered Git worktrees and clean/dirty states')
    .option('--detailed', 'Show full path, commit, and diagnostics')
    .option('--json', 'Output as JSON');
  listCmd.action(async () => {
    await runAction<WorktreeListOptions>(listCmd, 'worktree_list_error', async (options) => {
      const { worktreeListCommand } = await import('../../commands/worktree.js');
      await worktreeListCommand(options);
    });
  });

  const addCmd = worktree
    .command('add <name>')
    .description('Plan or create a project-prefixed worktree checkout')
    .option('--root <dir>', 'Explicit worktree root (highest priority)')
    .option('--change <id>', 'Bind the worktree to an OpenSpec change')
    .option('--preset <name>', 'Initialize remotes and paths from a project preset')
    .option('--start-point <ref>', 'Starting Git ref or commit (default HEAD)')
    .option('--preview', 'Preview creation plan without writing')
    .option('--yes', 'Confirm worktree creation')
    .option('--confirm', 'Alias for --yes')
    .option('--json', 'Output as JSON');
  addCmd.action(async (name: string) => {
    await runAction<WorktreeAddOptions>(addCmd, 'worktree_add_error', async (options) => {
      const { worktreeAddCommand } = await import('../../commands/worktree.js');
      await worktreeAddCommand(name, options);
    });
  });

  const removeCmd = worktree
    .command('remove <target>')
    .description('Remove a local or paired worktree safely')
    .option('--keep-branch', 'Retain the task branch after removal')
    .option('--target-branch <branch>', 'Closeout target branch for paired removal')
    .option('--record-path <path>', 'Closeout evidence Markdown path inside main checkout')
    .option('--retain-remote', 'Explicitly confirm retaining the remote checkout')
    .option('--preview', 'Preview removal checks without modifying Git')
    .option('--yes', 'Confirm worktree removal')
    .option('--confirm', 'Alias for --yes')
    .option('--json', 'Output as JSON');
  removeCmd.action(async (target: string) => {
    await runAction<WorktreeRemoveOptions>(removeCmd, 'worktree_remove_error', async (options) => {
      const { worktreeRemoveCommand } = await import('../../commands/worktree.js');
      await worktreeRemoveCommand(target, options);
    });
  });

  const removeBatchCmd = worktree
    .command('remove-batch <targets...>')
    .description('Validate and remove 2-10 unmanaged or unpaired local worktrees')
    .option('--reason <text>', 'Single-line cleanup reason')
    .option('--keep-branch', 'Retain task branches')
    .option('--preview', 'Preview batch blockers without removing')
    .option('--yes', 'Confirm batch removal')
    .option('--confirm', 'Alias for --yes')
    .option('--json', 'Output as JSON');
  removeBatchCmd.action(async (targets: string[]) => {
    await runAction<WorktreeRemoveBatchOptions>(removeBatchCmd, 'worktree_remove_batch_error', async (options) => {
      const { worktreeRemoveBatchCommand } = await import('../../commands/worktree.js');
      await worktreeRemoveBatchCommand(targets, options);
    });
  });

  const pairingCmd = worktree
    .command('pairing-check [target]')
    .description('Inspect local remote-pairing declarations or probe remote drift')
    .option('--all', 'Inspect or probe all registered checkouts')
    .option('--remote <name>', 'Restrict checks to one named remote')
    .option('--probe', 'Actively probe enrolled remote servers over SSH (requires --yes)')
    .option('--yes', 'Confirm SSH probe execution')
    .option('--confirm', 'Alias for --yes')
    .option('--json', 'Output as JSON');
  pairingCmd.action(async (target: string | undefined) => {
    await runAction<WorktreePairingCheckOptions>(pairingCmd, 'worktree_pairing_error', async (options) => {
      const { worktreePairingCheckCommand } = await import('../../commands/worktree.js');
      await worktreePairingCheckCommand(target, options);
    });
  });

  const agentsCmd = worktree
    .command('agents')
    .description('Report the other assistants visible in this checkout')
    .option('--brief', 'Print one injectable line instead of the full report')
    .option('--self-address <address>', 'Treat this terminal/session address as the caller')
    .option('--json', 'Output as JSON');
  agentsCmd.action(async () => {
    await runAction<WorktreeAgentsOptions>(agentsCmd, 'worktree_agents_error', async (options) => {
      const { worktreeAgentsCommand } = await import('../../commands/worktree.js');
      await worktreeAgentsCommand(options);
    });
  });

  const switchCmd = worktree
    .command('switch <target>')
    .description('Resolve target worktree location or hand the task to a visible agent there')
    .option('--handoff', 'Start a visible agent or Orca handoff in the target worktree')
    .option('--summary <text>', 'Task summary or brief for the handoff')
    .option('--format <format>', 'Handoff output format: bundle or orca')
    .option(
      '--handoff-host <host>',
      'Handoff backend: herdr-desktop, herdr-tui, or orca (default: detected from this session)'
    )
    .option('--handoff-agent <kind>', 'Agent to start in the target worktree (default: this session agent, then pi)')
    .option('--handoff-place <place>', 'Where the new terminal appears: tab, right, or down')
    .option('--allow-busy', 'Launch even when the target worktree already has other visible assistants')
    .option('--self-address <address>', 'Treat this terminal/session address as the caller')
    .option('--preview', 'Preview handoff without launching')
    .option('--yes', 'Confirm handoff launch')
    .option('--confirm', 'Alias for --yes')
    .option('--json', 'Output as JSON');
  switchCmd.action(async (target: string) => {
    await runAction<WorktreeSwitchOptions>(switchCmd, 'worktree_switch_error', async (options) => {
      const { worktreeSwitchCommand } = await import('../../commands/worktree.js');
      await worktreeSwitchCommand(target, options);
    });
  });

  const leaseCmd = worktree
    .command('lease <op>')
    .description('Acquire, heartbeat, release, list, or prune subagent worktree leases')
    .option('--session-id <id>', 'Caller session identifier')
    .option('--agent <name>', 'Agent name recorded on the lease')
    .option('--host <name>', 'Host name recorded on the lease')
    .option('--pid <pid>', 'Long-lived caller process id recorded on the lease')
    .option('--mode <mode>', 'Lease mode: read or write (default write)')
    .option('--change <id>', 'Bound OpenSpec change (defaults to the worktree configuration)')
    .option('--worktree <dir>', 'Worktree path to lease (defaults to the current checkout)')
    .option('--ttl-ms <ms>', 'Lease lifetime in milliseconds')
    .option('--no-single-writer', 'Allow a second active write lease on the same worktree')
    .option('--json', 'Output as JSON');
  leaseCmd.action(async (op: string) => {
    await runAction<WorktreeLeaseOptions>(leaseCmd, 'worktree_lease_error', async (options) => {
      const { worktreeLeaseCommand } = await import('../../commands/worktree.js');
      await worktreeLeaseCommand(op, options);
    });
  });

  const guardHookCmd = worktree
    .command('guard-hook')
    .description('Antigravity PreToolUse guard for bare git worktree add commands');
  guardHookCmd.action(async () => {
    await runAction<WorktreeCliOptions>(guardHookCmd, 'worktree_guard_hook_error', async () => {
      const { worktreeGuardHookCommand } = await import('../../commands/worktree.js');
      await worktreeGuardHookCommand();
    });
  });

  const runtimeCmd = worktree
    .command('runtime <action>')
    .description(`Run worktree runtime lifecycle action (${runtimeActions.join(', ')})`)
    .option('--target <target>', 'Optional registered branch or worktree path')
    .option('--params <json>', 'JSON object with action-specific parameters')
    .option('--remote <name>', 'Select one named remote')
    .option('--all', 'Run the action for every configured remote')
    .option('--preview', 'Preview action without mutating state')
    .option('--yes', 'Confirm mutating runtime action')
    .option('--confirm', 'Alias for --yes')
    .option('--json', 'Output as JSON');
  runtimeCmd.action(async (action: string) => {
    await runAction<WorktreeRuntimeOptions>(runtimeCmd, 'worktree_runtime_error', async (options) => {
      const { worktreeRuntimeCommand } = await import('../../commands/worktree.js');
      await worktreeRuntimeCommand(action, options);
    });
  });

  const workspaceCmd = worktree
    .command('workspace')
    .description('Run read-only proposal workspace gate preflight and agent observation')
    .option('--intent <mode>', 'Proposal workspace intent: continuing or independent', 'continuing')
    .option('--self-address <address>', 'Optional caller terminal/session address')
    .option('--json', 'Output as JSON');
  workspaceCmd.action(async () => {
    await runAction<WorktreeWorkspaceOptions>(workspaceCmd, 'worktree_gate_error', async (options) => {
      const { worktreeWorkspaceCommand } = await import('../../commands/worktree.js');
      await worktreeWorkspaceCommand(options);
    });
  });

  const archiveReminderCmd = worktree
    .command('archive-reminder')
    .description('Check whether current checkout needs a post-archive worktree closeout reminder')
    .option('--json', 'Output as JSON');
  archiveReminderCmd.action(async () => {
    await runAction<WorktreeCliOptions>(archiveReminderCmd, 'worktree_archive_reminder_error', async (options) => {
      const { worktreeArchiveReminderCommand } = await import('../../commands/worktree.js');
      await worktreeArchiveReminderCommand(options);
    });
  });
}
