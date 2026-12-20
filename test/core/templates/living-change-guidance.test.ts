import { describe, expect, it } from 'vitest';

import {
  getApplyChangeSkillTemplate,
  getOpsxApplyCommandTemplate,
  getRouterSkillTemplate,
} from '../../../src/core/templates/skill-templates.js';
import {
  getCommandTemplates,
  getSkillTemplates,
} from '../../../src/core/shared/skill-generation.js';

describe('living change guidance across workflow templates', () => {
  it('states that change documents and tasks are living in every skill and command', () => {
    for (const { template, dirName } of getSkillTemplates()) {
      expect(template.instructions, dirName).toContain('Change documents and tasks are living');
      expect(template.instructions, dirName).toMatch(/proposal, design, specs, and tasks/);
    }
    for (const { template, id } of getCommandTemplates()) {
      expect(template.content, id).toContain('Change documents and tasks are living');
    }
  });

  it('documents living change guidance in router references', () => {
    const router = getRouterSkillTemplate();
    expect(router.instructions).toContain('Change documents and tasks are living');
    for (const [name, content] of Object.entries(router.references ?? {})) {
      expect(content, name).toContain('Change documents and tasks are living');
    }
  });

  it('recommends task next --start and runnable waves on both apply surfaces', () => {
    const surfaces: Array<[string, string]> = [
      ['skill', getApplyChangeSkillTemplate().instructions],
      ['command', getOpsxApplyCommandTemplate().content],
    ];
    for (const [label, content] of surfaces) {
      expect(content, label).toContain(
        'Start or advance the current task with `openspec task next --start --change "<name>" --json --role <role>`'
      );
      expect(content, label).toContain(
        'openspec task next --runnable --waves --change "<name>" --json'
      );
      expect(content, label).toContain(
        'Use `openspec graph` only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans; it is not a pre-start step.'
      );
      expect(content, label).not.toContain('full graph:');
      expect(content, label).toContain('roleContract');
      expect(content, label).toContain('Manual `openspec task start <id> --change "<name>" --json`');
      expect(content, label).toContain(
        'Use `openspec task list --change "<name>"` to view the task list in document order'
      );
      expect(content, label).toContain('advance the non-conflicting leaves of a wave in parallel');
      expect(content, label).not.toMatch(/task list[^\n]*(only|instead of|rather than)/);
    }
  });

  it('mentions next --start in the router apply and reference guidance', () => {
    const router = getRouterSkillTemplate();
    expect(router.instructions).toContain(
      'openspec task next --runnable --waves --change <name> --json'
    );
    expect(router.instructions).toContain('openspec task next --start --change <name> --json');
    expect(router.instructions).toContain(
      'Use `openspec graph` only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans; it is not a pre-start step.'
    );
    expect(router.references?.['without-skills.md']).toContain(
      'openspec task next --start --change "<name>" --json'
    );
    expect(router.references?.['without-skills.md']).toContain(
      'Use `openspec graph` only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans; it is not a pre-start step.'
    );
  });
});
