import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseSchema } from '../../../src/core/artifact-graph/schema.js';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const SCHEMA_DIR = path.join(REPO_ROOT, 'schemas', 'spec-driven-org');
const SCHEMA_PATH = path.join(SCHEMA_DIR, 'schema.yaml');

const MARKUP_CLAUSE =
  'Markup convention: wrap inline code, paths, commands, options, and identifiers in ~...~; write source blocks as ~#+BEGIN_SRC <lang>~ and ~#+END_SRC~; use Org asterisks for headings; backticks and Markdown fences are plain characters in Org artifacts.';

const ARTIFACT_IDS = ['proposal', 'specs', 'design', 'tasks'] as const;
const TEMPLATE_FILES = ['proposal.org', 'design.org', 'tasks.org'] as const;

describe('spec-driven-org markup instructions', () => {
  const schema = parseSchema(fs.readFileSync(SCHEMA_PATH, 'utf-8'));

  it('puts the same Org markup clause in all four artifact instructions and apply', () => {
    const instructions = new Map<string, string>();

    for (const id of ARTIFACT_IDS) {
      const artifact = schema.artifacts.find(candidate => candidate.id === id);
      expect(artifact, `missing artifact ${id}`).toBeDefined();
      instructions.set(id, artifact?.instruction ?? '');
    }

    instructions.set('apply', schema.apply?.instruction ?? '');

    for (const [id, instruction] of instructions) {
      expect(instruction, `${id} instruction is empty`).not.toBe('');
      expect(instruction, `${id} instruction is missing the markup clause`).toContain(
        MARKUP_CLAUSE
      );
    }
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

  it('gives each template an Org span example without ASCII backticks', () => {
    for (const file of TEMPLATE_FILES) {
      const content = fs.readFileSync(path.join(SCHEMA_DIR, 'templates', file), 'utf-8');
      expect(content, `${file} has no ~...~ example`).toMatch(/~[^~\n]+~/);
      expect(content, `${file} contains an ASCII backtick`).not.toContain('`');
    }
  });
});
