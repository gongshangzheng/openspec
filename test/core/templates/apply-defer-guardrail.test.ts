import { describe, it, expect } from 'vitest';
import {
  getApplyInstructions,
  getApplyChangeSkillTemplate,
  getOpsxApplyCommandTemplate,
} from '../../../src/core/templates/workflows/apply-change.js';

// #1529: agents were silently simplifying or deferring work mid-apply and
// marking tasks done anyway. The apply instructions must tell the agent to
// surface unexpected scope instead of absorbing it, on both surfaces.
describe('apply instructions surface deferred scope (#1529)', () => {
  const instructions = getApplyInstructions();

  it('tells the agent to surface added scope rather than defer or simplify', () => {
    expect(instructions).toContain('surface the added scope');
    expect(instructions).toContain('beyond what the spec describes');
    expect(instructions).toMatch(/never silently narrow, defer/);
  });

  it('requires pausing, not just reporting and continuing', () => {
    // The agent must hand control back, not surface the scope and press on.
    expect(instructions).toContain('surface the added scope and pause');
  });

  it('forbids marking a task complete when it is only partially done', () => {
    expect(instructions).toMatch(
      /Only mark a task .* when its specified behavior is fully implemented/
    );
  });

  it('carries the same guidance on both the skill and command surfaces', () => {
    const needle = 'surface the added scope';
    expect(getApplyChangeSkillTemplate().instructions).toContain(needle);
    expect(getOpsxApplyCommandTemplate().content).toContain(needle);
  });
});

// 3.2: the apply template is one static set for every role. Role-scoped
// execution contracts come from the CLI (`--role`), not from Pi-only dispatch
// internals or from hard-coded task-state instructions aimed at workers.
describe('apply instructions defer to the CLI role contract (3.2)', () => {
  const surfaces: Array<[string, string]> = [
    ['skill', getApplyChangeSkillTemplate().instructions],
    ['command', getOpsxApplyCommandTemplate().content],
  ];

  it('routes both role lookups through --role on the CLI', () => {
    for (const [label, content] of surfaces) {
      expect(content, label).toContain(
        'tspec instructions apply --change "<name>" --json --role <role>'
      );
      expect(content, label).toContain(
        'tspec task next --start --change "<name>" --json --role <role>'
      );
      expect(content, label).toContain('roleContract');
    }
  });

  it('drops the Pi-only dispatch flow and obsolete worktree guidance', () => {
    for (const [label, content] of surfaces) {
      expect(content, label).not.toContain('runPiOrgTaskDispatchFlow');
      expect(content, label).not.toContain('openspec worktree');
      expect(content, label).not.toContain('Pi dispatch flow');
    }
  });

  it('scopes task-state commands to the roles that own them', () => {
    for (const [label, content] of surfaces) {
      // A dispatched worker must not be told to close its own task.
      expect(content, label).toContain('do not own task state');
      expect(content, label).toContain(
        'never run `tspec task evidence`, `submit`, `accept`, `reject`, `abort`, or `reopen`'
      );
      // The solo/planner path still records evidence before completion.
      expect(content, label).toMatch(/As `solo` or `planner` you own task state/);
    }
  });
});
