import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { parseOrgTasksDocument } from '../../../src/core/parsers/org-tasks.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function readRepoFile(relativePath: string): string {
  return fs
    .readFileSync(path.join(repoRoot, relativePath), 'utf-8')
    .replace(/\r\n?/g, '\n');
}

describe('spec-driven-org task state keywords', () => {
  it('publishes the WAITING and ABORTED directive in the template and schema guidance', () => {
    expect(readRepoFile('schemas/spec-driven-org/templates/tasks.org')).toMatch(
      /^#\+TODO: TODO DOING WAITING \| DONE CANCELLED ABORTED$/m
    );
    expect(readRepoFile('schemas/spec-driven-org/schema.yaml')).toContain(
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED'
    );
  });

  it('keeps the Emacs adapter keywords and README configuration aligned with the template', () => {
    const elisp = readRepoFile('editors/emacs/openspec.el');
    const readme = readRepoFile('editors/emacs/README.md');

    expect(elisp).toContain('"TODO" "DOING" "WAITING" "|" "DONE" "CANCELLED" "ABORTED"');
    expect(elisp).toContain('openspec-org-todo-keyword-faces');
    expect(readme).toContain('org-todo-keywords');
    expect(readme).toContain('openspec-org-todo-keywords');
    expect(readme).toContain('openspec-org-todo-keyword-faces');
  });

  it('parses WAITING parents and ABORTED leaves from the template directive', () => {
    const template = readRepoFile('schemas/spec-driven-org/templates/tasks.org');
    const tasks = parseOrgTasksDocument(
      template
        .replace('* TODO Deployment', '* WAITING Deployment')
        .replace('** TODO Execute deployment rollout', '** ABORTED Execute deployment rollout'),
      'schemas/spec-driven-org/templates/tasks.org'
    ).tasks;

    expect(tasks.map(({ task }) => [task.position, task.state])).toEqual([
      ['1', 'WAITING'],
      ['1.1', 'TODO'],
      ['1.2', 'ABORTED'],
    ]);
  });
});
