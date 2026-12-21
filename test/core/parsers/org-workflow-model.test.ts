import { describe, expect, it } from 'vitest';
import {
  OrgTaskParseError,
  parseOrgTasksDocument,
} from '../../../src/core/parsers/org-tasks.js';
import {
  CHANGE_TASK_MODELS,
  ChangeMetadataSchema,
  DEFAULT_CHANGE_TASK_MODEL,
} from '../../../src/core/change-metadata/schema.js';

const TASKS_HEADER = [
  '#+TITLE: Workflow Parser Fixture',
  '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
];

function rawTasks(model: 'leaf-v1' | 'workflow-v1', bodyLines: readonly string[]): string {
  return [...TASKS_HEADER.slice(0, 1), `#+TSPEC_TASK_MODEL: ${model}`, TASKS_HEADER[1], ...bodyLines, ''].join('\n');
}

function plainTask(extraProperties: readonly string[] = []): string[] {
  return [
    '* TODO Plain task',
    ':PROPERTIES:',
    ':ID: plain-task',
    ...extraProperties,
    ':END:',
    'Plain task body.',
    '*** Acceptance Criteria',
    '- Plain task delivered',
  ];
}

describe('workflow-v1 task model parsing and dispatch', () => {
  it('keeps leaf-v1 as the default and emits identical task fields for tasks without :KIND:', () => {
    const leafDoc = parseOrgTasksDocument(rawTasks('leaf-v1', plainTask()), 'leaf.org', {
      expectedTaskModel: 'leaf-v1',
    });
    const workflowDoc = parseOrgTasksDocument(rawTasks('workflow-v1', plainTask()), 'workflow.org', {
      expectedTaskModel: 'workflow-v1',
    });

    expect(leafDoc.taskModel).toBe('leaf-v1');
    expect(workflowDoc.taskModel).toBe('workflow-v1');
    expect(workflowDoc.tasks).toEqual(leafDoc.tasks);
    expect(leafDoc.tasks[0]?.task).not.toHaveProperty('kind');
    expect(workflowDoc.tasks[0]?.task).not.toHaveProperty('kind');
    expect(workflowDoc.tasks[0]?.task).not.toHaveProperty('options');
    expect(workflowDoc.tasks[0]?.task).not.toHaveProperty('revisits');
  });

  it('accepts explicit task_model opt-in values and rejects invalid metadata values', () => {
    expect(DEFAULT_CHANGE_TASK_MODEL).toBe('leaf-v1');
    expect(CHANGE_TASK_MODELS).toEqual(['leaf-v1', 'workflow-v1']);

    const omitted = ChangeMetadataSchema.safeParse({ schema: 'spec-driven-org' });
    expect(omitted.success).toBe(true);
    if (omitted.success) expect(omitted.data.task_model).toBeUndefined();

    for (const taskModel of CHANGE_TASK_MODELS) {
      const result = ChangeMetadataSchema.safeParse({ schema: 'spec-driven-org', task_model: taskModel });
      expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
      if (result.success) expect(result.data.task_model).toBe(taskModel);
    }

    for (const badTaskModel of ['workflow-v2', '', 42]) {
      const result = ChangeMetadataSchema.safeParse({ schema: 'spec-driven-org', task_model: badTaskModel });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.some((issue) => issue.path.includes('task_model'))).toBe(true);
        expect(result.error.issues[0]?.message).toMatch(/task_model/);
      }
    }
  });

  it('parses decision, gate, join, and revision task node declarations', () => {
    const content = rawTasks('workflow-v1', [
      '* TODO Choose rollout strategy',
      ':PROPERTIES:',
      ':ID: dec-rollout',
      ':KIND: decision',
      ':OPTIONS: keep-dual-format, single_format',
      ':REASON: Rollout compatibility choice',
      ':RESUME_STATE: Revising',
      ':BRANCH_keep-dual-format: branch-dual, branch-extra',
      ':BRANCH_single_format: branch-single',
      ':END:',
      'Should rollout keep both formats?',
      '*** Acceptance Criteria',
      '- Decision recorded',
      '* TODO Gate release',
      ':PROPERTIES:',
      ':ID: gate-release',
      ':KIND: gate',
      ':CHECK: node -e "process.exit(0)"',
      ':END:',
      '*** Acceptance Criteria',
      '- Gate accepted',
      '* TODO Join branches',
      ':PROPERTIES:',
      ':ID: join-branches',
      ':KIND: join',
      ':JOIN_MODE: best_of_n',
      ':DEPENDS_ON: branch-dual, branch-single',
      ':END:',
      '*** Acceptance Criteria',
      '- Winner joined',
      '* TODO Review target',
      ':PROPERTIES:',
      ':ID: review-target',
      ':REVISITS: branch-dual',
      ':MAX_ROUNDS: 3',
      ':UNTIL: qa-green',
      ':END:',
      '*** Acceptance Criteria',
      '- Review complete',
      '* TODO Revision target',
      ':PROPERTIES:',
      ':ID: branch-dual',
      ':ROUND: 2',
      ':END:',
      '*** Acceptance Criteria',
      '- Target complete',
    ]);

    const doc = parseOrgTasksDocument(content, 'workflow.org', { expectedTaskModel: 'workflow-v1' });
    const byId = new Map(doc.tasks.map((entry) => [entry.task.id, entry.task]));

    expect(byId.get('dec-rollout')).toMatchObject({
      kind: 'decision',
      options: ['keep-dual-format', 'single_format'],
      reason: 'Rollout compatibility choice',
      resumeState: 'Revising',
      branches: {
        'keep-dual-format': ['branch-dual', 'branch-extra'],
        single_format: ['branch-single'],
      },
    });
    expect(byId.get('gate-release')).toMatchObject({
      kind: 'gate',
      check: 'node -e "process.exit(0)"',
    });
    expect(byId.get('join-branches')).toMatchObject({
      kind: 'join',
      joinMode: 'best_of_n',
    });
    expect(byId.get('review-target')).toMatchObject({
      revisits: 'branch-dual',
      maxRounds: 3,
      until: 'qa-green',
    });
    expect(byId.get('branch-dual')?.round).toBe(2);
  });

  it('rejects workflow properties in leaf-v1 and reports source lines for invalid workflow node values', () => {
    expect(() =>
      parseOrgTasksDocument(
        rawTasks('leaf-v1', [
          '* TODO Leaf decision',
          ':PROPERTIES:',
          ':ID: leaf-decision',
          ':KIND: decision',
          ':END:',
          '*** Acceptance Criteria',
          '- Leaf work',
        ]),
        'leaf.org',
        { expectedTaskModel: 'leaf-v1' }
      )
    ).toThrow(/leaf\.org:7: :KIND: is only allowed in workflow-v1; task leaf-decision uses leaf-v1/);

    expect(() =>
      parseOrgTasksDocument(
        rawTasks('workflow-v1', [
          '* TODO Bad kind',
          ':PROPERTIES:',
          ':ID: bad-kind',
          ':KIND: service',
          ':END:',
          '*** Acceptance Criteria',
          '- No service nodes',
        ]),
        'bad-kind.org',
        { expectedTaskModel: 'workflow-v1' }
      )
    ).toThrow(/bad-kind\.org:7: invalid :KIND: value 'service' in task bad-kind: expected one of task, decision, gate, join/);

    expect(() =>
      parseOrgTasksDocument(
        rawTasks('workflow-v1', [
          '* TODO Gate missing check',
          ':PROPERTIES:',
          ':ID: gate-missing',
          ':KIND: gate',
          ':END:',
          '*** Acceptance Criteria',
          '- Gate check omitted',
        ]),
        'gate.org',
        { expectedTaskModel: 'workflow-v1' }
      )
    ).toThrow(/missing required :CHECK: property for :KIND: gate in task gate-missing/);

    expect(() =>
      parseOrgTasksDocument(
        rawTasks('workflow-v1', [
          '* TODO Join invalid mode',
          ':PROPERTIES:',
          ':ID: join-bad-mode',
          ':KIND: join',
          ':JOIN_MODE: majority',
          ':END:',
          '*** Acceptance Criteria',
          '- Join mode validated',
        ]),
        'join.org',
        { expectedTaskModel: 'workflow-v1' }
      )
    ).toThrow(/join\.org:8: invalid :JOIN_MODE: value 'majority' in task join-bad-mode: expected one of all, best_of_n/);

    expect(() =>
      parseOrgTasksDocument(
        rawTasks('workflow-v1', [
          '* TODO Reject wrong property',
          ':PROPERTIES:',
          ':ID: wrong-property',
          ':KIND: decision',
          ':OPTIONS: keep-dual-format',
          ':CHECK: node -e "process.exit(0)"',
          ':END:',
          '*** Acceptance Criteria',
          '- Wrong property rejected',
        ]),
        'wrong.org',
        { expectedTaskModel: 'workflow-v1' }
      )
    ).toThrow(/wrong\.org:9: :CHECK: is not allowed on :KIND: decision task wrong-property/);
  });

  it('reports both directive and metadata locations when task models disagree', () => {
    const workflow = rawTasks('workflow-v1', plainTask());
    let mismatch: unknown;
    try {
      parseOrgTasksDocument(workflow, 'tasks.org', {
        expectedTaskModel: 'leaf-v1',
        expectedTaskModelSource: { path: '.openspec.yaml', line: 4 },
      });
    } catch (error) {
      mismatch = error;
    }
    expect(mismatch).toBeInstanceOf(OrgTaskParseError);
    expect((mismatch as Error).message).toContain('tasks.org:2:');
    expect((mismatch as Error).message).toContain('.openspec.yaml:4');
    expect((mismatch as Error).message).toContain("declares 'workflow-v1', which is not enabled by task_model 'leaf-v1'");

    expect(() =>
      parseOrgTasksDocument(
        '* TODO Missing directive\n:PROPERTIES:\n:ID: missing\n:END:\n',
        'tasks.org',
        {
          expectedTaskModel: 'workflow-v1',
          expectedTaskModelSource: { path: '.openspec.yaml', line: 3 },
        }
      )
    ).toThrow(/tasks\.org:1: missing #\+TSPEC_TASK_MODEL: workflow-v1 declaration \(metadata \.openspec\.yaml:3 declares task_model: workflow-v1\)/);
  });

  it('rejects the legacy OPENSPEC task model directive with migration guidance', () => {
    const legacy = [
      '#+TITLE: Legacy',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '* TODO Legacy task',
      ':PROPERTIES:',
      ':ID: legacy-task',
      ':END:',
    ].join('\n');

    expect(() => parseOrgTasksDocument(legacy, 'legacy.org')).toThrow(
      /legacy\.org:2: legacy #\+OPENSPEC_TASK_MODEL directive is not supported; use #\+TSPEC_TASK_MODEL: leaf-v1/
    );
  });
});
