import { existsSync, readFileSync } from 'fs';
import path, { join } from 'path';
import { MarkdownParser } from '../core/parsers/markdown-parser.js';
import { readOrgMainSpec } from '../core/parsers/org-structure.js';
import { mainSpecFormat, specFilenameFor } from '../utils/change-utils.js';
import { Validator } from '../core/validation/validator.js';
import type { Spec } from '../core/schemas/index.js';
import type { RootOutput } from '../core/root-selection.js';
import { isInteractive } from '../utils/interactive.js';
import { resolveRootForCommand } from '../core/root-selection.js';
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
  // JSON-only filters (raw-first text has no filters)
  requirements?: boolean;
  scenarios?: boolean; // --no-scenarios sets this to false (JSON only)
  requirement?: string; // JSON only
  noInteractive?: boolean;
  rootOutput?: RootOutput;
}

function parseSpecFromFile(specsDir: string, specPath: string, specId: string, format: 'markdown' | 'org'): Spec {
  assertSpecPath(specsDir, specPath);
  const content = readFileSync(specPath, 'utf-8');
  return format === 'org' ? readOrgMainSpec(content, specId).spec : new MarkdownParser(content).parseSpec(specId);
}

function validateRequirementIndex(spec: Spec, requirementOpt?: string): number | undefined {
  if (!requirementOpt) return undefined;
  const index = Number.parseInt(requirementOpt, 10);
  if (!Number.isInteger(index) || index < 1 || index > spec.requirements.length) {
    throw new Error(`Requirement ${requirementOpt} not found`);
  }
  return index - 1; // convert to 0-based
}

function filterSpec(spec: Spec, options: ShowOptions): Spec {
  const requirementIndex = validateRequirementIndex(spec, options.requirement);
  const includeScenarios = options.scenarios !== false && !options.requirements;

  const filteredRequirements = (requirementIndex !== undefined
    ? [spec.requirements[requirementIndex]]
    : spec.requirements
  ).map(req => ({
    name: req.name,
    text: req.text,
    scenarios: includeScenarios ? req.scenarios : [],
  }));

  const metadata = spec.metadata ?? { version: '1.0.0', format: 'openspec' as const };

  return {
    name: spec.name,
    overview: spec.overview,
    requirements: filteredRequirements,
    metadata,
  };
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
      const displayPath = this.rootPath ? specPath : `${resolvePlanningDir()}/specs/${specId}/${filename}`;
      throw new Error(`Spec '${specId}' not found at ${displayPath}`);
    }

    if (options.json) {
      if (options.requirements && options.requirement) {
        throw new Error('Options --requirements and --requirement cannot be used together');
      }
      const parsed = parseSpecFromFile(this.specsDir, specPath, specId, format);
      const filtered = filterSpec(parsed, options);
      const output = {
        id: specId,
        title: parsed.name,
        overview: parsed.overview,
        requirementCount: filtered.requirements.length,
        requirements: filtered.requirements,
        metadata: parsed.metadata ?? { version: '1.0.0', format: 'openspec' as const },
        ...(options.rootOutput ? { root: options.rootOutput } : {}),
      };
      console.log(JSON.stringify(output, null, 2));
      return;
    }
    printSpecTextRaw(this.specsDir, specPath);
  }
}

export async function specShowCommand(
  specId: string | undefined,
  options: ShowOptions & { noInteractive?: boolean }
): Promise<void> {
  try {
    const cmd = new SpecCommand();
    await cmd.show(specId, options as any);
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    process.exitCode = 1;
  }
}

export async function specListCommand(options: { json?: boolean; long?: boolean } = {}): Promise<void> {
  try {
    const root = await resolveRootForCommand({}, {
      json: options.json,
      failurePayload: { specs: [], root: null },
    });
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

export async function specSearchCommand(query: string, options: { json?: boolean } = {}): Promise<void> {
  try {
    const root = await resolveRootForCommand({}, {
      json: options.json,
      failurePayload: { hits: [], root: null },
    });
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

export async function specValidateCommand(
  specId: string | undefined,
  options: { strict?: boolean; json?: boolean; noInteractive?: boolean }
): Promise<void> {
  try {
    if (!specId) {
      const canPrompt = isInteractive(options);
      const root = process.cwd();
      const specIds = await getSpecIds(root, specFilenameFor(mainSpecFormat(root)));
      if (canPrompt && specIds.length > 0) {
        const { select } = await import('@inquirer/prompts');
        specId = await select({
          message: 'Select a spec to validate',
          choices: specIds.map(id => ({ name: id, value: id })),
        });
      } else {
        throw new Error('Missing required argument <spec-id>');
      }
    }

    const format = mainSpecFormat(process.cwd());
    const filename = specFilenameFor(format);
    const specsDir = join(resolvePlanningDir(), 'specs');
    const specPath = join(specsDir, specId, filename);
    assertSpecPath(specsDir, specPath);
    
    if (!existsSync(specPath)) {
      throw new Error(`Spec '${specId}' not found at ${resolvePlanningDir()}/specs/${specId}/${filename}`);
    }

    const validator = new Validator(options.strict);
    assertSpecPath(specsDir, specPath);
    const report = await validator.validateSpec(specPath, format);

    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      if (report.valid) {
        console.log(`Specification '${specId}' is valid`);
      } else {
        console.error(`Specification '${specId}' has issues`);
        report.issues.forEach(issue => {
          const label = issue.level === 'ERROR' ? 'ERROR' : issue.level;
          const prefix = issue.level === 'ERROR' ? '✗' : issue.level === 'WARNING' ? '⚠' : 'ℹ';
          console.error(`${prefix} [${label}] ${issue.path}: ${issue.message}`);
        });
      }
    }
    process.exitCode = report.valid ? 0 : 1;
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    process.exitCode = 1;
  }
}
