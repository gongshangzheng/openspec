import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';
import { MarkdownParser } from '../../src/core/parsers/markdown-parser.js';
import { OrgDocument, readOrgMainSpec } from '../../src/core/parsers/org-structure.js';
import {
  findMainSpecStructureIssues,
  stripFencedCodeBlocksPreservingLines,
} from '../../src/core/parsers/spec-structure.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');
const specsRoot = path.join(projectRoot, 'openspec', 'specs');

const PURPOSE_PLACEHOLDER_PATTERN = /TBD - created by archiving change .*?\. Update Purpose after archive\./;
const REQUIREMENT_HEADER_PATTERN = /^###\s+Requirement:/gm;

const DELTA_HEADING_PATTERN = /^\*\s+(?:ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements\s*$/m;
const ORG_REQUIREMENT_PATTERN = /^\*\*\s+Requirement:/gm;

async function getSpecFiles(): Promise<string[]> {
  const entries = await fs.readdir(specsRoot, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    // Org repositories keep main specs as spec.org; Markdown repositories keep spec.md.
    for (const name of ['spec.md', 'spec.org']) {
      const specFile = path.join(specsRoot, entry.name, name);
      try {
        await fs.access(specFile);
        files.push(specFile);
        break;
      } catch {
        // Try the next supported main-spec file name.
      }
    }
  }

  return files.sort();
}

describe('source-of-truth specs normalization', () => {
  it('reports duplicate canonical requirement names', () => {
    const content = [
      '# Capability',
      '',
      '## Purpose',
      'A purpose.',
      '',
      '## Requirements',
      '',
      '### Requirement: Same name',
      'The first definition.',
      '',
      '#### Scenario: First',
      '- **WHEN** something happens',
      '- **THEN** the first result occurs',
      '',
      '### Requirement: Same name',
      'The second definition.',
      '',
      '#### Scenario: Second',
      '- **WHEN** something else happens',
      '- **THEN** the second result occurs',
      '',
    ].join('\n');

    expect(findMainSpecStructureIssues(content)).toEqual([
      expect.objectContaining({
        kind: 'duplicate-requirement',
        message: expect.stringContaining('Same name'),
      }),
    ]);
  });

  it('enforces required sections and bans hidden requirements, placeholders, and delta headers', async () => {
    const files = await getSpecFiles();
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = await fs.readFile(file, 'utf8');
      const relativeFile = path.relative(projectRoot, file);
      const specName = path.basename(path.dirname(file));

      if (file.endsWith('.org')) {
        expect(content, `${relativeFile} must include * Purpose`).toMatch(/^\* Purpose$/m);
        expect(content, `${relativeFile} must include * Requirements`).toMatch(/^\* Requirements$/m);
        expect(content, `${relativeFile} must not contain delta requirement headers`).not.toMatch(
          DELTA_HEADING_PATTERN
        );
        const purpose = new OrgDocument(content).section('Purpose');
        expect(
          purpose ? new OrgDocument(content).body(purpose) : '',
          `${relativeFile} must not include archive placeholder purpose text`
        ).not.toMatch(PURPOSE_PLACEHOLDER_PATTERN);
        const { spec, blocks } = readOrgMainSpec(content, specName);
        const visibleRequirements = new OrgDocument(content)
          .visible.join('\n')
          .match(ORG_REQUIREMENT_PATTERN)?.length ?? 0;
        expect(spec.requirements.length, `${relativeFile} parsed requirement count must match visible requirement headers`).toBe(
          visibleRequirements
        );
        expect(blocks.length, `${relativeFile} requirement blocks must be non-empty`).toBeGreaterThan(0);
        continue;
      }

      const structureIssues = findMainSpecStructureIssues(content);
      const parser = new MarkdownParser(content);
      const spec = parser.parseSpec(specName);
      const rawRequirementCount =
        stripFencedCodeBlocksPreservingLines(content).match(REQUIREMENT_HEADER_PATTERN)?.length ?? 0;

      expect(content, `${relativeFile} must include ## Purpose`).toMatch(/^## Purpose$/m);
      expect(content, `${relativeFile} must include ## Requirements`).toMatch(/^## Requirements$/m);
      expect(content, `${relativeFile} must not include archive placeholder purpose text`).not.toMatch(
        PURPOSE_PLACEHOLDER_PATTERN
      );
      expect(structureIssues, `${relativeFile} must not contain hidden requirements or delta headers`).toHaveLength(0);
      expect(
        spec.requirements.length,
        `${relativeFile} parsed requirement count must match visible requirement headers`
      ).toBe(rawRequirementCount);
    }
  });
});
