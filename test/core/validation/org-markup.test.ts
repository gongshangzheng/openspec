import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkOrgMarkup,
  findOrgAbsoluteHomePathViolations,
  findOrgEmphasisViolations,
  findOrgUnmarkedCommandViolations,
} from '../../../src/core/validation/org-markup.js';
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
    await fs.writeFile(path.join(dir, '.tspec.yaml'), 'schema: spec-driven-org\nskip_specs: true\n');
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

  it('keeps path.join() literals, comparison operators, and cross-platform relative paths readable', async () => {
    const relSpec = path.join('specs', 'paths', 'spec.org');
    await fs.mkdir(path.dirname(path.join(dir, relSpec)), { recursive: true });
    const content = [
      '#+TITLE: Cross-platform literals',
      '* Requirement: Path readability',
      '- *GIVEN* an artifact writes ~path.join()~ or ~path.win32.join("a", "b")~ or ~path.posix.join("a", "b")~',
      '- *WHEN* checking ~verifier_principal != driver_principal~ and ~count <= 3~ and ~count >= 1~',
      '- *THEN* =tspec task next --runnable --change <id>= stays valid without false positives',
      '- *AND* ~tspec change validate cli-instruction-registry --strict~ is wrapped as a literal',
    ].join('\r\n');
    await fs.writeFile(path.join(dir, relSpec), content);

    expect(findOrgEmphasisViolations(content)).toEqual([]);
    expect(findOrgAbsoluteHomePathViolations(content)).toEqual([]);
    expect(findOrgUnmarkedCommandViolations(content)).toEqual([]);
    expect(await checkOrgMarkup(dir)).toEqual([]);

    expect(findOrgEmphasisViolations('识别 ~switch=\r\n下一行')).toEqual([
      { line: 1, detail: 'emphasis opened with "~" and closed with "=": ~switch=' },
    ]);
  });

  it('reports Windows, macOS, and Linux absolute home paths and unmarked commands with locations and replacements', async () => {
    const relFile = path.join('specs', 'cli', 'spec.org');
    await fs.mkdir(path.dirname(path.join(dir, relFile)), { recursive: true });
    const content = [
      '#+TITLE: Diagnostics',
      '#+BEGIN_SRC sh',
      'cat /Users/alice/.config/tspec/config.json',
      'tspec status',
      '#+END_SRC',
      '# /home/bob/ignored-comment',
      '# tspec validate',
      '* Note',
      ':FILES: /Users/alice/work',
      'macOS: ~/safe~ /Users/alice/repo/a.ts and /Users/ and https://example.com/Users/alice',
      'Linux: /home/bob/.config/tspec and /home/ and relative/home/dir',
      'Windows: ~C:\\Users\\carol\\AppData\\Roaming~ and d:/Users/dave/repo and C:\\Users\\',
      'Unmarked: run tspec change validate and openspec task next, not tspec-cli or ~tspec status~',
      'Mismatched: 识别 ~switch= 子命令',
    ].join('\n');
    await fs.writeFile(path.join(dir, relFile), content);

    const issues = await checkOrgMarkup(dir);
    expect(issues).toEqual([
      {
        level: 'WARNING',
        path: relFile,
        line: 14,
        message: 'emphasis opened with "~" and closed with "=": ~switch=',
      },
      {
        level: 'WARNING',
        path: relFile,
        line: 9,
        message: 'absolute home path "/Users/alice" is not allowed; write it as ~$HOME/...~',
      },
      {
        level: 'WARNING',
        path: relFile,
        line: 10,
        message: 'absolute home path "/Users/alice" is not allowed; write it as ~$HOME/...~',
      },
      {
        level: 'WARNING',
        path: relFile,
        line: 11,
        message: 'absolute home path "/home/bob" is not allowed; write it as ~$HOME/...~',
      },
      {
        level: 'WARNING',
        path: relFile,
        line: 12,
        message: 'absolute home path "C:\\Users\\carol" is not allowed; write it as ~%USERPROFILE%\\...~ or ~$HOME/...~',
      },
      {
        level: 'WARNING',
        path: relFile,
        line: 12,
        message: 'absolute home path "d:/Users/dave" is not allowed; write it as ~%USERPROFILE%\\...~ or ~$HOME/...~',
      },
      {
        level: 'WARNING',
        path: relFile,
        line: 13,
        message: 'unmarked command "tspec change" in Org content; wrap it as ~tspec change~',
      },
      {
        level: 'WARNING',
        path: relFile,
        line: 13,
        message: 'unmarked command "openspec task" in Org content; wrap it as ~openspec task~',
      },
    ]);

    expect(path.posix.join('specs', 'cli', 'spec.org')).toBe('specs/cli/spec.org');
    expect(path.win32.join('specs', 'cli', 'spec.org')).toBe('specs\\cli\\spec.org');

    await fs.rm(path.join(dir, 'specs'), { recursive: true, force: true });
    await fs.writeFile(path.join(dir, '.tspec.yaml'), 'schema: spec-driven-org\nskip_specs: true\n');
    await fs.writeFile(path.join(dir, 'proposal.org'), [
      '* Why',
      'Linux: /home/bob/.config/tspec',
      'Windows: ~C:\\Users\\carol\\AppData\\Roaming~',
      'Unmarked: run tspec change validate',
    ].join('\n'));
    const normal = await new Validator().validateChangeDeltaSpecs(dir, { format: 'org', checkOrgMarkup: true });
    const strict = await new Validator(true).validateChangeDeltaSpecs(dir, { format: 'org', checkOrgMarkup: true });
    expect(normal.valid).toBe(true);
    expect(strict.valid).toBe(false);
    expect(strict.issues).toContainEqual(expect.objectContaining({ level: 'WARNING', path: 'proposal.org', line: 2 }));
    expect(strict.issues).toContainEqual(expect.objectContaining({ level: 'WARNING', path: 'proposal.org', line: 3 }));
    expect(strict.issues).toContainEqual(expect.objectContaining({ level: 'WARNING', path: 'proposal.org', line: 4 }));
  });
});
