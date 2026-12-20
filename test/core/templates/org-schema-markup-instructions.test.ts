import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseSchema } from '../../../src/core/artifact-graph/schema.js';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const SCHEMA_DIR = path.join(REPO_ROOT, 'schemas', 'spec-driven-org');
const SCHEMA_PATH = path.join(SCHEMA_DIR, 'schema.yaml');

const ORG_SYNTAX_CLAUSE =
  'Org syntax only: this change .org document MUST use Org syntax (Org headings, :PROPERTIES: drawers, - lists, ~code~, #+BEGIN_SRC blocks, | tables); never use Markdown syntax (# headings, backtick fences, or Markdown checkboxes).';

const ARTIFACT_IDS = ['proposal', 'specs', 'design', 'tasks'] as const;
const TEMPLATE_FILES = ['proposal.org', 'design.org', 'spec.org', 'tasks.org'] as const;

describe('spec-driven-org markup instructions', () => {
  const schema = parseSchema(fs.readFileSync(SCHEMA_PATH, 'utf-8'));

  it('puts the same Org syntax clause at the start of all four artifact instructions and apply', () => {
    const instructions = new Map<string, string>();

    for (const id of ARTIFACT_IDS) {
      const artifact = schema.artifacts.find(candidate => candidate.id === id);
      expect(artifact, `missing artifact ${id}`).toBeDefined();
      instructions.set(id, artifact?.instruction ?? '');
    }

    instructions.set('apply', schema.apply?.instruction ?? '');

    for (const [id, instruction] of instructions) {
      expect(instruction, `${id} instruction is empty`).not.toBe('');
      expect(instruction.trimStart(), `${id} instruction is missing the Org syntax clause`).toMatch(
        new RegExp(`^${ORG_SYNTAX_CLAUSE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
      );
    }
  });

  it('documents the task create contract, its core flags, and details.orgId in the tasks instruction', () => {
    const tasks = schema.artifacts.find(candidate => candidate.id === 'tasks');
    const instruction = tasks?.instruction ?? '';
    for (const fragment of [
      '--title "<text>"',
      '--description',
      '--criteria',
      '--id <position>',
      '--before',
      '--after',
      'id:<orgId>',
      '--preview --json',
      'previewHash',
      '--preview-hash <hash> --json',
      '--body~ is only for ~task evidence~',
      '~details.orgId~',
      '~tasks[].orgId~',
      'openspec task list --json',
      '~openspec task evidence~ refuses a task without them',
    ]) {
      expect(instruction, `tasks instruction missing ${fragment}`).toContain(fragment);
    }
    // Positional writes need the preview flow; direct placement must not require it.
    expect(instruction).toContain('no preview is needed');
  });

  it('does not use ASCII backticks in any instruction', () => {
    const instructions: Array<[string, string]> = [
      ...schema.artifacts.map(
        (artifact): [string, string] => [artifact.id, artifact.instruction ?? '']
      ),
      ['apply', schema.apply?.instruction ?? ''],
    ];

    for (const [id, instruction] of instructions) {
      expect(instruction, `${id} instruction contains an ASCII backtick`).not.toContain('`');
    }
  });

  it('keeps structural preview safety without requiring approval before splits', () => {
    const instructions = [
      schema.artifacts.find(candidate => candidate.id === 'tasks')?.instruction ?? '',
      schema.apply?.instruction ?? '',
    ];
    const splitLines = instructions.flatMap(instruction =>
      instruction
        .split('\n')
        .filter(line => /splits|splitting|~split~/.test(line) && /--preview|previewing/i.test(line))
    );

    expect(splitLines).toHaveLength(2);
    for (const line of splitLines) {
      expect(line).toContain('--preview');
      expect(line).toContain('--preview-hash');
      expect(line).not.toMatch(/approv|confirm/i);
    }
  });

  it('routes task start through next --start and keeps graph optional in apply instructions', () => {
    const apply = schema.apply?.instruction ?? '';
    expect(apply).toContain('Start or advance the current task with ~openspec task next --start --change <name> --json --role <role>~');
    expect(apply).toContain('View runnable tasks and parallel waves with ~openspec task next --runnable --waves --change <name> --json~');
    expect(apply).toContain('Use ~openspec graph~ only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans; it is not a pre-start step.');
    expect(apply).not.toContain('full graph');
  });

  it('documents inserting unforeseen tasks with role boundaries', () => {
    const instructions = [
      schema.artifacts.find(candidate => candidate.id === 'tasks')?.instruction ?? '',
      schema.apply?.instruction ?? '',
    ];
    const insertLines = instructions.flatMap(instruction =>
      instruction.split('\n').filter(line => /unforeseen work/i.test(line))
    );

    expect(insertLines).toHaveLength(2);
    for (const line of insertLines) {
      expect(line).toContain('insert new tasks as needed');
      expect(line).toContain('clear acceptance criteria and dependencies');
      expect(line).toContain('solo or planner');
      expect(line).toContain('executor and verifier report them');
    }
  });

  it('gives each template an Org syntax requirement and span example without ASCII backticks', () => {
    for (const file of TEMPLATE_FILES) {
      const content = fs.readFileSync(path.join(SCHEMA_DIR, 'templates', file), 'utf-8');
      expect(content, `${file} has no ~...~ example`).toMatch(/~[^~\n]+~/);
      expect(content, `${file} contains an ASCII backtick`).not.toContain('`');
      expect(content, `${file} does not require Org syntax`).toContain('Org syntax only');
      expect(content, `${file} does not prohibit Markdown syntax`).toContain(
        'never Markdown syntax'
      );
    }
  });
});
