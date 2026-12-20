import { existsSync } from 'node:fs';
import path from 'node:path';
import { readChangeDecisions } from '../core/change-decisions.js';
import { resolveNextStep, type PendingDecision } from '../core/change-status-policy.js';
import { ListCommand } from '../core/list.js';
import { resolvePlanningDir } from '../core/project-dir.js';
import {
  isStoreSelectedRoot,
  resolveRootForCommand,
  toRootOutput,
} from '../core/root-selection.js';
import { getAvailableChanges } from './workflow/shared.js';

export interface ListCommandOptions {
  specs?: boolean;
  changes?: boolean;
  archived?: boolean;
  all?: boolean;
  sort?: string;
  json?: boolean;
  store?: string;
  storePath?: string;
  cwd?: string;
}

export async function listCommand(options: ListCommandOptions = {}): Promise<void> {
  if (options.specs && (options.archived || options.all)) {
    throw new Error('--archived and --all can only be used when listing changes.');
  }

  const root = await resolveRootForCommand(options, {
    json: options.json,
    failurePayload: options.specs ? { specs: [], root: null } : { changes: [], root: null },
    allowImplicitRoot: existsSync(path.join(process.cwd(), resolvePlanningDir(), 'project.md')),
  });
  if (!root) {
    return;
  }

  const mode: 'changes' | 'specs' = options.specs ? 'specs' : 'changes';
  const sort: 'recent' | 'name' = options.sort === 'name' ? 'name' : 'recent';
  const coreList = new ListCommand();
  const baseOptions = {
    sort,
    json: options.json,
    archived: options.archived,
    all: options.all,
    ...(options.json ? { root: toRootOutput(root) } : {}),
  };

  if (mode === 'specs' || options.archived) {
    await coreList.execute(root.path, mode, baseOptions);
    return;
  }

  const storeId = isStoreSelectedRoot(root) ? root.storeId : undefined;
  const activeChanges = (await getAvailableChanges(root.path, root.changesDir)).sort((a, b) =>
    a.localeCompare(b)
  );
  const pendingByChange = new Map<string, { pendingDecision: PendingDecision; next: string }>();

  for (const changeName of activeChanges) {
    const decisions = readChangeDecisions(path.join(root.changesDir, changeName));
    if (!decisions?.pending) {
      continue;
    }
    const pendingDecision: PendingDecision = {
      question: decisions.pending.question,
      options: decisions.pending.options,
    };
    const next = resolveNextStep({
      changeName,
      artifactStatuses: [],
      allArtifactsComplete: false,
      ...(storeId ? { storeId } : {}),
      pendingDecision,
    })?.sentence;
    if (next) {
      pendingByChange.set(changeName, { pendingDecision, next });
    }
  }

  const firstPendingNext = pendingByChange.values().next().value?.next;
  if (pendingByChange.size === 0) {
    await coreList.execute(root.path, mode, baseOptions);
    return;
  }

  if (options.json) {
    const lines: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => {
      lines.push(args.map((arg) => String(arg)).join(' '));
    };
    try {
      await coreList.execute(root.path, mode, baseOptions);
    } finally {
      console.log = originalLog;
    }

    const payload = JSON.parse(lines.join('\n')) as {
      changes?: Array<Record<string, unknown>>;
      [key: string]: unknown;
    };
    if (Array.isArray(payload.changes)) {
      payload.changes = payload.changes.map((entry) => {
        const pending = typeof entry.name === 'string' ? pendingByChange.get(entry.name) : undefined;
        if (!pending) {
          return entry;
        }
        return {
          ...entry,
          pendingDecision: pending.pendingDecision,
          next: pending.next,
        };
      });
    }
    if (firstPendingNext) {
      payload.next = firstPendingNext;
    }
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  await coreList.execute(root.path, mode, baseOptions);
  if (firstPendingNext) {
    console.log('');
    console.log(`Next: ${firstPendingNext}`);
  }
}
