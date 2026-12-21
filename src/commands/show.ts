import * as fs from 'node:fs';
import path from 'node:path';
import { isInteractive } from '../utils/interactive.js';
import { getActiveChangeIds, getSpecIds } from '../utils/item-discovery.js';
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
import { SpecCommand } from './spec.js';
import { resolveChangeNextHint } from './decide.js';
import { nearestMatches } from '../utils/match.js';
import { changeArtifactFormat, mainSpecFormat, specFilenameFor } from '../utils/change-utils.js';

const getConfiguredSpecIds = (root: string) => getSpecIds(root, specFilenameFor(mainSpecFormat(root)));

type ItemType = 'change' | 'spec';

const CHANGE_FLAG_KEYS = new Set(['deltasOnly', 'requirementsOnly', 'diff']);
const SPEC_FLAG_KEYS = new Set(['requirements', 'scenarios', 'requirement']);

interface ShowExecuteOptions {
  json?: boolean;
  type?: string;
  noInteractive?: boolean;
  store?: string;
  storePath?: string;
  [k: string]: any;
}

export class ShowCommand {
  async execute(itemName?: string, options: ShowExecuteOptions = {}): Promise<void> {
    const root = await resolveRootForCommand(options, { json: options.json });
    if (!root) {
      return;
    }

    const interactive = isInteractive(options);
    const typeOverride = this.normalizeType(options.type);

    if (!itemName) {
      if (interactive) {
        const { select } = await import('@inquirer/prompts');
        const type = await select<ItemType>({
          message: 'What would you like to show?',
          choices: [
            { name: 'Change', value: 'change' as const },
            { name: 'Spec', value: 'spec' as const },
          ],
        });
        await this.runInteractiveByType(type, options, root);
        return;
      }
      this.printNonInteractiveHint(root);
      process.exitCode = 1;
      return;
    }

    await this.showDirect(itemName, { typeOverride, options, root });
  }

  private normalizeType(value?: string): ItemType | undefined {
    if (!value) return undefined;
    const v = value.toLowerCase();
    if (v === 'change' || v === 'spec') return v;
    return undefined;
  }

  private delegateOptions(root: ResolvedOpenSpecRoot, options: ShowExecuteOptions): ShowExecuteOptions & { rootOutput?: RootOutput } {
    return {
      ...options,
      ...(options.json ? { rootOutput: toRootOutput(root) } : {}),
    };
  }

  private async runInteractiveByType(
    type: ItemType,
    options: ShowExecuteOptions,
    root: ResolvedOpenSpecRoot
  ): Promise<void> {
    const { select } = await import('@inquirer/prompts');
    if (type === 'change') {
      const changes = await getActiveChangeIds(root.path);
      if (changes.length === 0) {
        console.error('No changes found.');
        process.exitCode = 1;
        return;
      }
      const picked = await select<string>({ message: 'Pick a change', choices: changes.map(id => ({ name: id, value: id })) });
      await this.showChange(picked, options, root);
      return;
    }

    const specs = await getConfiguredSpecIds(root.path);
    if (specs.length === 0) {
      console.error('No specs found.');
      process.exitCode = 1;
      return;
    }
    const picked = await select<string>({ message: 'Pick a spec', choices: specs.map(id => ({ name: id, value: id })) });
    const cmd = new SpecCommand(root.path);
    await cmd.show(picked, this.delegateOptions(root, options) as any);
  }

  private async showDirect(
    itemName: string,
    params: { typeOverride?: ItemType; options: ShowExecuteOptions; root: ResolvedOpenSpecRoot }
  ): Promise<void> {
    const root = params.root;
    // Optimize lookups when type is pre-specified
    let isChange = false;
    let isSpec = false;
    let changes: string[] = [];
    let specs: string[] = [];
    if (params.typeOverride === 'change') {
      changes = await getActiveChangeIds(root.path);
      isChange = changes.includes(itemName);
    } else if (params.typeOverride === 'spec') {
      specs = await getConfiguredSpecIds(root.path);
      isSpec = specs.includes(itemName);
    } else {
      [changes, specs] = await Promise.all([getActiveChangeIds(root.path), getConfiguredSpecIds(root.path)]);
      isChange = changes.includes(itemName);
      isSpec = specs.includes(itemName);
    }

    const resolvedType = params.typeOverride ?? (isChange ? 'change' : isSpec ? 'spec' : undefined);

    if (!resolvedType) {
      const suggestions = nearestMatches(itemName, [...changes, ...specs]);
      const message = suggestions.length
        ? `Unknown item '${itemName}'. Did you mean: ${suggestions.join(', ')}?`
        : `Unknown item '${itemName}'.`;
      if (params.options.json) {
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

    if (!params.typeOverride && isChange && isSpec) {
      if (params.options.json) {
        console.log(
          JSON.stringify(
            {
              status: [
                {
                  severity: 'error',
                  code: 'ambiguous_item',
                  message: `Ambiguous item '${itemName}' matches both a change and a spec.`,
                  fix: 'Pass --type change|spec.',
                },
              ],
            },
            null,
            2
          )
        );
        process.exitCode = 1;
        return;
      }
      console.error(`Ambiguous item '${itemName}' matches both a change and a spec.`);
      // The noun-form commands are cwd-based and cannot reach a selected store.
      if (isStoreSelectedRoot(root)) {
        console.error('Pass --type change|spec.');
      } else {
        console.error('Pass --type change|spec, or use: tspec change show / tspec spec show');
      }
      process.exitCode = 1;
      return;
    }

    this.warnIrrelevantFlags(resolvedType, params.options);
    if (resolvedType === 'change') {
      await this.showChange(itemName, params.options, root);
      return;
    }
    const cmd = new SpecCommand(root.path);
    await cmd.show(itemName, this.delegateOptions(root, params.options) as any);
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

    const { next } = resolveChangeNextHint(root.path, changeName, planningHome, storeId);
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
    console.error(`  ${withStoreFlag(root, 'tspec show <item>')}`);
    if (isStoreSelectedRoot(root)) {
      // The noun-form commands are cwd-based and cannot reach a selected store.
      console.error(`  ${withStoreFlag(root, 'tspec show <item> --type change')}`);
      console.error(`  ${withStoreFlag(root, 'tspec show <item> --type spec')}`);
    } else {
      console.error('  tspec change show');
      console.error('  tspec spec show');
    }
    console.error('Or run in an interactive terminal.');
  }

  private warnIrrelevantFlags(type: ItemType, options: { [k: string]: any }): boolean {
    const irrelevant: string[] = [];
    // --no-scenarios makes commander default `scenarios` to true, so its
    // presence alone does not mean the user passed it — only false does.
    const isUserProvided = (k: string) =>
      k === 'scenarios' ? options[k] === false : k in options;
    if (type === 'change') {
      for (const k of SPEC_FLAG_KEYS) if (isUserProvided(k)) irrelevant.push(k);
    } else {
      for (const k of CHANGE_FLAG_KEYS) if (isUserProvided(k)) irrelevant.push(k);
    }
    if (irrelevant.length > 0) {
      console.error(`Warning: Ignoring flags not applicable to ${type}: ${irrelevant.join(', ')}`);
      return true;
    }
    return false;
  }
}
