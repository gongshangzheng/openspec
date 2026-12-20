import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS = fs.readFileSync(
  path.join(REPO_ROOT, 'docs-lab', 'reference', 'skills.md'),
  'utf-8'
);

describe('skills documentation', () => {
  it('documents the single tspec skill, next step, and pending decision flow', () => {
    expect(SKILLS).toContain('## tspec');
    expect(SKILLS).toContain('.agents/skills/tspec/SKILL.md');
    expect(SKILLS).toContain('single-line `next`');
    expect(SKILLS).toContain('tspec decide <slug> --change "<name>" --reason "<why>"');
  });
});
