import { promises as fs } from 'fs';
import path from 'path';
import chalk from 'chalk';
import { JsonConverter } from '../core/converters/json-converter.js';
import { ChangeParser } from '../core/parsers/change-parser.js';
import { Change, Delta } from '../core/schemas/index.js';
import type { RootOutput } from '../core/root-selection.js';
import { isInteractive } from '../utils/interactive.js';
import { getActiveChangeIds } from '../utils/item-discovery.js';
import { resolvePlanningDir } from '../core/project-dir.js';
import {
  describeNestedChange,
  findNestedChangesIn,
} from '../utils/nested-change.js';
import { FileSystemUtils } from '../utils/file-system.js';
import { assertDiscoveredSpecFile } from '../utils/spec-path-containment.js';
import { discoverSpecFiles } from '../utils/spec-discovery.js';
import { changeArtifactFormat, mainSpecFormat, specFilenameFor } from '../utils/change-utils.js';
import { readOrgDelta, readOrgMainSpec } from '../core/parsers/org-structure.js';
import {
  foldRequirementName,
  parseDeltaSpec,
} from '../core/parsers/requirement-blocks.js';
import {
  extractRequirementBlock,
  diffRequirementBlock,
  buildRenameMap,
} from '../utils/requirement-diff.js';

/**
 * A change is a directory directly under changes/. Rejecting anything else up
 * front keeps a traversing name (`../..`) from reading a proposal outside the
 * changes directory, and keeps the missing-proposal message honest.
 */
function isChangeDirectoryName(changesPath: string, changeDir: string): boolean {
  return path.dirname(path.resolve(changeDir)) === path.resolve(changesPath);
}

function proposalHeadings(content: string, format: 'markdown' | 'org'): string[] {
  const headings: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    const match = format === 'org'
      ? /^\*+[ \t]+(.+?)\s*$/.exec(line)
      : /^#{1,6}[ \t]+(.+?)\s*#*\s*$/.exec(line);
    if (!match) continue;
    const title = match[1].trim();
    if (!title || title.toLowerCase() === 'proposal') continue;
    headings.push(title);
  }
  return headings;
}

function proposalSummary(content: string, format: 'markdown' | 'org'): string {
  const lines = content.split(/\r?\n/);
  const headingPattern = format === 'org' ? /^\*+[ \t]+(.+?)\s*$/ : /^#{1,6}[ \t]+(.+?)\s*#*\s*$/;
  let inWhy = false;
  for (const line of lines) {
    const heading = headingPattern.exec(line);
    if (heading) {
      const title = heading[1].trim().toLowerCase();
      if (title === 'why') {
        inWhy = true;
        continue;
      }
      if (inWhy) break;
      continue;
    }
    if (!inWhy) continue;
    const text = line.trim().replace(/^[-*+]\s+/, '');
    if (!text || text.startsWith(':') || text.startsWith('#+')) continue;
    return text.length > 80 ? `${text.slice(0, 77)}...` : text;
  }
  return '';
}

interface ProposalSection {
  name: string;
  body: string;
}

function selectProposalSection(content: string, format: 'markdown' | 'org', name: string): ProposalSection {
  const lines = content.split(/\r?\n/);
  const headingPattern = format === 'org' ? /^\*+[ \t]+(.+?)\s*$/ : /^#{1,6}[ \t]+(.+?)\s*#*\s*$/;
  const available: string[] = [];
  let start = -1;
  let level = 0;
  for (let index = 0; index < lines.length; index++) {
    const match = headingPattern.exec(lines[index]);
    if (!match) continue;
    const title = match[1].trim();
    if (!title || title.toLowerCase() === 'proposal') continue;
    available.push(title);
    if (title !== name) continue;
    start = index + 1;
    level = format === 'org' ? match[0].match(/^\*+/)?.[0].length ?? 1 : match[0].match(/^#+/)?.[0].length ?? 1;
    break;
  }
  if (start < 0) {
    throw new Error(`Section '${name}' not found. Available sections: ${available.join(', ')}`);
  }
  const body: string[] = [];
  for (let index = start; index < lines.length; index++) {
    const match = headingPattern.exec(lines[index]);
    if (match) {
      const title = match[1].trim();
      if (!title || title.toLowerCase() === 'proposal') continue;
      const nextLevel = format === 'org' ? match[0].match(/^\*+/)?.[0].length ?? 1 : match[0].match(/^#+/)?.[0].length ?? 1;
      if (nextLevel <= level) break;
    }
    body.push(lines[index]);
  }
  return { name, body: body.join('\n').trim() };
}

/** One requirement of one delta spec, paired with its main-spec counterpart. */
interface RequirementDiff {
  capability: string;
  operation: 'ADDED' | 'REMOVED' | 'RENAMED' | 'MODIFIED';
  requirementName: string;
  raw: string;
  diff?: string;
  rename?: { from: string; to: string };
  warning?: string;
}

/** A JSON delta carrying the extra fields `--diff` adds to MODIFIED entries. */
type DeltaWithDiff = Delta & { diff?: string; warning?: string };

export class ChangeCommand {
  private converter: JsonConverter;
  private rootPath?: string;

  // rootPath is set only by root-aware callers (top-level `show`); the
  // deprecated noun-form commands stay cwd-based.
  constructor(rootPath?: string) {
    this.converter = new JsonConverter();
    this.rootPath = rootPath;
  }

  private getChangesPath(): string {
    return path.join(this.rootPath ?? process.cwd(), resolvePlanningDir(), 'changes');
  }

  // Main specs resolve against the same root as changes, so `--diff` reads the
  // selected store's specs rather than whatever sits under the cwd.
  private getSpecsPath(): string {
    return path.join(this.rootPath ?? process.cwd(), resolvePlanningDir(), 'specs');
  }

  /**
   * Show a change proposal.
   * - Text mode: raw markdown passthrough (no filters)
   * - JSON mode: minimal object with deltas
   * - --diff: per-requirement diffs of the delta specs against the main specs,
   *   appended in text mode and attached to MODIFIED deltas in JSON mode
   */
  async show(changeName?: string, options?: { json?: boolean; diff?: boolean; section?: string; noInteractive?: boolean; rootOutput?: RootOutput }): Promise<void> {
    const changesPath = this.getChangesPath();

    if (!changeName) {
      const canPrompt = isInteractive(options);
      // Offer exactly the changes `show <name>` can resolve.
      const changes = await getActiveChangeIds(this.rootPath ?? process.cwd());
      if (canPrompt && changes.length > 0) {
        const { select } = await import('@inquirer/prompts');
        const selected = await select({
          message: 'Select a change to show',
          choices: changes.map(id => ({ name: id, value: id })),
        });
        changeName = selected;
      } else {
        if (changes.length === 0) {
          console.error('No change specified. No active changes found.');
        } else {
          console.error(`No change specified. Available IDs: ${changes.join(', ')}`);
        }
        console.error('Hint: use "tspec change list" to view available changes.');
        process.exitCode = 1;
        return;
      }
    }

    const changeDir = path.join(changesPath, changeName);
    if (!isChangeDirectoryName(changesPath, changeDir)) {
      throw new Error(`Change "${changeName}" not found at ${path.join(changeDir, 'proposal.md')}`);
    }
    const stat = await fs.stat(changeDir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      return undefined;
    });
    if (!stat?.isDirectory()) throw new Error(`Change "${changeName}" not found at ${path.join(changeDir, 'proposal.md')}`);
    const format = changeArtifactFormat(this.rootPath ?? process.cwd(), changeDir);
    const proposalFilename = format === 'org' ? 'proposal.org' : 'proposal.md';
    const proposalPath = path.join(changeDir, proposalFilename);

    try {
      await fs.access(proposalPath);
    } catch {
      // A change can exist without a proposal: `tspec change new` scaffolds
      // only .tspec.yaml, and a custom schema need not define a proposal
      // artifact. Say which of the two cases this is instead of reporting a
      // change that does exist as missing. A stray file under changes/ is not a
      // change, and naming it one would point the user at a `status --change`
      // call that cannot work.
      // Namespace folders have no proposal of their own (#1846).
      const nested = await findNestedChangesIn(changesPath, changeName);
      if (nested) throw new Error(describeNestedChange(nested));
      throw new Error(
        `Change "${changeName}" has no ${proposalFilename} yet. ` +
          `Run "tspec status --change ${changeName}" to see which artifact comes next.`
      );
    }
    FileSystemUtils.assertPathWithin(path.dirname(proposalPath), proposalPath);

    FileSystemUtils.assertPathWithin(changeDir, proposalPath);
    const content = await fs.readFile(proposalPath, 'utf-8');
    const title = this.extractTitle(content, changeName, format);
    const summary = proposalSummary(content, format);
    const sections = proposalHeadings(content, format);
    const selectedSection = options?.section === undefined
      ? undefined
      : selectProposalSection(content, format, options.section);

    if (options?.json) {
      const parsed: Change = format === 'org'
        ? await new ChangeParser(content, changeDir, format).parseChangeWithDeltas(changeName)
        : JSON.parse(await this.converter.convertChangeToJson(proposalPath));
      const id = parsed.name;
      const deltas = parsed.deltas || [];
      if (selectedSection) {
        console.log(
          JSON.stringify(
            {
              id,
              title,
              summary,
              sections,
              section: selectedSection,
              deltaCount: deltas.length,
              ...(options.rootOutput ? { root: options.rootOutput } : {}),
            },
            null,
            2
          )
        );
        return;
      }

      if (options.diff) {
        await this.enrichDeltasWithDiffs(deltas, changeName, changesPath);
      }
      const output = options.diff
        ? { id, title, summary, sections, deltaCount: deltas.length, deltas, ...(options.rootOutput ? { root: options.rootOutput } : {}) }
        : { id, title, summary, sections, deltaCount: deltas.length, ...(options.rootOutput ? { root: options.rootOutput } : {}) };
      console.log(JSON.stringify(output, null, 2));
      return;
    }

    console.log(`Change: ${changeName}`);
    console.log(`Title: ${title}`);
    if (summary) console.log(`Summary: ${summary}`);
    console.log('Sections:');
    for (const heading of sections) {
      console.log(`  - ${heading}`);
    }
    if (selectedSection) {
      console.log('');
      console.log(`Section: ${selectedSection.name}`);
      console.log(selectedSection.body);
    }

    if (options?.diff) {
      await this.showSpecDiffs(changeName, changesPath);
    }
  }

  /**
   * Read every delta spec under the change and pair each requirement with its
   * counterpart in the main spec. Text mode and JSON mode both render from this
   * one pass, so the two surfaces cannot drift apart.
   */
  private async collectSpecDiffs(
    changeName: string,
    changesPath: string
  ): Promise<{ capabilities: string[]; results: RequirementDiff[] }> {
    const changeDir = path.join(changesPath, changeName);
    const specsDir = path.join(changeDir, 'specs');
    const mainSpecsDir = this.getSpecsPath();
    const root = this.rootPath ?? process.cwd();
    const format = changeArtifactFormat(root, changeDir);
    const mainFormat = mainSpecFormat(root);
    const specFilename = specFilenameFor(format);
    const mainFilename = specFilenameFor(mainFormat);
    const org = format === 'org';
    const fold = org ? (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ') : foldRequirementName;

    // Same discovery ChangeParser uses, so a nested capability (specs/<area>/<id>)
    // is diffed rather than silently skipped, and the ids here match the `spec`
    // field of the JSON deltas.
    const discovered = await discoverSpecFiles(specsDir, specFilename);

    const capabilities = discovered.map(spec => spec.id);
    const results: RequirementDiff[] = [];

    for (const { id: capability, specFile: deltaSpecPath } of discovered) {
      const deltaContent = await fs.readFile(deltaSpecPath, 'utf-8');

      const mainSpecPath = path.join(mainSpecsDir, ...capability.split('/'), mainFilename);
      let mainContent: string | null = null;
      try {
        assertDiscoveredSpecFile(mainSpecsDir, mainSpecPath);
        mainContent = await fs.readFile(mainSpecPath, 'utf-8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
        // No main spec on disk. For ADDED requirements that is the ordinary new
        // capability case; MODIFIED requirements are handled as a mismatch below.
      }

      const plan = org ? readOrgDelta(deltaContent) : parseDeltaSpec(deltaContent);
      const renameMap = org ? new Map(plan.renamed.map(({ from, to }) => [fold(to), from])) : buildRenameMap(plan.renamed);

      for (const block of plan.added) {
        results.push({ capability, operation: 'ADDED', requirementName: block.name, raw: block.raw });
      }

      // Prefer the authored REMOVED block so its Reason/Migration text reaches
      // the reader; the bullet-list form carries a name and nothing else.
      const removedBlocks = new Map(
        plan.removedBlocks.map(block => [fold(block.name), block.raw])
      );
      for (const name of plan.removed) {
        const raw = removedBlocks.get(fold(name));
        results.push({
          capability,
          operation: 'REMOVED',
          requirementName: name,
          raw: raw ?? `${org ? '**' : '###'} Requirement: ${name}`,
        });
      }

      for (const rename of plan.renamed) {
        results.push({ capability, operation: 'RENAMED', requirementName: rename.to, raw: '', rename });
      }

      for (const block of plan.modified) {
        const entry: RequirementDiff = {
          capability,
          operation: 'MODIFIED',
          requirementName: block.name,
          raw: block.raw,
        };

        // A requirement renamed and modified in the same delta still lives in
        // the main spec under its old name, so look it up there.
        const oldName = renameMap.get(fold(block.name));
        const lookupName = oldName ?? block.name;

        const match = mainContent && mainFormat === 'org'
          ? this.findOrgRequirement(mainContent, capability, lookupName)
          : mainContent ? extractRequirementBlock(mainContent, lookupName) : null;
        if (match) {
          entry.diff = diffRequirementBlock(match.raw, block.raw, `${capability}/${block.name}`);
          if (!match.exact) {
            // Archive matches requirement names exactly, so a header that
            // differs only in case or spacing will not merge. Show the diff the
            // author meant, and name the mismatch while it is still cheap to fix.
            entry.warning =
              `Header differs from the main spec's "${match.name}" only in case or spacing; ` +
              `archive matches names exactly, so reconcile them before archiving`;
          }
        } else if (mainContent) {
          entry.warning = `No matching main requirement found for "${lookupName}" in ${capability}`;
        } else {
          // A MODIFIED requirement names a block that should already exist, so a
          // missing main spec is an authoring error, not a new capability.
          // Rendering it as all-additions would hide what archive will reject.
          entry.warning =
            `No main spec at ${resolvePlanningDir()}/specs/${capability}/${mainFilename}, ` +
            `so MODIFIED requirement "${block.name}" has nothing to diff against`;
        }

        results.push(entry);
      }
    }

    return { capabilities, results };
  }

  private findOrgRequirement(content: string, capability: string, name: string) {
    const { blocks } = readOrgMainSpec(content, capability);
    const exact = blocks.find((block) => block.name === name);
    if (exact) return { ...exact, exact: true };
    const fold = (value: string) => value.toLowerCase().replace(/\s+/g, ' ');
    const similar = blocks.find((block) => fold(block.name) === fold(name));
    return similar ? { ...similar, exact: false } : null;
  }

  /**
   * Attach `diff` (or `warning`) to every MODIFIED delta in the JSON payload.
   * Mutates the deltas array in place.
   *
   * The parsed Delta objects carry the requirement body in `description`, not
   * the header name, so they are matched to parsed blocks by capability and
   * source order: ChangeParser emits one Delta per MODIFIED block in that order.
   */
  private async enrichDeltasWithDiffs(deltas: Delta[], changeName: string, changesPath: string): Promise<void> {
    const modifiedDeltasBySpec = new Map<string, Delta[]>();
    for (const delta of deltas) {
      if (!delta.spec || delta.operation !== 'MODIFIED') continue;
      const list = modifiedDeltasBySpec.get(delta.spec) ?? [];
      list.push(delta);
      modifiedDeltasBySpec.set(delta.spec, list);
    }
    if (modifiedDeltasBySpec.size === 0) return;

    const { results } = await this.collectSpecDiffs(changeName, changesPath);
    const modifiedEntriesBySpec = new Map<string, RequirementDiff[]>();
    for (const entry of results) {
      if (entry.operation !== 'MODIFIED') continue;
      const list = modifiedEntriesBySpec.get(entry.capability) ?? [];
      list.push(entry);
      modifiedEntriesBySpec.set(entry.capability, list);
    }

    for (const [capability, modifiedDeltas] of modifiedDeltasBySpec) {
      const entries = modifiedEntriesBySpec.get(capability) ?? [];
      for (let i = 0; i < modifiedDeltas.length && i < entries.length; i++) {
        const entry = entries[i];
        if (entry.diff !== undefined) {
          (modifiedDeltas[i] as DeltaWithDiff).diff = entry.diff;
        }
        if (entry.warning !== undefined) {
          (modifiedDeltas[i] as DeltaWithDiff).warning = entry.warning;
        }
      }
    }
  }

  /**
   * Text mode: per-requirement diffs of the delta specs against the main specs.
   */
  private async showSpecDiffs(changeName: string, changesPath: string): Promise<void> {
    const { capabilities, results } = await this.collectSpecDiffs(changeName, changesPath);

    console.log();
    if (capabilities.length === 0 || results.length === 0) {
      // Not an error: a change can be proposal-only. Saying so beats printing a
      // heading with nothing under it.
      console.log(`No delta specs to diff for change "${changeName}".`);
      return;
    }

    console.log(chalk.bold('Specifications Changed (diffs)'));
    console.log();
    this.printDiffText(results);
  }

  private printDiffText(results: RequirementDiff[]): void {
    let currentCap = '';

    for (const r of results) {
      if (r.capability !== currentCap) {
        if (currentCap) console.log();
        currentCap = r.capability;
        console.log(chalk.bold.underline(currentCap));
        console.log();
      }

      switch (r.operation) {
        case 'ADDED':
          console.log(chalk.green.bold(`  ADDED: ${r.requirementName}`));
          for (const line of r.raw.split('\n')) {
            console.log(chalk.green(`    ${line}`));
          }
          console.log();
          break;

        case 'REMOVED':
          console.log(chalk.red.bold(`  REMOVED: ${r.requirementName}`));
          for (const line of r.raw.split('\n')) {
            console.log(chalk.red(`    ${line}`));
          }
          console.log();
          break;

        case 'RENAMED':
          console.log(chalk.cyan.bold(`  RENAMED: ${r.rename?.from} → ${r.rename?.to}`));
          console.log();
          break;

        case 'MODIFIED':
          console.log(chalk.yellow.bold(`  MODIFIED: ${r.requirementName}`));
          if (r.warning) {
            console.log(chalk.yellow(`    ⚠ ${r.warning}`));
          }
          // A near-miss header carries both: the warning about the mismatch and
          // the diff against the block it almost matched.
          if (r.diff === undefined) {
            for (const line of r.raw.split('\n')) {
              console.log(`    ${line}`);
            }
          } else if (r.diff === '') {
            console.log(chalk.dim('    (no textual changes)'));
          } else {
            for (const line of r.diff.split('\n')) {
              if (line.startsWith('+')) {
                console.log(chalk.green(`    ${line}`));
              } else if (line.startsWith('-')) {
                console.log(chalk.red(`    ${line}`));
              } else {
                console.log(`    ${line}`);
              }
            }
          }
          console.log();
          break;
      }
    }
  }

  private extractTitle(content: string, changeName: string, format: 'markdown' | 'org'): string {
    const match = content.match(format === 'org' ? /^#\+TITLE:[ \t]*(.+)$/im : /^#\s+(?:Change:\s+)?(.+)$/im);
    const title = match?.[1].trim();
    // The packaged template opens every proposal with a bare `# Proposal`,
    // which names the document rather than the change.
    return title && title.toLowerCase() !== 'proposal' ? title : changeName;
  }
}
