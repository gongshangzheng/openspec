import { existsSync } from 'node:fs';
import path from 'node:path';
import { readChangeDecisions } from '../core/change-decisions.js';
import {
  resolveNextStep,
  type PendingDecision,
  type ResearchReverificationBlocker,
} from '../core/change-status-policy.js';
import { readProjectConfig } from '../core/project-config.js';
import { resolveResearchReverificationBlocker } from '../core/research/research-guidance.js';
import { ListCommand } from '../core/list.js';
import { resolvePlanningDir } from '../core/project-dir.js';
import {
  isStoreSelectedRoot,
  resolveRootForCommand,
  toRootOutput,
} from '../core/root-selection.js';
import { getAvailableChanges } from './workflow/shared.js';

export interface ListCommandOptions {
  archived?: boolean;
  all?: boolean;
  sort?: string;
  json?: boolean;
  store?: string;
  cwd?: string;
}

export async function listCommand(options: ListCommandOptions = {}): Promise<void> {
  const root = await resolveRootForCommand(options, {
    json: options.json,
    failurePayload: { changes: [], root: null },
    allowImplicitRoot: existsSync(path.join(process.cwd(), resolvePlanningDir(), 'project.md')),
  });
  if (!root) {
    return;
  }

  const sortOptions = ['recent', 'name', 'priority'] as const;
  type ListSort = (typeof sortOptions)[number];
  const rawSort = options.sort ?? 'recent';
  if (!sortOptions.includes(rawSort as ListSort)) {
    throw new Error(
      `Invalid --sort value '${rawSort}'; expected one of: ${sortOptions.join(', ')}.`
    );
  }
  const sort = rawSort as ListSort;
  const coreList = new ListCommand();
  const baseOptions = {
    sort,
    json: options.json,
    archived: options.archived,
    all: options.all,
    ...(options.json ? { root: toRootOutput(root) } : {}),
  };

  if (options.archived) {
    await coreList.execute(root.path, 'changes', baseOptions);
    return;
  }

  const storeId = isStoreSelectedRoot(root) ? root.storeId : undefined;
  const projectConfig = readProjectConfig(root.path);
  const activeChanges = (await getAvailableChanges(root.path, root.changesDir)).sort((a, b) =>
    a.localeCompare(b)
  );
  const blockerByChange = new Map<
    string,
    {
      pendingDecision?: PendingDecision;
      researchBlocker?: ResearchReverificationBlocker;
      next: string;
    }
  >();

  for (const changeName of activeChanges) {
    const changeDir = path.join(root.changesDir, changeName);
    const decisions = readChangeDecisions(changeDir);
    if (decisions?.pending) {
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
        blockerByChange.set(changeName, { pendingDecision, next });
      }
      continue;
    }
    const researchBlocker = resolveResearchReverificationBlocker({
      projectRoot: root.path,
      projectConfig,
      changeDir,
    });
    if (!researchBlocker) {
      continue;
    }
    const next = resolveNextStep({
      changeName,
      artifactStatuses: [],
      allArtifactsComplete: false,
      ...(storeId ? { storeId } : {}),
      researchBlocker,
    })?.sentence;
    if (next) {
      blockerByChange.set(changeName, { researchBlocker, next });
    }
  }

  const firstBlockerNext = blockerByChange.values().next().value?.next;
  if (blockerByChange.size === 0) {
    await coreList.execute(root.path, 'changes', baseOptions);
    return;
  }

  if (options.json) {
    const lines: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => {
      lines.push(args.map((arg) => String(arg)).join(' '));
    };
    try {
      await coreList.execute(root.path, 'changes', baseOptions);
    } finally {
      console.log = originalLog;
    }

    const payload = JSON.parse(lines.join('\n')) as {
      changes?: Array<Record<string, unknown>>;
      [key: string]: unknown;
    };
    if (Array.isArray(payload.changes)) {
      payload.changes = payload.changes.map((entry) => {
        const blocker = typeof entry.name === 'string' ? blockerByChange.get(entry.name) : undefined;
        if (!blocker) {
          return entry;
        }
        return {
          ...entry,
          ...(blocker.pendingDecision ? { pendingDecision: blocker.pendingDecision } : {}),
          ...(blocker.researchBlocker ? { researchBlocker: blocker.researchBlocker } : {}),
          next: blocker.next,
        };
      });
    }
    if (firstBlockerNext) {
      payload.next = firstBlockerNext;
    }
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  await coreList.execute(root.path, 'changes', baseOptions);
  if (firstBlockerNext) {
    console.log('');
    console.log(`Next: ${firstBlockerNext}`);
  }
}
