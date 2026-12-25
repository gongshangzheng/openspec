import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseSchema } from '../../../src/core/artifact-graph/schema.js';
import { FSM_CREATION_RULE } from '../../../src/core/org-authoring-guidance.js';
import {
  getOpsxApplyCommandTemplate,
  getOpsxContinueCommandTemplate,
  getOpsxFfCommandTemplate,
  getOpsxNewCommandTemplate,
  getOpsxOnboardCommandTemplate,
  getOpsxProposeCommandTemplate,
  getOpsxUpdateCommandTemplate,
  getOpsxVerifyCommandTemplate,
  getTspecSkillTemplate,
} from '../../../src/core/templates/skill-templates.js';
import { getRouterSkillTemplate } from '../../../src/core/templates/workflows/router.js';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const RULE_FRAGMENTS = [
  'multi-state transitions',
  'waiting/retry/cancel/reject lifecycles',
  'guard conditions, or concurrent branches',
  'pure config, copy, styling, or single-step CRUD',
];

function expectRule(text: string, label: string): void {
  for (const fragment of RULE_FRAGMENTS) {
    expect(text, `${label} is missing "${fragment}"`).toContain(fragment);
  }
}

describe('optional FSM creation guidance', () => {
  it('states the one-line rule in the schema and Org templates', () => {
    const schema = parseSchema(
      fs.readFileSync(path.join(REPO_ROOT, 'schemas', 'spec-driven-org', 'schema.yaml'), 'utf-8')
    );
    const fsmArtifact = schema.artifacts.find(artifact => artifact.id === 'fsm');
    expect(fsmArtifact?.generates).toBe('fsms/*.mmd');
    expect(fsmArtifact?.instruction).toContain('fsms/<slug>.mmd');
    expect(fsmArtifact?.instruction).toContain('%% tspec-fsm:');
    expect(fsmArtifact?.instruction).toContain('slug=<kebab-id>');
    expect(fsmArtifact?.instruction).toContain('lifecycle=<terminating|persistent>');
    expectRule(fsmArtifact?.instruction ?? '', 'fsm instruction');

    for (const file of ['fsm.mmd', 'design.org']) {
      const content = fs.readFileSync(
        path.join(REPO_ROOT, 'schemas', 'spec-driven-org', 'templates', file),
        'utf-8'
      );
      expect(content, file).toContain('fsms/<slug>.mmd');
      expectRule(content, file);
    }
  });

  it('states the rule in the tspec skill template and published skill', () => {
    expectRule(FSM_CREATION_RULE, 'FSM_CREATION_RULE');
    expect(FSM_CREATION_RULE, 'FSM_CREATION_RULE').toContain('fsms/<slug>.mmd');
    expect(FSM_CREATION_RULE, 'FSM_CREATION_RULE').toContain('slug=<file-name>');
    expect(FSM_CREATION_RULE, 'FSM_CREATION_RULE').toContain('lifecycle=<terminating|persistent>');
    expectRule(getTspecSkillTemplate().instructions, 'tspec skill template');

    const published = fs.readFileSync(
      path.join(REPO_ROOT, 'skills', 'tspec', 'SKILL.md'),
      'utf-8'
    );
    expectRule(published, 'published tspec skill');
  });

  it('carries the rule in workflow command prompts', () => {
    const templates = [
      ['apply', getOpsxApplyCommandTemplate()],
      ['continue', getOpsxContinueCommandTemplate()],
      ['ff', getOpsxFfCommandTemplate()],
      ['new', getOpsxNewCommandTemplate()],
      ['onboard', getOpsxOnboardCommandTemplate()],
      ['propose', getOpsxProposeCommandTemplate()],
      ['update', getOpsxUpdateCommandTemplate()],
      ['verify', getOpsxVerifyCommandTemplate()],
    ] as const;

    for (const [id, template] of templates) {
      expectRule(template.content, `${id} command`);
    }

    const withoutSkills = getRouterSkillTemplate().references?.['without-skills.md'] ?? '';
    expectRule(withoutSkills, 'router without-skills reference');
  });
});
