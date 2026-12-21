import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkOrgMarkup } from '../../../src/core/validation/org-markup.js';
import { Validator } from '../../../src/core/validation/validator.js';

describe('Org markup validation', () => {
  let dir: string;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'org-markup-')); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('reports Markdown and preserves Org comments, keywords, blocks and inline code', async () => {
    await fs.mkdir(path.join(dir, 'specs', 'nested'), { recursive: true });
    const file = path.join('specs', 'nested', 'spec.org');
    await fs.writeFile(path.join(dir, file), [
      '#+TITLE: `ignored`',
      '# comment with **bold**',
      '#+BEGIN_SRC text',
      '## ignored',
      '```',
      '#+END_SRC',
      '#+BEGIN_EXAMPLE',
      '**ignored**',
      '#+END_EXAMPLE',
      'Example ~`ignored`~ and =**ignored**=.',
      '| Org | table |',
      '## title',
      '###### title',
      'A `code` span',
      '```',
      'A **bold** span',
    ].join('\n'));
    const issues = await checkOrgMarkup(dir);
    expect(issues.map(({ path: issuePath, line }) => [issuePath, line])).toEqual([12, 13, 14, 15, 16].map((line) => [file, line]));
    expect(issues.every((issue) => issue.level === 'WARNING')).toBe(true);
  });

  it('adds warnings to change validation and makes strict validation fail', async () => {
    await fs.writeFile(path.join(dir, '.openspec.yaml'), 'schema: spec-driven-org\nskip_specs: true\n');
    await fs.writeFile(path.join(dir, 'proposal.org'), '* Why\nBad `code`.\n');
    const options = { format: 'org' as const, checkOrgMarkup: true };
    const normal = await new Validator().validateChangeDeltaSpecs(dir, options);
    const strict = await new Validator(true).validateChangeDeltaSpecs(dir, options);
    expect(normal.issues).toContainEqual(expect.objectContaining({ level: 'WARNING', path: 'proposal.org', line: 2 }));
    expect(normal.valid).toBe(true);
    expect(strict.valid).toBe(false);
    const markdownSchema = await new Validator().validateChangeDeltaSpecs(dir, { checkOrgMarkup: true });
    expect(markdownSchema.issues).toContainEqual(expect.objectContaining({ level: 'WARNING', path: 'proposal.org', line: 2 }));
  });
});
