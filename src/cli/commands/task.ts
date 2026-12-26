import { Command, Help, InvalidArgumentError, Option } from 'commander';
import { WORKFLOW_ROLES } from '../../commands/workflow/role-contract.js';
import { STORE_OPTION_DESCRIPTION, addCwdOption } from './root-option.js';
import type {
  TaskAbortOptions,
  TaskAcceptOptions,
  TaskBatchOptions,
  TaskCancelOptions,
  TaskCreateOptions,
  TaskCriterionAddOptions,
  TaskCriterionEditOptions,
  TaskEditOptions,
  TaskEvidenceOptions,
  TaskGateCheckOptions,
  TaskGateReleaseOptions,
  TaskMigrateHandlesOptions,
  TaskModelOptions,
  TaskMoveOptions,
  TaskMutationBaseOptions,
  TaskOptions,
  TaskReadyOptions,
  TaskRejectOptions,
  TaskRemoveOptions,
  TaskReopenOptions,
  TaskReorderOptions,
  TaskReviseOptions,
  TaskSplitOptions,
  TaskSubmitOptions,
  TaskUnstartOptions,
} from '../../commands/task.js';

export interface RegisterTaskCommandHelpers {
  failWithError: (
    error: unknown,
    json?: { enabled: boolean | undefined; payload?: Record<string, unknown>; fallbackCode?: string }
  ) => Promise<void>;
}

function collectOption(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function addSharedOrgTaskFlags(command: Command, grouped = false): Command {
  const scoped = addCwdOption(command)
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION);
  const parse = (value: string, previous?: string): string => {
    if (previous !== undefined) throw new InvalidArgumentError('Pass --change only once.');
    if (!grouped && value.includes(',')) {
      throw new InvalidArgumentError('Specify exactly one Change with --change.');
    }
    return value;
  };
  return grouped
    ? scoped.option('--change <slug,...>', 'Limit the query to these Changes in the given order; start and runnable require one Change', parse)
    : scoped.requiredOption('--change <id>', 'Change name', parse);
}

function addMutationPreviewFlags(
  command: Command,
  options: { required?: boolean } = {}
): Command {
  if (options.required) {
    return command
      .option('--preview', 'Step 1 (required): preview changes and print previewHash without writing')
      .option('--preview-hash <hash>', 'Step 2 (required): commit using the exact previewHash from --preview');
  }
  return command
    .option(
      '--preview',
      'Step 1: preview changes and print previewHash without writing (required before committing positional selectors)'
    )
    .option(
      '--preview-hash <hash>',
      'Step 2: commit using the exact previewHash from --preview (required for positional selectors)'
    );
}

// Weak, optional leaf hints. They are named --task-role/--effort so they never
// collide with the `next --role` execution-contract flag.
function addTaskHintFlags(command: Command): Command {
  return command
    .option('--task-role <hint>', 'Optional leaf :ROLE: hint (single line, no commas; empty clears)')
    .option('--effort <hint>', 'Optional leaf :EFFORT: hint (single line, no commas; empty clears)');
}

function addWorkflowTaskFlags(command: Command): Command {
  return command
    .option('--kind <kind>', 'workflow-v1 node kind: task, decision, gate, or join')
    .option('--options <slugs>', 'Comma-separated semantic option slugs for decision nodes')
    .option('--reason <text>', 'Suspension reason for decision nodes')
    .option('--resume-state <state>', 'Resume state token for decision nodes')
    .option(
      '--branch <slug=ids>',
      'Branch mapping <slug>=<id1,id2> for decision nodes (repeatable)',
      collectOption,
      [] as string[]
    )
    .option('--check <command>', 'Check command for gate nodes')
    .option('--revisits <id>', 'Target task ID for revision loop edge')
    .option('--max-rounds <n>', 'Maximum revision rounds (positive integer; empty clears on edit)')
    .option('--until <expr>', 'Termination expression for revision loop')
    .option('--join-mode <mode>', 'Join barrier mode: all or best_of_n');
}

export function registerTaskCommand(
  program: Command,
  helpers: RegisterTaskCommandHelpers
): void {
  const { failWithError } = helpers;
  const task = program.command('task').description('Read and edit Org leaf-execution tasks');

  const runTaskAction = async <TOptions extends { json?: boolean }>(
    command: Command,
    fn: (options: TOptions) => Promise<void>
  ): Promise<void> => {
    const options = command.opts<TOptions>();
    try {
      await fn(options);
    } catch (error) {
      await failWithError(error, { enabled: options.json, fallbackCode: 'task_error' });
      process.exitCode = 1;
    }
  };

  const addTaskReadFieldFlags = (command: Command): Command => command
    .option('--identity-ids', 'Include the full 36-character Org ID in the id field')
    .option('--hierarchy', 'Include parent, children, and dependency tasks')
    .option('--dispatch', 'Include files, resources, driver, taskRole, effort, and priority');

  const nextCmd = addSharedOrgTaskFlags(
    task
      .command('next')
      .description('List startable leaf tasks by visible Active Change')
      .option('--start', 'Select and start the next leaf task atomically')
      .option('--runnable', 'List all startable, resumable, and blocked leaf tasks without writing')
      .option('--waves', 'Group the --runnable snapshot into mutex waves (requires --runnable)')
      .option('--role <role>', `Execution role for the --start contract card: ${WORKFLOW_ROLES.join(', ')} (default: solo)`),
    true
  );
  addTaskReadFieldFlags(nextCmd);
  nextCmd.action(async () => {
    await runTaskAction<TaskOptions>(nextCmd, async (options) => {
      // Only `next` declares --role. It is validated here for the whole
      // command rather than only inside --start, so a typo is reported
      // instead of silently dropping the contract the caller asked for.
      // Thrown inside the action, not declared as a Commander choice, so a
      // --json run still gets its status document.
      if (options.role !== undefined) {
        const { resolveWorkflowRole } = await import('../../commands/workflow/role-contract.js');
        resolveWorkflowRole(options.role);
      }
      const { taskCommand } = await import('../../commands/task.js');
      await taskCommand('next', options);
    });
  });

  const treeCmd = addSharedOrgTaskFlags(
    task
      .command('tree [task-id]')
      .description('Show the task tree from top-level tasks or one task subtree')
      .option('--depth <n>', 'Visible layers counting the selected roots as 1 (default: 1)')
      .option('--tag <slug>', 'Filter to visible tasks explicitly holding this tag')
  );
  addTaskReadFieldFlags(treeCmd);
  treeCmd.action(async (taskId: string | undefined) => {
    await runTaskAction<TaskOptions>(treeCmd, async (options) => {
      const { taskCommand } = await import('../../commands/task.js');
      await taskCommand('tree', options, taskId);
    });
  });

  const listCmd = addSharedOrgTaskFlags(
    task
      .command('list <task-id>')
      .description('List direct Criteria or Evidences entries of one task')
      .option('--sections <names>', 'Select criteria, evidences, or both (comma-separated)')
  );
  listCmd.action(async (taskId: string) => {
    await runTaskAction<TaskOptions>(listCmd, async (options) => {
      const { taskCommand } = await import('../../commands/task.js');
      await taskCommand('list', options, taskId);
    });
  });

  const showCmd = addSharedOrgTaskFlags(
    task
      .command('show <task-id...>')
      .description('Show one or more tasks by handle, short ID, or id:<uuid>')
      .option('--sections <names>', 'Select description, criteria, evidence, or custom (comma-separated)')
      .option('--criterion <slug,...>', 'Expand selected Criterion entries by slug (comma-separated; conflicts with --sections)')
      .option('--evidence <slug,...>', 'Expand selected Evidence entries by slug (comma-separated; conflicts with --sections)')
  );
  addTaskReadFieldFlags(showCmd);
  showCmd.action(async (taskIds: string[]) => {
    await runTaskAction<TaskOptions>(showCmd, async (options) => {
      const { taskCommand } = await import('../../commands/task.js');
      await taskCommand('show', options, taskIds);
    });
  });

  const checkIdCmd = addSharedOrgTaskFlags(
    task.command('check-id <position>').description('Check whether a task position is available without writing')
  );
  checkIdCmd.action(async (position: string) => {
    await runTaskAction<TaskOptions>(checkIdCmd, async (options) => {
      const { taskCheckIdCommand } = await import('../../commands/task.js');
      await taskCheckIdCommand(position, options);
    });
  });

  const createCmd = addMutationPreviewFlags(
    addSharedOrgTaskFlags(
      task
        .command('create')
        .description('Create a new Org task (positional --id/--after/--before writes require two-step --preview then --preview-hash <hash>)')
        .option('--id <position>', 'Next task position (e.g., 1 or 1.2)')
        .option(
          '--after <selector>',
          'Insert as the next sibling after a task selector (position or id:<org-id>)'
        )
        .option(
          '--before <selector>',
          'Insert as the previous sibling before a task selector (position or id:<org-id>)'
        )
        .option('--handle <slug>', 'Optional Change-unique semantic :HANDLE: slug (conflicts gain a UUID-derived suffix)')
        .requiredOption('--title <text>', 'Task title')
        .option('--description <text>', 'Task description body')
        .option('--criteria <text>', 'Acceptance criteria body (required before recording evidence or marking DONE)')
        .option('--depends-on <ids>', 'Comma-separated dependency task selectors')
        .option('--files <patterns>', 'Comma-separated repository-relative file patterns')
        .option('--resources <names>', 'Comma-separated exclusive resource names')
        .option('--driver <name>', 'Preferred dispatch driver')
        .option('--priority <level>', 'Optional leaf :PRIORITY: (high, normal, or low)')
    )
  );
  addTaskHintFlags(createCmd);
  addWorkflowTaskFlags(createCmd);
  createCmd.action(async () => {
    await runTaskAction<TaskCreateOptions>(createCmd, async (options) => {
      const { taskCreateCommand } = await import('../../commands/task.js');
      await taskCreateCommand(options);
    });
  });

  const editCmd = addMutationPreviewFlags(
    addSharedOrgTaskFlags(
      task
        .command('edit <task-id>')
        .description('Edit an existing native Org task without overwriting evidence (positional selectors require two-step --preview then --preview-hash <hash>)')
        .option('--handle <slug>', 'Updated Change-unique semantic :HANDLE: slug (conflicts gain a UUID-derived suffix)')
        .option('--title <text>', 'Updated task title')
        .option('--description <text>', 'Updated description body')
        .option('--criteria <text>', 'Updated acceptance criteria body')
        .option('--depends-on <ids>', 'Updated comma-separated dependency task IDs (empty clears)')
        .option('--files <patterns>', 'Updated comma-separated file patterns (empty clears)')
        .option('--resources <names>', 'Updated comma-separated resource names (empty clears)')
        .option('--driver <name>', 'Updated dispatch driver (empty clears)')
        .option('--priority <level>', 'Updated leaf :PRIORITY: (high, normal, or low; empty clears)')
        .option('--custom <name=content>', 'Create or update a custom section (repeatable)', collectOption, [] as string[])
    )
  );
  addTaskHintFlags(editCmd);
  addWorkflowTaskFlags(editCmd);
  editCmd.action(async (taskId: string) => {
    await runTaskAction<TaskEditOptions>(editCmd, async (options) => {
      const { taskEditCommand } = await import('../../commands/task.js');
      await taskEditCommand(taskId, options);
    });
  });

  const removeCmd = addMutationPreviewFlags(
    addSharedOrgTaskFlags(
      task.command('remove <task-id>').description('Remove an eligible TODO Org task (positional selectors require two-step --preview then --preview-hash <hash>)')
    )
  );
  removeCmd.action(async (taskId: string) => {
    await runTaskAction<TaskRemoveOptions>(removeCmd, async (options) => {
      const { taskRemoveCommand } = await import('../../commands/task.js');
      await taskRemoveCommand(taskId, options);
    });
  });

  const reorderCmd = addMutationPreviewFlags(
    addSharedOrgTaskFlags(
      task
        .command('reorder <task-ids...>')
        .description('Reorder selected sibling tasks under the same parent (positional selectors require two-step --preview then --preview-hash <hash>)')
    )
  );
  reorderCmd.action(async (taskIds: string[]) => {
    await runTaskAction<TaskReorderOptions>(reorderCmd, async (options) => {
      const { taskReorderCommand } = await import('../../commands/task.js');
      await taskReorderCommand(taskIds, options);
    });
  });

  const moveCmd = addMutationPreviewFlags(
    addSharedOrgTaskFlags(
      task
        .command('move <task-id>')
        .description('Move a task subtree to another position or anchor task (positional selectors require two-step --preview then --preview-hash <hash>)')
        .option('--position <pos>', 'Top-level insertion position: start or end')
        .option('--before <task-id>', 'Move before an existing task selector')
        .option('--after <task-id>', 'Move after an existing task selector')
    )
  );
  moveCmd.action(async (taskId: string) => {
    await runTaskAction<TaskMoveOptions>(moveCmd, async (options) => {
      const { taskMoveCommand } = await import('../../commands/task.js');
      await taskMoveCommand(taskId, options);
    });
  });

  const splitCmd = addMutationPreviewFlags(
    addSharedOrgTaskFlags(
      task
        .command('split <task-id>')
        .description('Split a task into children or sibling replacements (requires two-step --preview then --preview-hash <hash>)')
        .addOption(new Option('--mode <mode>', 'Split strategy (required): children or siblings').choices(['children', 'siblings']))
        .option('--redirect <selector=labels>', 'Redirect one downstream reference to comma-separated split part labels (repeatable)', collectOption, [] as string[])
        .option(
          '--into <spec>',
          'Replacement task JSON object {"id":"<label>","title":"<title>","criteria":"<acceptance>","description?":"<text>","dependsOn?":["<label>"]} (repeatable, at least 2; "id", "title", and "criteria" required). Example: --into \'{"id":"a","title":"Part A","criteria":"Unit test passes"}\'',
          collectOption,
          [] as string[]
        )
    ),
    { required: true }
  );
  splitCmd.action(async (taskId: string) => {
    await runTaskAction<TaskSplitOptions>(splitCmd, async (options) => {
      const { taskSplitCommand } = await import('../../commands/task.js');
      await taskSplitCommand(taskId, options);
    });
  });

  const cancelCmd = addMutationPreviewFlags(addSharedOrgTaskFlags(
    task.command('cancel <selector>').description('Cancel an unfinished Org task without marking it as delivered')
      .requiredOption('--reason <text>', 'Cancellation reason')
  ));
  cancelCmd.action(async (selector: string) => {
    await runTaskAction<TaskCancelOptions>(cancelCmd, async (options) => {
      const { taskCancelCommand } = await import('../../commands/task.js');
      await taskCancelCommand(selector, options);
    });
  });

  const abortCmd = addMutationPreviewFlags(addSharedOrgTaskFlags(
    task.command('abort <selector>').description('Abort unfinished Org work and record the failure reason')
      .requiredOption('--reason <text>', 'Failure reason')
  ));
  abortCmd.action(async (selector: string) => {
    await runTaskAction<TaskAbortOptions>(abortCmd, async (options) => {
      const { taskAbortCommand } = await import('../../commands/task.js');
      await taskAbortCommand(selector, options);
    });
  });

  const unstartCmd = addMutationPreviewFlags(
    addSharedOrgTaskFlags(
      task
        .command('unstart <selector>')
        .description(
          'Return a DOING or ABORTED leaf task to TODO; DOING requires --force after its worker stops'
        )
        .requiredOption('--reason <text>', 'Reason for returning the task to TODO')
        .option('--force', 'Confirm the DOING task has no active worker or lease')
        .option('--recorded-at <iso>', 'Optional ISO-8601 timestamp')
    )
  );
  unstartCmd.action(async (selector: string) => {
    await runTaskAction<TaskUnstartOptions>(unstartCmd, async (options) => {
      const { taskUnstartCommand } = await import('../../commands/task.js');
      await taskUnstartCommand(selector, options);
    });
  });

  const startCmd = addMutationPreviewFlags(addSharedOrgTaskFlags(
    task
      .command('start <selector>')
      .description(
        'Start an Org task manually; prefer "tspec task next --start" for the role contract and start guidance'
      )
  ));
  startCmd.action(async (selector: string) => {
    await runTaskAction<TaskMutationBaseOptions>(startCmd, async (options) => {
      const { taskStartCommand } = await import('../../commands/task.js');
      await taskStartCommand(selector, options);
    });
  });

  const criterionCmd = task
    .command('criterion')
    .description('Add or edit stable Criterion entries on an Org task');

  const criterionAddCmd = addSharedOrgTaskFlags(
    criterionCmd
      .command('add <task-id>')
      .description('Add a Criterion entry under the task Criteria container')
      .requiredOption('--title <text>', 'Single-line business title (no legacy Criterion:/Evidence: prefix)')
      .requiredOption('--body <text>', 'Non-empty Org body for the Criterion')
      .requiredOption('--verifier <spec>', 'Verifier specification: script:<path> or intelligence')
      .option('--input <json>', 'Optional single-line JSON object INPUT for script: Criteria')
  );
  criterionAddCmd.action(async (taskId: string) => {
    await runTaskAction<TaskCriterionAddOptions>(criterionAddCmd, async (options) => {
      const { taskCriterionAddCommand } = await import('../../commands/task.js');
      await taskCriterionAddCommand(taskId, options);
    });
  });

  const criterionEditCmd = addSharedOrgTaskFlags(
    criterionCmd
      .command('edit <task-id>')
      .description('Edit an existing Criterion entry while preserving its UUID and slug')
      .requiredOption('--criterion <slug>', 'Stable Criterion slug within the task')
      .option('--title <text>', 'Updated single-line business title')
      .option('--body <text>', 'Updated non-empty Org body')
      .option('--verifier <spec>', 'Updated verifier specification: script:<path> or intelligence')
      .option('--input <json>', 'Updated single-line JSON object INPUT for script: Criteria')
  );
  criterionEditCmd.action(async (taskId: string) => {
    await runTaskAction<TaskCriterionEditOptions>(criterionEditCmd, async (options) => {
      const { taskCriterionEditCommand } = await import('../../commands/task.js');
      await taskCriterionEditCommand(taskId, options);
    });
  });

  const evidenceCmd = addMutationPreviewFlags(addSharedOrgTaskFlags(
    task
      .command('evidence <task-id>')
      .description('Append Task-level Evidence material, or structured verification evidence when --result is set')
      .option('--result <result>', 'Evidence result: pass, fail, partial, or blocked')
      .option('--title <text>', 'Optional single-line title for Task-level Evidence material (when --result is omitted)')
      .option('--body <text>', 'Inline verification evidence body (exactly one of --body and --report-file)')
      .option('--report-file <path>', 'Path to a report whose composed body becomes the evidence body (exactly one of --body and --report-file)')
      .option('--summary <text>', 'Optional single-line evidence summary')
      .option('--recorded-at <iso>', 'Optional ISO-8601 timestamp')
      .option('--stage <stage>', 'Gate evidence stage for workflow-v1: auto, independent, or manual')
      .option('--recorder <id>', 'Independent gate evidence recorder identity')
      .option('--verification-mode <mode>', 'Independent gate verification mode (manual)')
  ));
  evidenceCmd.action(async (taskId: string) => {
    await runTaskAction<TaskEvidenceOptions>(evidenceCmd, async (options) => {
      const { taskEvidenceCommand } = await import('../../commands/task.js');
      await taskEvidenceCommand(taskId, options);
    });
  });

  const batchCmd = addMutationPreviewFlags(
    addSharedOrgTaskFlags(
      task
        .command('batch')
        .description('Apply one action to several leaf tasks as a single atomic, locked write')
        .requiredOption('--action <action>', 'Batch gate to apply: start, cancel, or abort')
        .option(
          '--task <selector>',
          'Stable leaf task selector id:<org-id> (repeatable)',
          collectOption,
          [] as string[]
        )
    )
  );
  batchCmd.action(async () => {
    await runTaskAction<TaskBatchOptions>(batchCmd, async (options) => {
      const { taskBatchCommand } = await import('../../commands/task.js');
      await taskBatchCommand(options);
    });
  });

  const submitCmd = addMutationPreviewFlags(addSharedOrgTaskFlags(
    task
      .command('submit <task-id>')
      .description('Submit a DOING Org task for independent acceptance (DOING -> VERIFY)')
      .option('--input <json>', 'Optional inline JSON submit payload (report and verifier only; mutually exclusive with --input-file)')
      .option('--input-file <path>', 'Optional path to a JSON submit payload file (mutually exclusive with --input)')
  ));
  submitCmd.action(async (taskId: string) => {
    await runTaskAction<TaskSubmitOptions>(submitCmd, async (options) => {
      const { taskSubmitCommand } = await import('../../commands/task.js');
      await taskSubmitCommand(taskId, options);
    });
  });

  const acceptCmd = addMutationPreviewFlags(addSharedOrgTaskFlags(
    task
      .command('accept <task-id>')
      .description('Accept a VERIFY Org task with independent pass evidence and move it to DONE')
      .option('--recorder <id>', 'Independent acceptance recorder; must differ from the task :DRIVER:')
      .option('--recorded-at <iso>', 'Optional ISO-8601 timestamp')
  ));
  acceptCmd.action(async (taskId: string) => {
    await runTaskAction<TaskAcceptOptions>(acceptCmd, async (options) => {
      const { taskAcceptCommand } = await import('../../commands/task.js');
      await taskAcceptCommand(taskId, options);
    });
  });

  const rejectCmd = addMutationPreviewFlags(addSharedOrgTaskFlags(
    task
      .command('reject <task-id>')
      .description('Reject a VERIFY Org task back to DOING with fail evidence and a reason')
      .requiredOption('--reason <text>', 'Non-empty rejection reason')
      .option('--recorder <id>', 'Independent acceptance recorder; must differ from the task :DRIVER:')
      .option('--recorded-at <iso>', 'Optional ISO-8601 timestamp')
  ));
  rejectCmd.action(async (taskId: string) => {
    await runTaskAction<TaskRejectOptions>(rejectCmd, async (options) => {
      const { taskRejectCommand } = await import('../../commands/task.js');
      await taskRejectCommand(taskId, options);
    });
  });

  const reopenCmd = addMutationPreviewFlags(addSharedOrgTaskFlags(
    task
      .command('reopen <task-id>')
      .description('Reopen a DONE Org task to TODO and record a reopened evidence entry')
      .option('--reason <text>', 'Reason for reopening the task')
      .option('--recorded-at <iso>', 'Optional ISO-8601 timestamp')
      .option('--continue', 'Atomically transition the reopened leaf directly to DOING when entry prerequisites are satisfied')
  ));
  reopenCmd.action(async (taskId: string) => {
    await runTaskAction<TaskReopenOptions>(reopenCmd, async (options) => {
      const { taskReopenCommand } = await import('../../commands/task.js');
      await taskReopenCommand(taskId, options);
    });
  });

  const readyCmd = addSharedOrgTaskFlags(
    task
      .command('ready')
      .description('Check whether all Org tasks are DONE with valid passing evidence')
  );
  readyCmd.action(async () => {
    await runTaskAction<TaskReadyOptions>(readyCmd, async (options) => {
      const { taskReadyCommand } = await import('../../commands/task.js');
      await taskReadyCommand(options);
    });
  });

  const modelCmd = addSharedOrgTaskFlags(
    task
      .command('model')
      .description('Show change task_model metadata and tasks.org directive consistency without writing')
  );
  modelCmd.action(async () => {
    await runTaskAction<TaskModelOptions>(modelCmd, async (options) => {
      const { taskModelCommand } = await import('../../commands/task.js');
      await taskModelCommand(options);
    });
  });

  const migrateHandlesCmd = addSharedOrgTaskFlags(
    task
      .command('migrate-handles')
      .description('Assign missing persistent :HANDLE: properties atomically under the task write lock')
  );
  migrateHandlesCmd.action(async () => {
    await runTaskAction<TaskMigrateHandlesOptions>(migrateHandlesCmd, async (options) => {
      const { taskMigrateHandlesCommand } = await import('../../commands/task.js');
      await taskMigrateHandlesCommand(options);
    });
  });

  const gateCmd = task.command('gate').description('Run and release workflow-v1 gate checks');
  const gateCheckCmd = addMutationPreviewFlags(
    addSharedOrgTaskFlags(
      gateCmd
        .command('check <selector>')
        .description('Run a gate task :CHECK: command and record auto stage evidence')
        .option('--recorded-at <iso>', 'Optional ISO-8601 timestamp')
    )
  );
  gateCheckCmd.action(async (selector: string) => {
    await runTaskAction<TaskGateCheckOptions>(gateCheckCmd, async (options) => {
      const { taskGateCheckCommand } = await import('../../commands/task.js');
      await taskGateCheckCommand(selector, options);
    });
  });

  const gateReleaseCmd = addMutationPreviewFlags(
    addSharedOrgTaskFlags(
      gateCmd
        .command('release <selector>')
        .description('Record manual pass stage evidence for a gate task')
        .requiredOption('--reason <text>', 'Non-empty manual release reason')
        .option('--recorded-at <iso>', 'Optional ISO-8601 timestamp')
    )
  );
  gateReleaseCmd.action(async (selector: string) => {
    await runTaskAction<TaskGateReleaseOptions>(gateReleaseCmd, async (options) => {
      const { taskGateReleaseCommand } = await import('../../commands/task.js');
      await taskGateReleaseCommand(selector, options);
    });
  });

  const reviseCmd = addMutationPreviewFlags(
    addSharedOrgTaskFlags(
      task
        .command('revise <selector>')
        .description('Advance a workflow-v1 revision loop target or abort when max rounds are exceeded')
        .option('--until-satisfied', 'Treat the :UNTIL: termination condition as satisfied')
        .option('--recorded-at <iso>', 'Optional ISO-8601 timestamp')
    )
  );
  reviseCmd.action(async (selector: string) => {
    await runTaskAction<TaskReviseOptions>(reviseCmd, async (options) => {
      const { taskReviseCommand } = await import('../../commands/task.js');
      await taskReviseCommand(selector, options);
    });
  });

  task.addHelpText('after', '\nRun "tspec task <command> --help" for arguments, options, and exit semantics.');
  task.configureHelp({
    visibleCommands: (cmd) => new Help().visibleCommands(cmd).filter((sub) => cmd.commands.includes(sub)),
    subcommandTerm: (sub) => sub.name(),
    subcommandDescription: () => '',
  });
}
