import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { getSkillTemplates } from '../../../src/core/shared/skill-generation.js';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const STATE_DIRECTIVE = '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED';
const OLD_STATE_DIRECTIVE = '#+TODO: TODO DOING | DONE CANCELLED';

function read(relativePath: string): string {
  return fs
    .readFileSync(path.join(REPO_ROOT, relativePath), 'utf-8')
    .replace(/\r\n?/g, '\n');
}

describe('Emacs task-state parity', () => {
  it('keeps the Org template, schema instruction, and Emacs keywords on one directive', () => {
    const template = read('schemas/spec-driven-org/templates/tasks.org');
    const schema = read('schemas/spec-driven-org/schema.yaml');
    const emacs = read('editors/emacs/openspec.el');
    const readme = read('editors/emacs/README.md');

    expect(template).toContain(STATE_DIRECTIVE);
    expect(schema).toContain(STATE_DIRECTIVE);
    expect(emacs).toContain(STATE_DIRECTIVE);
    expect(emacs).toContain('openspec-task-state-directive');
    expect(emacs).toContain('openspec-task-waiting-face');
    expect(emacs).toContain('openspec-task-aborted-face');

    expect(readme).toContain('org-todo-keywords');
    expect(readme).toContain('WAITING');
    expect(readme).toContain('ABORTED');
  });

  it('keeps generated workflow skills off the old two-state directive', () => {
    for (const { template, dirName } of getSkillTemplates()) {
      const content = [
        template.instructions,
        ...Object.values(template.references ?? {}),
      ].join('\n');
      expect(content, `${dirName} still teaches the old task-state directive`).not.toContain(
        OLD_STATE_DIRECTIVE
      );
    }
  });
});
