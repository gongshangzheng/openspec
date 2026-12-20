import { describe, expect, it } from 'vitest';

import { ORG_TASK_CREATE_GUIDANCE } from '../../../src/core/templates/workflows/org-task.js';

// The guidance is a CLI contract embedded in several skill surfaces, so pin
// the exact claims agents will act on: direct placement needs no preview, only
// positional references do, and evidence requires criteria.
describe('shared Org task create guidance', () => {
  it('states direct placement without preview and the positional-reference exception', () => {
    expect(ORG_TASK_CREATE_GUIDANCE).toContain('--id <position>');
    expect(ORG_TASK_CREATE_GUIDANCE).toContain('--before/--after id:<orgId>');
    expect(ORG_TASK_CREATE_GUIDANCE).toContain('A direct run with `--json` needs no preview');
    expect(ORG_TASK_CREATE_GUIDANCE).toContain(
      'Only a reference to an existing task by position number'
    );
    expect(ORG_TASK_CREATE_GUIDANCE).toContain('--preview --json');
    expect(ORG_TASK_CREATE_GUIDANCE).toContain('--preview-hash <hash> --json');
    expect(ORG_TASK_CREATE_GUIDANCE).toContain('switching that reference to `id:<orgId>` skips the preview');
  });

  it('explains the applied JSON shape, the details.orgId location, and the criteria precondition', () => {
    expect(ORG_TASK_CREATE_GUIDANCE).toContain('has no top-level `id`');
    // The write-gate tests of #1836 forbid write verbs outside step 5, so the
    // guidance must stay free of them.
    expect(ORG_TASK_CREATE_GUIDANCE).not.toMatch(/(?:over|re)?writ(?:e|es|ing|ten)\b|(?:re)?appl(?:y|ies|ied|ying)\b/i);
    expect(ORG_TASK_CREATE_GUIDANCE).toContain('`details.orgId`');
    expect(ORG_TASK_CREATE_GUIDANCE).toContain('`tasks[].orgId`');
    expect(ORG_TASK_CREATE_GUIDANCE).toContain('`openspec task list --json`');
    expect(ORG_TASK_CREATE_GUIDANCE).toContain('--body');
    expect(ORG_TASK_CREATE_GUIDANCE).toContain('`openspec task evidence` refuses a task without them');
  });

  it('keeps the guidance free of the incorrect blanket two-step claim', () => {
    expect(ORG_TASK_CREATE_GUIDANCE).not.toContain('in two steps');
  });
});
