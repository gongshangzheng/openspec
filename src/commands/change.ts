import { promises as fs } from 'fs';
import path from 'path';
import { JsonConverter } from '../core/converters/json-converter.js';
import { ChangeParser } from '../core/parsers/change-parser.js';
import { Change } from '../core/schemas/index.js';
import type { RootOutput } from '../core/root-selection.js';
import { isInteractive } from '../utils/interactive.js';
import { getActiveChangeIds } from '../utils/item-discovery.js';
import { resolvePlanningDir } from '../core/project-dir.js';
import {
  describeNestedChange,
  findNestedChangesIn,
} from '../utils/nested-change.js';
import { FileSystemUtils } from '../utils/file-system.js';
import { changeArtifactFormat } from '../utils/change-utils.js';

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

  /**
   * Show a change proposal.
   * - Text mode: summary and section headings, or one named section via --section
   * - JSON mode: minimal object with section headings and deltaCount
   */
  async show(changeName?: string, options?: { json?: boolean; section?: string; noInteractive?: boolean; rootOutput?: RootOutput }): Promise<void> {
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

      const output = {
        id,
        title,
        summary,
        sections,
        deltaCount: deltas.length,
        ...(options.rootOutput ? { root: options.rootOutput } : {}),
      };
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
  }

  private extractTitle(content: string, changeName: string, format: 'markdown' | 'org'): string {
    const match = content.match(format === 'org' ? /^#\+TITLE:[ \t]*(.+)$/im : /^#\s+(?:Change:\s+)?(.+)$/im);
    const title = match?.[1].trim();
    // The packaged template opens every proposal with a bare `# Proposal`,
    // which names the document rather than the change.
    return title && title.toLowerCase() !== 'proposal' ? title : changeName;
  }
}
