import { describe, expect, it } from 'vitest';
import {
  generateSkillContent,
  getCommandTemplates,
  getSkillTemplates,
} from '../../../src/core/shared/skill-generation.js';

const UPDATED_WORKFLOW_IDS = [
  'apply',
  'propose',
  'update',
  'verify',
  'sync',
  'archive',
  'continue',
  'ff',
  'bulk-archive',
] as const;

type WorkflowId = (typeof UPDATED_WORKFLOW_IDS)[number];

interface WorkflowSurfaceExpectation {
  requiredPatterns: RegExp[];
  markdownPreservedPatterns: RegExp[];
}

const EXPECTATIONS: Record<WorkflowId, WorkflowSurfaceExpectation> = {
  apply: {
    requiredPatterns: [
      /spec-driven-org/,
      /tasks\.org/,
      /openspec task list/,
      /openspec task show/,
      /openspec task next --start/,
      /follow any returned guidance/,
      /id:<org-id>/,
      /openspec task evidence .*--result pass --body/,
      /openspec task done/,
      /openspec task reopen/,
      /openspec task ready/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /openspec instructions apply --change "<name>" --json/,
      /Mark the task complete at its returned `sourcePath` and `line`: `- \[ \]` → `- \[x\]`/,
    ],
  },
  propose: {
    requiredPatterns: [
      /spec-driven-org/,
      /proposal\.org/,
      /specs\/<capability-path>\/spec\.org/,
      /tasks\.org/,
      /openspec task create/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /proposal\.md/,
      /specs\/<capability-path>\/spec\.md/,
      /openspec status --change "<name>" --json/,
    ],
  },
  update: {
    requiredPatterns: [
      /spec-driven-org/,
      /\.org/,
      /openspec task edit/,
      /reopen/,
      /Markdown task projections/,
    ],
    markdownPreservedPatterns: [
      /openspec status --change "<name>" --json/,
      /existingOutputPaths/,
    ],
  },
  verify: {
    requiredPatterns: [
      /spec-driven-org/,
      /tasks\.org/,
      /openspec task ready --change "<name>" --json/,
      /specs\/<capability-path>\/spec\.org/,
      /design\.org/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /### Requirement:/,
      /#### Scenario:/,
      /openspec instructions apply --change "<name>" --json/,
    ],
  },
  sync: {
    requiredPatterns: [
      /spec-driven-org/,
      /spec\.org/,
      /openspec sync "<name>"/,
      /openspec archive "<name>"/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /## ADDED Requirements/,
      /openspec validate --specs/,
    ],
  },
  archive: {
    requiredPatterns: [
      /spec-driven-org/,
      /tasks\.org/,
      /openspec task ready --change "<name>" --json/,
      /hard Org evidence gate/,
      /--no-validate/,
      /spec\.org/,
      /retire_capabilities: true/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /openspec list --json/,
      /openspec status --change "<name>" --json/,
      /Artifact rules constrain only/,
    ],
  },
  continue: {
    requiredPatterns: [
      /spec-driven-org/,
      /tasks\.org/,
      /openspec task create/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /openspec status --change "<name>" --json/,
      /Create ONE artifact per invocation/,
    ],
  },
  ff: {
    requiredPatterns: [
      /spec-driven-org/,
      /proposal\.org/,
      /specs\/<capability-path>\/spec\.org/,
      /tasks\.org/,
      /openspec task create/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /openspec new change "<name>"/,
      /openspec status --change "<name>" --json/,
    ],
  },
  'bulk-archive': {
    requiredPatterns: [
      /spec-driven-org/,
      /tasks\.org/,
      /openspec task ready --change "<name>" --json/,
      /spec\.org/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /openspec list --json/,
      /openspec instructions archive/,
    ],
  },
};

describe('workflow skill and command templates preserve Markdown and route Org schemas natively', () => {
  const skillByWorkflow = new Map(
    getSkillTemplates().map((entry) => [
      entry.workflowId,
      generateSkillContent(entry.template, 'Test Target'),
    ])
  );
  const commandByWorkflow = new Map(
    getCommandTemplates().map((entry) => [entry.id, entry.template.content])
  );

  for (const workflowId of UPDATED_WORKFLOW_IDS) {
    const expectation = EXPECTATIONS[workflowId];

    it(`${workflowId}: both Skill and OPSX Command route Org schemas natively without breaking Markdown guidance`, () => {
      const surfaces: Array<[string, string | undefined]> = [
        ['skill', skillByWorkflow.get(workflowId)],
        ['command', commandByWorkflow.get(workflowId)],
      ];

      for (const [surfaceName, body] of surfaces) {
        expect(body, `${workflowId} ${surfaceName} should exist`).toBeDefined();
        for (const pattern of expectation.requiredPatterns) {
          expect(body, `${workflowId} ${surfaceName} missing Org pattern ${pattern}`).toMatch(
            pattern
          );
        }
        for (const pattern of expectation.markdownPreservedPatterns) {
          expect(
            body,
            `${workflowId} ${surfaceName} missing preserved Markdown pattern ${pattern}`
          ).toMatch(pattern);
        }
      }
    });
  }

  it('teaches leaf-v1 rather than plain group headings in propose and continue templates', () => {
    for (const workflowId of ['propose', 'continue'] as const) {
      for (const [surfaceName, body] of [
        ['skill', skillByWorkflow.get(workflowId)],
        ['command', commandByWorkflow.get(workflowId)],
      ] as const) {
        expect(body, `${workflowId} ${surfaceName}`).toContain('leaf-v1');
        expect(body, `${workflowId} ${surfaceName}`).toContain('openspec task check-id');
        expect(body, `${workflowId} ${surfaceName}`).not.toContain('write plain group headings first');
      }
    }
  });
});
