import { formatChangeStatus, loadChangeContext } from '../core/artifact-graph/index.js';
import {
  readChangeDecisions,
  resolveChangeDecision,
  suspendChangeDecision,
  type DecisionDecider,
  type DecisionOption,
} from '../core/change-decisions.js';
import { getChangeDir, type PlanningHome } from '../core/planning-home.js';
import {
  isStoreSelectedRoot,
  resolveRootForCommand,
  toPlanningHome,
  toRootOutput,
  withStoreFlag,
} from '../core/root-selection.js';
import { validateChangeExists } from './workflow/shared.js';
import type {
  PendingDecision,
  ResearchReverificationBlocker,
} from '../core/change-status-policy.js';

export interface DecideOptions {
  change?: string;
  pending?: boolean;
  question?: string;
  reason?: string;
  resumeState?: string;
  option?: string[];
  decider?: string;
  needsYouId?: string;
  json?: boolean;
  store?: string;
  cwd?: string;
}

export function resolveChangeNextHint(
  projectRoot: string,
  changeName: string,
  planningHome: PlanningHome,
  storeId?: string
): {
  next?: string;
  pendingDecision?: PendingDecision;
  researchBlocker?: ResearchReverificationBlocker;
} {
  const context = loadChangeContext(projectRoot, changeName, undefined, {
    changeDir: getChangeDir(planningHome, changeName),
    planningHome,
  });
  const status = formatChangeStatus(context, storeId ? { storeId } : {});
  return {
    ...(status.next ? { next: status.next } : {}),
    ...(status.pendingDecision ? { pendingDecision: status.pendingDecision } : {}),
    ...(status.researchBlocker ? { researchBlocker: status.researchBlocker } : {}),
  };
}

export async function decideCommand(
  slug: string | undefined,
  options: DecideOptions = {}
): Promise<void> {
  const root = await resolveRootForCommand(options, { json: options.json });
  if (!root) {
    return;
  }

  const planningHome = toPlanningHome(root);
  const storeId = isStoreSelectedRoot(root) ? root.storeId : undefined;
  const changeName = await validateChangeExists(
    options.change,
    root.path,
    root.changesDir,
    { newChangeHint: withStoreFlag(root, 'tspec change new <name>') }
  );
  const changeDir = getChangeDir(planningHome, changeName);

  if (options.pending && slug !== undefined) {
    throw new Error('Cannot specify both a decision <slug> and --pending.');
  }

  if (options.pending) {
    const rawOptions = options.option ?? [];
    const parsedOptions: DecisionOption[] = rawOptions.map((raw) => {
      const separatorIndex = raw.indexOf(':');
      if (separatorIndex <= 0) {
        throw new Error(
          `Invalid --option value '${raw}'. Expected '<slug>:<summary>'.`
        );
      }
      return {
        slug: raw.slice(0, separatorIndex).trim(),
        summary: raw.slice(separatorIndex + 1).trim(),
      };
    });

    const decisions = suspendChangeDecision(changeDir, {
      question: options.question ?? '',
      reason: options.reason ?? '',
      resumeState: options.resumeState ?? '',
      options: parsedOptions,
    });
    const { next } = resolveChangeNextHint(root.path, changeName, planningHome, storeId);
    const pending = decisions.pending!;

    if (options.json) {
      console.log(
        JSON.stringify(
          {
            changeName,
            status: 'pending',
            pending,
            history: decisions.history,
            ...(next ? { next } : {}),
            root: toRootOutput(root),
          },
          null,
          2
        )
      );
      return;
    }

    console.log(
      `Suspended change "${changeName}" at decision node (resume_state: ${pending.resume_state}).`
    );
    console.log(`Question: ${pending.question}`);
    console.log(`Reason: ${pending.reason}`);
    for (const option of pending.options) {
      console.log(`- ${option.slug}: ${option.summary}`);
    }
    if (next) {
      console.log(`Next: ${next}`);
    }
    return;
  }

  if (
    options.question !== undefined ||
    options.resumeState !== undefined ||
    (options.option !== undefined && options.option.length > 0)
  ) {
    throw new Error('--question, --resume-state, and --option can only be used with --pending.');
  }

  if (slug !== undefined) {
    const result = resolveChangeDecision(changeDir, {
      slug,
      reason: options.reason ?? '',
      ...(options.decider !== undefined ? { decider: options.decider as DecisionDecider } : {}),
      ...(options.needsYouId !== undefined ? { needsYouId: options.needsYouId } : {}),
    });
    const { next } = resolveChangeNextHint(root.path, changeName, planningHome, storeId);

    if (options.json) {
      console.log(
        JSON.stringify(
          {
            changeName,
            status: 'resolved',
            selectedSlug: result.entry.selected_slug,
            resumeState: result.resumeState,
            entry: result.entry,
            decisions: result.decisions,
            ...(next ? { next } : {}),
            root: toRootOutput(root),
          },
          null,
          2
        )
      );
      return;
    }

    console.log(
      `Resolved decision "${result.entry.selected_slug}" for change "${changeName}".`
    );
    console.log(`Resumed state: ${result.resumeState}`);
    console.log(`Reason: ${result.entry.decision_reason}`);
    if (next) {
      console.log(`Next: ${next}`);
    }
    return;
  }

  const decisions = readChangeDecisions(changeDir);
  const { next } = resolveChangeNextHint(root.path, changeName, planningHome, storeId);

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          changeName,
          status: decisions?.pending ? 'pending' : 'clear',
          pending: decisions?.pending ?? null,
          history: decisions?.history ?? [],
          ...(next ? { next } : {}),
          root: toRootOutput(root),
        },
        null,
        2
      )
    );
    return;
  }

  if (decisions?.pending) {
    console.log(
      `Change "${changeName}" is suspended (resume_state: ${decisions.pending.resume_state}).`
    );
    console.log(`Question: ${decisions.pending.question}`);
    console.log(`Reason: ${decisions.pending.reason}`);
    for (const option of decisions.pending.options) {
      console.log(`- ${option.slug}: ${option.summary}`);
    }
  } else {
    console.log(`No pending decision for change "${changeName}".`);
  }
  if (next) {
    console.log(`Next: ${next}`);
  }
}
