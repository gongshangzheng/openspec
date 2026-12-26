import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { loadSchema } from '../../../src/core/artifact-graph/schema.js';
import { OrgDocument, readOrgDelta } from '../../../src/core/parsers/org-structure.js';
import { parseOrgTasksDocument } from '../../../src/core/parsers/org-tasks.js';
import {
  findOrgAbsoluteHomePathViolations,
  findOrgEmphasisViolations,
} from '../../../src/core/validation/org-markup.js';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const SCHEMA_NAMES = ['spec-driven', 'spec-driven-org'] as const;

function readSchemaFile(schemaName: string, relativePath: string): string {
  return fs
    .readFileSync(path.join(REPO_ROOT, 'schemas', schemaName, relativePath), 'utf-8')
    .replace(/\r\n?/g, '\n');
}

describe('built-in schema and template contract', () => {
  for (const schemaName of SCHEMA_NAMES) {
    it(`${schemaName}: every artifact declares a non-empty instruction and template`, () => {
      const schema = loadSchema(path.join(REPO_ROOT, 'schemas', schemaName, 'schema.yaml'));
      expect(schema.apply?.instruction?.trim()).toBeTruthy();

      for (const artifact of schema.artifacts) {
        expect(artifact.description.trim(), `${schemaName}/${artifact.id} description`).not.toBe('');
        expect(artifact.instruction?.trim(), `${schemaName}/${artifact.id} instruction`).toBeTruthy();
        const template = readSchemaFile(schemaName, path.join('templates', artifact.template));
        expect(template.trim(), `${schemaName}/${artifact.template} is empty`).not.toBe('');
      }
    });
  }

  it('spec-driven-org: Org templates follow the markup rules and parse under their artifact readers', () => {
    const schema = loadSchema(path.join(REPO_ROOT, 'schemas', 'spec-driven-org', 'schema.yaml'));
    const templates = new Map(
      schema.artifacts.map(artifact => [
        artifact.id,
        readSchemaFile('spec-driven-org', path.join('templates', artifact.template)),
      ])
    );

    for (const [artifactId, template] of templates) {
      const artifact = schema.artifacts.find(entry => entry.id === artifactId)!;
      if (!artifact.template.toLowerCase().endsWith('.org')) continue;
      expect(findOrgEmphasisViolations(template), `${artifactId} emphasis`).toEqual([]);
      expect(findOrgAbsoluteHomePathViolations(template), `${artifactId} home paths`).toEqual([]);
      expect(template, `${artifactId} must not use ASCII backticks`).not.toContain('`');
    }

    const proposal = templates.get('proposal');
    expect(proposal).toBeDefined();
    const proposalDoc = new OrgDocument(proposal!);
    for (const heading of [
      'Why',
      'What Changes',
      'Intent',
      'Scope',
      'Permissions Requested',
      'Acceptance',
      'Non-Goals',
      'Capabilities',
      'Impact',
      'Open Questions',
    ]) {
      expect(proposalDoc.section(heading), `proposal.org is missing "${heading}"`).toBeDefined();
    }

    const designDoc = new OrgDocument(templates.get('design')!);
    for (const heading of [
      'Context',
      'Architecture & Module Breakdown',
      'Approach',
      'Risks & Boundaries',
    ]) {
      expect(designDoc.section(heading), `design.org is missing "${heading}"`).toBeDefined();
    }
    expect(designDoc.section('Technical Trade-offs')).toBeUndefined();
    expect(designDoc.section('方案')).toBeUndefined();

    const exampleDesign = new OrgDocument(
      fs.readFileSync(
        path.join(
          REPO_ROOT,
          'tspec',
          'changes',
          'spec-review-instruction-examples',
          'samples',
          'staging-release-authorization',
          'design.org'
        ),
        'utf-8'
      )
    );
    expect(exampleDesign.section('Approach')).toBeDefined();
    expect(exampleDesign.section('方案')).toBeUndefined();
    expect(exampleDesign.section('Technical Trade-offs')).toBeUndefined();

    const fsmTemplate = templates.get('fsm');
    expect(fsmTemplate).toBeDefined();
    const fsmBody = fsmTemplate!
      .split('\n')
      .filter(line => !line.trimStart().startsWith('%%'))
      .join('\n')
      .trimStart();
    expect(fsmBody.startsWith('stateDiagram-v2')).toBe(true);

    const delta = readOrgDelta(templates.get('specs')!);
    expect(delta.added.map(block => block.name)).toEqual(['Example requirement', 'Constraint: Example constraint']);
    expect(delta.unsupportedReviewSections).toEqual([]);
    expect(delta.misplacedConstraints).toEqual([]);
    expect(delta.orphanedRequirements).toEqual([]);
    expect(delta.skippedHeaders).toEqual([]);
    for (const block of delta.added) {
      expect(block.raw).toMatch(/^\*\*\* Scenario:/m);
      expect(block.raw).toMatch(/- \*(?:WHEN|GIVEN)\*/);
      expect(block.raw).toContain('- *THEN*');
    }

    const specDoc = new OrgDocument(templates.get('specs')!);
    for (const heading of ['Constraints', 'Known Information', 'Authorization Needs', 'Acceptance']) {
      expect(specDoc.section(heading), `spec.org must not add the unsupported "${heading}" section`).toBeUndefined();
    }

    const tasksTemplate = templates.get('tasks');
    expect(tasksTemplate).toBeDefined();
    const parsedTasks = parseOrgTasksDocument(tasksTemplate!, 'tasks.org');
    expect(parsedTasks.taskModel).toBe('workflow-v1');
    expect(parsedTasks.tasks.length).toBeGreaterThan(0);
    const taskIds = new Set(parsedTasks.tasks.map(entry => entry.task.id));
    for (const entry of parsedTasks.tasks) {
      for (const dependency of entry.task.dependencies) {
        expect(taskIds.has(dependency), `unknown dependency ${dependency}`).toBe(true);
      }
      const isLeaf = !parsedTasks.tasks.some(other => other.task.parentId === entry.task.id);
      if (isLeaf) {
        expect(entry.task.criteria.trim(), `leaf task ${entry.task.position} criteria`).not.toBe('');
      }
    }
    expect(parsedTasks.tasks.some(entry => entry.task.state === 'TODO')).toBe(true);
  });

  it('spec-driven-org: schema instructions and tasks template document submit/accept/reject and Core-bound recorders without task done', () => {
    const schema = loadSchema(path.join(REPO_ROOT, 'schemas', 'spec-driven-org', 'schema.yaml'));
    const tasksInstruction = schema.artifacts.find(artifact => artifact.id === 'tasks')?.instruction ?? '';
    const applyInstruction = schema.apply?.instruction ?? '';
    const tasksTemplate = readSchemaFile('spec-driven-org', path.join('templates', 'tasks.org'));
    const canonicalDirective = '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED';

    expect(tasksInstruction).toContain(canonicalDirective);
    expect(tasksTemplate).toContain(canonicalDirective);

    for (const [label, text] of [
      ['tasks.instruction', tasksInstruction],
      ['apply.instruction', applyInstruction],
      ['templates/tasks.org', tasksTemplate],
    ] as const) {
      expect(text, `${label} must not reference the old directive`).not.toContain('#+TODO: TODO DOING | DONE CANCELLED');
      expect(text, `${label} must not reference task done`).not.toMatch(/\btask done\b/i);
      expect(text, `${label} must not instruct --recorder on task accept`).not.toMatch(/task accept[^\n]*--recorder/);
      expect(text, `${label} must not instruct --recorder on task reject`).not.toMatch(/task reject[^\n]*--recorder/);
      expect(text, `${label} must document task submit`).toContain('task submit');
      expect(text, `${label} must document task accept`).toContain('task accept');
      expect(text, `${label} must document task reject`).toContain('task reject');
      expect(text, `${label} must document :DRIVER:`).toContain(':DRIVER:');
      expect(text, `${label} must document Core-bound independent recorder`).toContain('Core-bound independent recorder');
    }

    expect(applyInstruction).toContain('torcho-core');
    expect(applyInstruction).toContain('--criterion <slug> --reason');
    expect(tasksTemplate).toContain('--criterion <slug> --reason');
  });

  it('spec-driven: Markdown templates carry every section the instruction names', () => {
    const proposal = readSchemaFile('spec-driven', path.join('templates', 'proposal.md'));
    for (const heading of ['# Proposal', '## Why', '## What Changes', '## Capabilities', '## Impact']) {
      expect(proposal).toContain(heading);
    }

    const design = readSchemaFile('spec-driven', path.join('templates', 'design.md'));
    for (const heading of [
      '# Design',
      '## Context',
      '## Goals / Non-Goals',
      '## Decisions',
      '## Risks / Trade-offs',
      '## Migration Plan',
      '## Open Questions',
    ]) {
      expect(design).toContain(heading);
    }

    const spec = readSchemaFile('spec-driven', path.join('templates', 'spec.md'));
    for (const heading of [
      '# Spec Delta',
      '## Purpose',
      '## ADDED Requirements',
      '### Requirement:',
      '#### Scenario:',
    ]) {
      expect(spec).toContain(heading);
    }

    const tasks = readSchemaFile('spec-driven', path.join('templates', 'tasks.md'));
    for (const marker of ['# Tasks', '## 1.', '- [ ] 1.1']) {
      expect(tasks).toContain(marker);
    }
  });
});
