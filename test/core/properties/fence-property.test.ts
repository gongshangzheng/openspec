import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MarkdownParser } from '../../../src/core/parsers/markdown-parser.js';
import { buildUpdatedSpec, findSpecUpdates } from '../../../src/core/specs-apply.js';
import { createRng } from '../../helpers/property.js';

function specWithFence(fenceMarker: string, bodyLines: string[], eol: string): string {
  return [
    '# demo Specification',
    '',
    '## Purpose',
    '',
    'Demonstrates fence-aware parsing.',
    '',
    '## Requirements',
    '',
    '### Requirement: Real',
    '',
    'The system SHALL keep fenced text opaque.',
    '',
    '#### Scenario: Real case',
    '',
    '- **WHEN** a fenced example is read',
    '- **THEN** only real requirements exist',
    '',
    ...bodyLines,
    '',
  ].join(eol);
}

describe('fence-aware parsing and serialization properties', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-fence-prop-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('ignores headings and requirement syntax inside fences across markers and EOL styles', () => {
    const rng = createRng(0xfe0c);
    for (let example = 0; example < 80; example += 1) {
      const markerChar = rng.bool() ? '`' : '~';
      const fenceMarker = markerChar.repeat(rng.int(3, 5));
      const language = rng.pick(['', 'md', 'yaml', 'org']);
      const bodyLines = [
        `${fenceMarker}${language}`,
        '### Requirement: Fake',
        'The system MUST NOT appear as a parsed requirement.',
        '#### Scenario: Fake case',
        '- **WHEN** inside a fence',
        '- **THEN** parsing ignores it',
        ...Array.from({ length: rng.int(0, 3) }, () => rng.pick(['', 'plain line', '## Not a section'])),
        fenceMarker,
      ];
      const lf = specWithFence(fenceMarker, bodyLines, '\n');
      const crlf = `\uFEFF${specWithFence(fenceMarker, bodyLines, '\r\n')}`;

      const lfSpec = new MarkdownParser(lf).parseSpec('demo');
      const crlfSpec = new MarkdownParser(crlf).parseSpec('demo');
      expect(lfSpec.requirements.map((requirement) => requirement.name)).toEqual(['Real']);
      expect(crlfSpec).toEqual(lfSpec);
    }
  });

  it('preserves fenced blocks byte-for-byte when merging a delta into a main spec', async () => {
    const rng = createRng(0xb10c);
    const specsRoot = path.join(tempDir, 'openspec', 'specs');
    const specsDir = path.join(specsRoot, 'fenceprop');
    const changeDir = path.join(tempDir, 'openspec', 'changes', 'fence-change');
    await fs.mkdir(specsDir, { recursive: true });
    await fs.mkdir(path.join(changeDir, 'specs', 'fenceprop'), { recursive: true });
    const mainSpec = [
      '# fenceprop Specification',
      '',
      '## Purpose',
      '',
      'Preserves fenced samples.',
      '',
      '## Requirements',
      '',
      '### Requirement: Baseline',
      '',
      'The system SHALL exist.',
      '',
      '#### Scenario: Baseline case',
      '',
      '- **WHEN** called',
      '- **THEN** it responds',
      '',
    ].join('\n');
    await fs.writeFile(path.join(specsDir, 'spec.md'), mainSpec);

    for (let example = 0; example < 25; example += 1) {
      const fenceChar = rng.bool() ? '`' : '~';
      const marker = fenceChar.repeat(rng.int(3, 5));
      const fenceLines = [
        `${marker}${rng.pick(['', 'yaml', 'python'])}`,
        `  sample_${example}: ${rng.int(0, 999)}`,
        ...Array.from({ length: rng.int(2, 4) }, () => ''),
        '### Requirement: Inside fence',
        '    indented line',
        marker,
      ];
      const delta = [
        '## ADDED Requirements',
        '',
        `### Requirement: Added ${example}`,
        '',
        'The system SHALL keep fence bytes.',
        '',
        '#### Scenario: Fence sample',
        '',
        '- **WHEN** the spec is read',
        '- **THEN** the sample is intact',
        '',
        ...fenceLines,
        '',
      ].join('\n');
      await fs.writeFile(path.join(changeDir, 'specs', 'fenceprop', 'spec.md'), delta);
      const [update] = await findSpecUpdates(changeDir, specsRoot);
      const built = await buildUpdatedSpec(update, 'fence-change', { silent: true });
      expect(built.rebuilt).toContain(fenceLines.join('\n'));
      expect(built.rebuilt.endsWith('\n')).toBe(true);
      expect(built.rebuilt.endsWith('\n\n')).toBe(false);
      // Restore the baseline before the next generated delta.
      await fs.writeFile(path.join(specsDir, 'spec.md'), mainSpec);
    }
  });
});
