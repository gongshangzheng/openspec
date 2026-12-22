import { existsSync, readFileSync } from 'fs';
import path, { join } from 'path';
import { MarkdownParser } from '../core/parsers/markdown-parser.js';
import { readOrgMainSpec } from '../core/parsers/org-structure.js';
import { mainSpecFormat, specFilenameFor } from '../utils/change-utils.js';
import type { Spec } from '../core/schemas/index.js';
import type { RootOutput } from '../core/root-selection.js';
import { isInteractive } from '../utils/interactive.js';
import { resolveRootForCommand, toRootOutput } from '../core/root-selection.js';
import { listSpecs, searchSpecs } from '../core/spec-query.js';
import { asStatus } from './shared-output.js';
import { getSpecIds } from '../utils/item-discovery.js';
import { assertDiscoveredSpecFile } from '../utils/spec-path-containment.js';
import { resolvePlanningDir } from '../core/project-dir.js';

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
  full?: boolean;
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

/**
 * Print the raw markdown content for a spec file without any formatting.
 * Raw-first behavior ensures text mode is a passthrough for deterministic output.
 */
function printSpecTextRaw(specsDir: string, specPath: string): void {
  assertSpecPath(specsDir, specPath);
  const content = readFileSync(specPath, 'utf-8');
  console.log(content);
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
    const specPath = join(this.specsDir, specId, filename);
    assertSpecPath(this.specsDir, specPath);
    if (!existsSync(specPath)) {
      // Root-aware callers get the absolute path; the cwd-based noun form
      // keeps its historical forward-slash relative message on all platforms.
      const displayPath = this.rootPath ? specPath : path.join(resolvePlanningDir(), 'specs', specId, filename);
      throw new Error(`Spec '${specId}' not found at ${displayPath}`);
    }

    if (options.req !== undefined && options.full) {
      throw new Error('Options --req and --full cannot be used together');
    }
    const parsed = parseSpecFromFile(this.specsDir, specPath, specId, format);
    const names = parsed.requirements.map(requirementName);
    const selected = options.req !== undefined ? selectRequirement(parsed, options.req) : undefined;

    if (options.json) {
      const output = selected || options.full
        ? {
            id: specId,
            title: parsed.name,
            requirementCount: selected ? 1 : parsed.requirements.length,
            requirements: selected
              ? [{ ...selected.requirement, name: selected.name }]
              : parsed.requirements.map((requirement, index) => ({
                  ...requirement,
                  name: names[index],
                })),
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
    if (options.full) {
      printSpecTextRaw(this.specsDir, specPath);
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
    } as any);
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
