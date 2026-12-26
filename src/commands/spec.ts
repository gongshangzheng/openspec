import { existsSync, promises as fs, readFileSync } from 'node:fs';
import path, { join } from 'node:path';
import chalk from 'chalk';
import { MarkdownParser } from '../core/parsers/markdown-parser.js';
import { readOrgDelta, readOrgMainSpec } from '../core/parsers/org-structure.js';
import { foldRequirementName, parseDeltaSpec } from '../core/parsers/requirement-blocks.js';
import { changeArtifactFormat, mainSpecFormat, specFilenameFor } from '../utils/change-utils.js';
import type { Spec } from '../core/schemas/index.js';
import type { RootOutput } from '../core/root-selection.js';
import { isInteractive } from '../utils/interactive.js';
import { resolveRootForCommand, toRootOutput } from '../core/root-selection.js';
import { listSpecs, searchSpecs } from '../core/spec-query.js';
import { asStatus } from './shared-output.js';
import { getSpecIds } from '../utils/item-discovery.js';
import { assertDiscoveredSpecFile } from '../utils/spec-path-containment.js';
import { discoverSpecFiles } from '../utils/spec-discovery.js';
import { resolvePlanningDir } from '../core/project-dir.js';
import {
  buildRenameMap,
  diffRequirementBlock,
  extractRequirementBlock,
} from '../utils/requirement-diff.js';

function assertSpecPath(specsDir: string, specPath: string): void {
  const relativePath = path.relative(path.resolve(specsDir), path.resolve(specPath));
  if (
    relativePath === '..' ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error(`Path is outside the allowed directory: ${specPath}`);
  }

  assertDiscoveredSpecFile(specsDir, specPath);
}

export interface ShowOptions {
  json?: boolean;
  req?: string;
  noInteractive?: boolean;
  store?: string;
  rootOutput?: RootOutput;
}

function parseSpecFromFile(specsDir: string, specPath: string, specId: string, format: 'markdown' | 'org'): Spec {
  assertSpecPath(specsDir, specPath);
  const content = readFileSync(specPath, 'utf-8');
  return format === 'org' ? readOrgMainSpec(content, specId).spec : new MarkdownParser(content).parseSpec(specId);
}

function requirementName(requirement: Spec['requirements'][number], index: number): string {
  return requirement.name ?? `Requirement ${index + 1}`;
}

function selectRequirement(spec: Spec, name: string): { requirement: Spec['requirements'][number]; name: string } {
  const available = spec.requirements.map(requirementName);
  const index = spec.requirements.findIndex((requirement, i) => requirementName(requirement, i) === name);
  if (index < 0) {
    throw new Error(`Requirement '${name}' not found. Available requirements: ${available.join(', ')}`);
  }
  return { requirement: spec.requirements[index], name: available[index] };
}

function printRequirementText(name: string, requirement: Spec['requirements'][number]): void {
  console.log(`Requirement: ${name}`);
  console.log(requirement.text.trim());
  for (const scenario of requirement.scenarios) {
    console.log('');
    console.log(`Scenario: ${scenario.name ?? ''}`.trimEnd());
    console.log(scenario.rawText.trim());
  }
}

export class SpecCommand {
  private specsDir: string;
  private rootPath?: string;

  // rootPath is set only by root-aware callers (top-level `show`); the
  // deprecated noun-form commands stay cwd-based.
  constructor(rootPath?: string) {
    this.rootPath = rootPath;
    this.specsDir = rootPath ? join(rootPath, resolvePlanningDir(), 'specs') : join(resolvePlanningDir(), 'specs');
  }

  async show(specId?: string, options: ShowOptions = {}): Promise<void> {
    if (!specId) {
      const canPrompt = isInteractive(options);
      const root = this.rootPath ?? process.cwd();
      const specIds = await getSpecIds(root, specFilenameFor(mainSpecFormat(root)));
      if (canPrompt && specIds.length > 0) {
        const { select } = await import('@inquirer/prompts');
        specId = await select({
          message: 'Select a spec to show',
          choices: specIds.map(id => ({ name: id, value: id })),
        });
      } else {
        throw new Error('Missing required argument <spec-id>');
      }
    }

    const format = mainSpecFormat(this.rootPath ?? process.cwd());
    const filename = specFilenameFor(format);
    const specPath = join(this.specsDir, ...specId.split('/'), filename);
    assertSpecPath(this.specsDir, specPath);
    if (!existsSync(specPath)) {
      const displayPath = this.rootPath ? specPath : path.join(resolvePlanningDir(), 'specs', ...specId.split('/'), filename);
      throw new Error(`Spec '${specId}' not found at ${displayPath}`);
    }

    const parsed = parseSpecFromFile(this.specsDir, specPath, specId, format);
    const names = parsed.requirements.map(requirementName);
    const selected = options.req !== undefined ? selectRequirement(parsed, options.req) : undefined;

    if (options.json) {
      const output = selected
        ? {
            id: specId,
            title: parsed.name,
            requirementCount: 1,
            requirements: [{ ...selected.requirement, name: selected.name }],
            metadata: parsed.metadata ?? { version: '1.0.0', format: 'openspec' as const },
            ...(options.rootOutput ? { root: options.rootOutput } : {}),
          }
        : {
            id: specId,
            requirementCount: parsed.requirements.length,
            requirements: names,
            ...(options.rootOutput ? { root: options.rootOutput } : {}),
          };
      console.log(JSON.stringify(output, null, 2));
      return;
    }
    if (selected) {
      printRequirementText(selected.name, selected.requirement);
      return;
    }
    console.log(`Spec: ${specId}`);
    console.log(`Requirements (${names.length}):`);
    for (const name of names) {
      console.log(`  ${name}`);
    }
  }
}

export async function specShowCommand(
  specId: string | undefined,
  options: ShowOptions & { noInteractive?: boolean }
): Promise<void> {
  try {
    const root = await resolveRootForCommand(
      { store: options.store },
      {
        json: options.json,
        failurePayload: { status: [] },
      }
    );
    if (!root) return;
    const cmd = new SpecCommand(root.path);
    await cmd.show(specId, {
      ...options,
      ...(options.json ? { rootOutput: toRootOutput(root) } : {}),
    });
  } catch (error) {
    if (options.json) {
      console.log(JSON.stringify({ status: [asStatus(error, 'spec_error')] }, null, 2));
    } else {
      console.error(`Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
    process.exitCode = 1;
  }
}

export async function specListCommand(options: { json?: boolean; long?: boolean; store?: string } = {}): Promise<void> {
  try {
    const root = await resolveRootForCommand(
      { store: options.store },
      {
        json: options.json,
        failurePayload: { specs: [], root: null },
      }
    );
    if (!root) {
      return;
    }

    const specs = await listSpecs(root.specsDir);
    if (options.json) {
      console.log(JSON.stringify(specs, null, 2));
      return;
    }

    if (specs.length === 0) {
      console.log('No items found');
      return;
    }

    for (const spec of specs) {
      console.log(options.long ? `${spec.id}: ${spec.title} (${spec.specFile})` : `${spec.id}: ${spec.title}`);
    }
  } catch (error) {
    if (options.json) {
      console.log(JSON.stringify({ status: [asStatus(error, 'spec_error')] }, null, 2));
      process.exitCode = 1;
      return;
    }
    console.error(`Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    process.exitCode = 1;
  }
}

export async function specSearchCommand(query: string, options: { json?: boolean; store?: string } = {}): Promise<void> {
  try {
    const root = await resolveRootForCommand(
      { store: options.store },
      {
        json: options.json,
        failurePayload: { hits: [], root: null },
      }
    );
    if (!root) {
      return;
    }

    const hits = await searchSpecs(root.specsDir, query);
    if (options.json) {
      console.log(JSON.stringify(hits, null, 2));
      return;
    }

    if (hits.length === 0) {
      console.log('No matches found');
      return;
    }

    for (const hit of hits) {
      console.log(`${hit.id} ${hit.specFile}:${hit.line}: ${hit.excerpt}`);
    }
  } catch (error) {
    if (options.json) {
      console.log(JSON.stringify({ status: [asStatus(error, 'spec_error')] }, null, 2));
      process.exitCode = 1;
      return;
    }
    console.error(`Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    process.exitCode = 1;
  }
}

export interface SpecDiffEntry {
  operation: 'ADDED' | 'REMOVED' | 'RENAMED' | 'MODIFIED';
  requirementName: string;
  raw?: string;
  diff?: string;
  rename?: { from: string; to: string };
  warning?: string;
}

export interface SpecDiffOptions {
  change: string;
  json?: boolean;
  store?: string;
}

function isVisibleChangeSlug(slug: string): boolean {
  return (
    slug.length > 0 &&
    slug !== '.' &&
    slug !== '..' &&
    slug !== 'archive' &&
    !slug.startsWith('.') &&
    !slug.includes('/') &&
    !slug.includes('\\')
  );
}

function isVisibleCapabilityId(capability: string): boolean {
  if (!capability || capability.includes('\\')) return false;
  const segments = capability.split('/');
  return segments.every(
    (segment) => segment.length > 0 && segment !== '.' && segment !== '..' && !segment.startsWith('.')
  );
}

function foldOrgRequirementName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function findOrgRequirement(content: string, capability: string, name: string) {
  const { blocks } = readOrgMainSpec(content, capability);
  const exact = blocks.find((block) => block.name === name);
  if (exact) return { ...exact, exact: true };
  const foldedTarget = foldOrgRequirementName(name);
  const similar = blocks.find((block) => foldOrgRequirementName(block.name) === foldedTarget);
  return similar ? { ...similar, exact: false } : null;
}

async function collectCapabilitySpecDiff(
  rootPath: string,
  changesDir: string,
  specsDir: string,
  capability: string,
  changeSlug: string
): Promise<SpecDiffEntry[]> {
  const unavailableChange = () => new Error(`Change '${changeSlug}' is unavailable in this planning root.`);
  const unavailableCapability = () => new Error(`Capability '${capability}' is unavailable in change '${changeSlug}'.`);

  if (!isVisibleChangeSlug(changeSlug)) {
    throw unavailableChange();
  }
  const changeDir = path.join(changesDir, changeSlug);
  if (path.dirname(path.resolve(changeDir)) !== path.resolve(changesDir)) {
    throw unavailableChange();
  }
  const changeStat = await fs.stat(changeDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
    throw error;
  });
  if (!changeStat?.isDirectory()) {
    throw unavailableChange();
  }

  if (!isVisibleCapabilityId(capability)) {
    throw unavailableCapability();
  }
  const format = changeArtifactFormat(rootPath, changeDir);
  const mainFormat = mainSpecFormat(rootPath);
  const deltaFilename = specFilenameFor(format);
  const mainFilename = specFilenameFor(mainFormat);
  const org = format === 'org';
  const fold = org ? foldOrgRequirementName : foldRequirementName;

  const discovered = await discoverSpecFiles(path.join(changeDir, 'specs'), deltaFilename);
  const deltaEntry = discovered.find((spec) => spec.id === capability);
  if (!deltaEntry) {
    throw unavailableCapability();
  }

  const deltaContent = await fs.readFile(deltaEntry.specFile, 'utf-8');
  const mainSpecPath = path.join(specsDir, ...capability.split('/'), mainFilename);
  let mainContent: string | null = null;
  try {
    assertDiscoveredSpecFile(specsDir, mainSpecPath);
    mainContent = await fs.readFile(mainSpecPath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
  }

  const plan = org ? readOrgDelta(deltaContent) : parseDeltaSpec(deltaContent);
  const renameMap = buildRenameMap(plan.renamed);
  const entries: SpecDiffEntry[] = [];

  for (const block of plan.added) {
    entries.push({ operation: 'ADDED', requirementName: block.name, raw: block.raw });
  }

  const removedBlocks = new Map(
    plan.removedBlocks.map((block) => [fold(block.name), block.raw])
  );
  for (const name of plan.removed) {
    entries.push({
      operation: 'REMOVED',
      requirementName: name,
      raw: removedBlocks.get(fold(name)) ?? `${org ? '**' : '###'} Requirement: ${name}`,
    });
  }

  for (const rename of plan.renamed) {
    entries.push({ operation: 'RENAMED', requirementName: rename.to, rename });
  }

  for (const block of plan.modified) {
    const entry: SpecDiffEntry = {
      operation: 'MODIFIED',
      requirementName: block.name,
      raw: block.raw,
    };
    const lookupName = renameMap.get(foldRequirementName(block.name)) ?? block.name;
    const match = mainContent && mainFormat === 'org'
      ? findOrgRequirement(mainContent, capability, lookupName)
      : mainContent ? extractRequirementBlock(mainContent, lookupName) : null;

    if (match) {
      entry.diff = diffRequirementBlock(match.raw, block.raw, `${capability}/${block.name}`);
      if (!match.exact) {
        entry.warning =
          `Header differs from the main spec's "${match.name}" only in case or spacing; ` +
          `archive matches names exactly, so reconcile them before archiving`;
      }
    } else if (mainContent) {
      entry.warning = `No matching main requirement found for "${lookupName}" in ${capability}`;
    } else {
      entry.warning =
        `No main spec at ${path.join(resolvePlanningDir(), 'specs', ...capability.split('/'), mainFilename)}, ` +
        `so MODIFIED requirement "${block.name}" has nothing to diff against`;
    }
    entries.push(entry);
  }

  return entries;
}

function printSpecDiffText(capability: string, changeSlug: string, entries: SpecDiffEntry[]): void {
  console.log(`Spec Diff: ${capability} (change: ${changeSlug})`);
  if (entries.length === 0) {
    console.log('No requirement changes.');
    return;
  }
  console.log();
  for (const entry of entries) {
    switch (entry.operation) {
      case 'ADDED':
        console.log(chalk.green.bold(`ADDED: ${entry.requirementName}`));
        for (const line of (entry.raw ?? '').split('\n')) {
          console.log(chalk.green(`  ${line}`));
        }
        console.log();
        break;
      case 'REMOVED':
        console.log(chalk.red.bold(`REMOVED: ${entry.requirementName}`));
        for (const line of (entry.raw ?? '').split('\n')) {
          console.log(chalk.red(`  ${line}`));
        }
        console.log();
        break;
      case 'RENAMED':
        console.log(chalk.cyan.bold(`RENAMED: ${entry.rename?.from} → ${entry.rename?.to}`));
        console.log();
        break;
      case 'MODIFIED':
        console.log(chalk.yellow.bold(`MODIFIED: ${entry.requirementName}`));
        if (entry.warning) {
          console.log(chalk.yellow(`  Warning: ${entry.warning}`));
        }
        if (entry.diff === undefined) {
          for (const line of (entry.raw ?? '').split('\n')) {
            console.log(`  ${line}`);
          }
        } else if (entry.diff === '') {
          console.log(chalk.dim('  (no textual changes)'));
        } else {
          for (const line of entry.diff.split('\n')) {
            if (line.startsWith('+')) {
              console.log(chalk.green(`  ${line}`));
            } else if (line.startsWith('-')) {
              console.log(chalk.red(`  ${line}`));
            } else {
              console.log(`  ${line}`);
            }
          }
        }
        console.log();
        break;
    }
  }
}

export async function specDiffCommand(capability: string, options: SpecDiffOptions): Promise<void> {
  try {
    const root = await resolveRootForCommand(
      { store: options.store },
      {
        json: options.json,
        failurePayload: { capability, change: options.change, changes: [], root: null },
      }
    );
    if (!root) {
      return;
    }

    const changes = await collectCapabilitySpecDiff(
      root.path,
      root.changesDir,
      root.specsDir,
      capability,
      options.change
    );
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            capability,
            change: options.change,
            changes,
            root: toRootOutput(root),
          },
          null,
          2
        )
      );
      return;
    }
    printSpecDiffText(capability, options.change, changes);
  } catch (error) {
    if (options.json) {
      console.log(JSON.stringify({ status: [asStatus(error, 'spec_error')] }, null, 2));
    } else {
      console.error(`Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
    process.exitCode = 1;
  }
}
