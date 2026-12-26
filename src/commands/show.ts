import * as fs from 'node:fs';
import path from 'node:path';
import { isInteractive } from '../utils/interactive.js';
import { getActiveChangeIds } from '../utils/item-discovery.js';
import {
  resolveRootForCommand,
  toPlanningHome,
  toRootOutput,
  withStoreFlag,
  type ResolvedOpenSpecRoot,
  type RootOutput,
  isStoreSelectedRoot,
} from '../core/root-selection.js';
import { readChangeDecisions } from '../core/change-decisions.js';
import { resolveNextStep, type PendingDecision } from '../core/change-status-policy.js';
import { getChangeDir } from '../core/planning-home.js';
import { ChangeCommand } from './change.js';
import { resolveChangeNextHint } from './decide.js';
import { nearestMatches } from '../utils/match.js';
import { changeArtifactFormat } from '../utils/change-utils.js';

interface ShowExecuteOptions {
  json?: boolean;
  section?: string;
  noInteractive?: boolean;
  store?: string;
  [k: string]: any;
}

export class ShowCommand {
  async execute(changeName?: string, options: ShowExecuteOptions = {}): Promise<void> {
    const root = await resolveRootForCommand(options, { json: options.json });
    if (!root) {
      return;
    }

    if (!changeName) {
      const changes = await getActiveChangeIds(root.path);
      if (isInteractive(options) && changes.length > 0) {
        const { select } = await import('@inquirer/prompts');
        changeName = await select<string>({
          message: 'Pick a change',
          choices: changes.map(id => ({ name: id, value: id })),
        });
      } else {
        this.printNonInteractiveHint(root);
        process.exitCode = 1;
        return;
      }
    }

    const changes = await getActiveChangeIds(root.path);
    if (!changes.includes(changeName)) {
      const suggestions = nearestMatches(changeName, changes);
      const message = suggestions.length
        ? `Unknown item '${changeName}'. Did you mean: ${suggestions.join(', ')}?`
        : `Unknown item '${changeName}'.`;
      if (options.json) {
        console.log(
          JSON.stringify(
            { status: [{ severity: 'error', code: 'unknown_item', message }] },
            null,
            2
          )
        );
      } else {
        console.error(message);
      }
      process.exitCode = 1;
      return;
    }

    await this.showChange(changeName, options, root);
  }

  private delegateOptions(root: ResolvedOpenSpecRoot, options: ShowExecuteOptions): ShowExecuteOptions & { rootOutput?: RootOutput } {
    return {
      ...options,
      ...(options.json ? { rootOutput: toRootOutput(root) } : {}),
    };
  }

  private async showChange(
    changeName: string,
    options: ShowExecuteOptions,
    root: ResolvedOpenSpecRoot
  ): Promise<void> {
    const planningHome = toPlanningHome(root);
    const storeId = isStoreSelectedRoot(root) ? root.storeId : undefined;
    const changeDir = getChangeDir(planningHome, changeName);
    const decisions = readChangeDecisions(changeDir);
    const pendingDecision: PendingDecision | undefined = decisions?.pending
      ? { question: decisions.pending.question, options: decisions.pending.options }
      : undefined;
    const format = changeArtifactFormat(root.path, changeDir);
    const proposalPath = path.join(changeDir, format === 'org' ? 'proposal.org' : 'proposal.md');
    const hasProposal = fs.existsSync(proposalPath);

    if (pendingDecision && !hasProposal) {
      const next = resolveNextStep({
        changeName,
        artifactStatuses: [],
        allArtifactsComplete: false,
        ...(storeId ? { storeId } : {}),
        pendingDecision,
      })?.sentence;
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              id: changeName,
              suspended: true,
              pendingDecision,
              ...(next ? { next } : {}),
              root: toRootOutput(root),
            },
            null,
            2
          )
        );
        return;
      }
      console.log(`Change "${changeName}" is suspended (resume_state: ${decisions!.pending!.resume_state}).`);
      console.log(`Question: ${pendingDecision.question}`);
      if (next) {
        console.log(`Next: ${next}`);
      }
      return;
    }

    const cmd = new ChangeCommand(root.path);
    const delegated = this.delegateOptions(root, options);
    if (!hasProposal) {
      await cmd.show(changeName, delegated as any);
      return;
    }

    const { next, researchBlocker } = resolveChangeNextHint(
      root.path,
      changeName,
      planningHome,
      storeId
    );
    if (options.json) {
      const lines: string[] = [];
      const originalLog = console.log;
      console.log = (...args: unknown[]) => {
        lines.push(args.map((arg) => String(arg)).join(' '));
      };
      try {
        await cmd.show(changeName, delegated as any);
      } finally {
        console.log = originalLog;
      }
      const payload = JSON.parse(lines.join('\n')) as Record<string, unknown>;
      if (pendingDecision) {
        payload.pendingDecision = pendingDecision;
      }
      if (researchBlocker) {
        payload.researchBlocker = researchBlocker;
      }
      if (next) {
        payload.next = next;
      }
      console.log(JSON.stringify(payload, null, 2));
      return;
    }

    await cmd.show(changeName, delegated as any);
    if (next) {
      console.log('');
      console.log(`Next: ${next}`);
    }
  }

  private printNonInteractiveHint(root: ResolvedOpenSpecRoot): void {
    console.error('Nothing to show. Try one of:');
    console.error(`  ${withStoreFlag(root, 'tspec change show <name>')}`);
    console.error('Or run in an interactive terminal.');
  }
}
