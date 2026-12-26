import { describe, expect, it } from 'vitest';
import {
  generateSkillContent,
  getCommandTemplates,
  getSkillTemplates,
} from '../../../src/core/shared/skill-generation.js';
import { getApplyChangeSkillTemplate } from '../../../src/core/templates/workflows/apply-change.js';
import { getArchiveChangeSkillTemplate } from '../../../src/core/templates/workflows/archive-change.js';
import { getBulkArchiveChangeSkillTemplate } from '../../../src/core/templates/workflows/bulk-archive-change.js';
import { getContinueChangeSkillTemplate } from '../../../src/core/templates/workflows/continue-change.js';
import { getFfChangeSkillTemplate } from '../../../src/core/templates/workflows/ff-change.js';
import { getNewChangeSkillTemplate } from '../../../src/core/templates/workflows/new-change.js';
import { getOnboardSkillTemplate } from '../../../src/core/templates/workflows/onboard.js';
import { getOpsxProposeSkillTemplate } from '../../../src/core/templates/workflows/propose.js';
import { getRouterSkillTemplate } from '../../../src/core/templates/workflows/router.js';
import { getSyncSpecsSkillTemplate } from '../../../src/core/templates/workflows/sync-specs.js';
import { getUpdateChangeSkillTemplate } from '../../../src/core/templates/workflows/update-change.js';
import { getVerifyChangeSkillTemplate } from '../../../src/core/templates/workflows/verify-change.js';

function buildSkillByWorkflow(): Map<string, string> {
  return new Map([
    ['apply', generateSkillContent(getApplyChangeSkillTemplate(), 'Test Target')],
    ['propose', generateSkillContent(getOpsxProposeSkillTemplate(), 'Test Target')],
    ['update', generateSkillContent(getUpdateChangeSkillTemplate(), 'Test Target')],
    ['verify', generateSkillContent(getVerifyChangeSkillTemplate(), 'Test Target')],
    ['sync', generateSkillContent(getSyncSpecsSkillTemplate(), 'Test Target')],
    ['archive', generateSkillContent(getArchiveChangeSkillTemplate(), 'Test Target')],
    ['continue', generateSkillContent(getContinueChangeSkillTemplate(), 'Test Target')],
    ['ff', generateSkillContent(getFfChangeSkillTemplate(), 'Test Target')],
    ['bulk-archive', generateSkillContent(getBulkArchiveChangeSkillTemplate(), 'Test Target')],
    ['new', generateSkillContent(getNewChangeSkillTemplate(), 'Test Target')],
    ['onboard', generateSkillContent(getOnboardSkillTemplate(), 'Test Target')],
  ]);
}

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
      /tspec task tree/,
      /tspec task show/,
      /tspec task next --start/,
      /follow any returned guidance/,
      /id:<org-id>/,
      /tspec task evidence .*--result pass --body/,
      /--criteria\` or add them first via \`tspec task edit <id> --criteria/,
      /tspec task submit/,
      /tspec task accept/,
      /tspec task reopen/,
      /tspec task ready/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /tspec instructions apply --change "<name>" --json/,
      /Mark the task complete at its returned `sourcePath` and `line`: `- \[ \]` → `- \[x\]`/,
    ],
  },
  propose: {
    requiredPatterns: [
      /spec-driven-org/,
      /proposal\.org/,
      /specs\/<capability-path>\/spec\.org/,
      /tasks\.org/,
      /tspec task create/,
      /--title "<text>"/,
      /--id <position>/,
      /--before\/--after id:<orgId>/,
      /Only a reference to an existing task by position number/,
      /--preview-hash <hash> --json/,
      /--body\` is only for \`tspec task evidence\`/,
      /details\.orgId/,
      /tspec task tree --identity-ids --json/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /proposal\.md/,
      /specs\/<capability-path>\/spec\.md/,
      /tspec status --change "<name>" --json/,
    ],
  },
  update: {
    requiredPatterns: [
      /spec-driven-org/,
      /\.org/,
      /tspec task edit/,
      /--title "<text>"/,
      /--id <position>/,
      /Only a reference to an existing task by position number/,
      /--preview-hash <hash> --json/,
      /details\.orgId/,
      /reopen/,
      /Markdown task projections/,
    ],
    markdownPreservedPatterns: [
      /tspec status --change "<name>" --json/,
      /existingOutputPaths/,
    ],
  },
  verify: {
    requiredPatterns: [
      /spec-driven-org/,
      /tasks\.org/,
      /tspec task ready --change "<name>" --json/,
      /specs\/<capability-path>\/spec\.org/,
      /design\.org/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /### Requirement:/,
      /#### Scenario:/,
      /tspec instructions apply --change "<name>" --json/,
    ],
  },
  sync: {
    requiredPatterns: [
      /spec-driven-org/,
      /spec\.org/,
      /tspec sync "<name>"/,
      /tspec archive "<name>"/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /## ADDED Requirements/,
      /tspec spec validate --all/,
    ],
  },
  archive: {
    requiredPatterns: [
      /spec-driven-org/,
      /tasks\.org/,
      /tspec task ready --change "<name>" --json/,
      /hard Org evidence gate/,
      /--no-validate/,
      /spec\.org/,
      /retire_capabilities: true/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /tspec change list --json/,
      /tspec status --change "<name>" --json/,
      /Artifact rules constrain only/,
    ],
  },
  continue: {
    requiredPatterns: [
      /spec-driven-org/,
      /tasks\.org/,
      /tspec task create/,
      /--title "<text>"/,
      /--id <position>/,
      /--before\/--after id:<orgId>/,
      /Only a reference to an existing task by position number/,
      /--preview-hash <hash> --json/,
      /--body\` is only for \`tspec task evidence\`/,
      /details\.orgId/,
      /tspec task tree --identity-ids --json/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /tspec status --change "<name>" --json/,
      /Create ONE artifact per invocation/,
    ],
  },
  ff: {
    requiredPatterns: [
      /spec-driven-org/,
      /proposal\.org/,
      /specs\/<capability-path>\/spec\.org/,
      /tasks\.org/,
      /tspec task create/,
      /--title "<text>"/,
      /--id <position>/,
      /--before\/--after id:<orgId>/,
      /Only a reference to an existing task by position number/,
      /--preview-hash <hash> --json/,
      /--body\` is only for \`tspec task evidence\`/,
      /details\.orgId/,
      /tspec task tree --identity-ids --json/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /tspec change new "<name>"/,
      /tspec status --change "<name>" --json/,
    ],
  },
  'bulk-archive': {
    requiredPatterns: [
      /spec-driven-org/,
      /tasks\.org/,
      /tspec task ready --change "<name>" --json/,
      /spec\.org/,
      /tasks\.md/,
    ],
    markdownPreservedPatterns: [
      /tspec change list --json/,
      /tspec instructions archive/,
    ],
  },
};

describe('workflow skill and command templates preserve Markdown and route Org schemas natively', () => {
  const skillByWorkflow = buildSkillByWorkflow();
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

  it('teaches workflow-v1 rather than plain group headings in propose and continue templates', () => {
    for (const workflowId of ['propose', 'continue'] as const) {
      for (const [surfaceName, body] of [
        ['skill', skillByWorkflow.get(workflowId)],
        ['command', commandByWorkflow.get(workflowId)],
      ] as const) {
        expect(body, `${workflowId} ${surfaceName}`).toContain('workflow-v1');
        expect(body, `${workflowId} ${surfaceName}`).toContain('tspec task check-id');
        expect(body, `${workflowId} ${surfaceName}`).not.toContain('write plain group headings first');
      }
    }
  });
});

describe('workflow templates require Org syntax for .org change documents', () => {
  const ORG_GUIDANCE_WORKFLOWS = [
    'apply',
    'propose',
    'update',
    'continue',
    'ff',
    'new',
    'onboard',
  ] as const;

  const skillByWorkflow = buildSkillByWorkflow();
  const commandByWorkflow = new Map(
    getCommandTemplates().map((entry) => [entry.id, entry.template.content])
  );

  for (const workflowId of ORG_GUIDANCE_WORKFLOWS) {
    it(`${workflowId}: skill and command require Org syntax and prohibit Markdown`, () => {
      for (const [surfaceName, body] of [
        ['skill', skillByWorkflow.get(workflowId)],
        ['command', commandByWorkflow.get(workflowId)],
      ] as const) {
        expect(body, `${workflowId} ${surfaceName} should exist`).toBeDefined();
        expect(body, `${workflowId} ${surfaceName}`).toContain('MUST use Org syntax');
        expect(body, `${workflowId} ${surfaceName}`).toContain('never use Markdown syntax');
        expect(body, `${workflowId} ${surfaceName}`).toContain('syntaxHint');
      }
    });
  }

  it('sync and router references carry the same Org syntax requirement', () => {
    const syncSkill = skillByWorkflow.get('sync') ?? '';
    const syncCommand = commandByWorkflow.get('sync') ?? '';
    for (const [surfaceName, body] of [
      ['sync skill', syncSkill],
      ['sync command', syncCommand],
    ] as const) {
      expect(body, surfaceName).toContain('Write every merged main spec in Org syntax');
      expect(body, surfaceName).toContain('never use Markdown syntax');
    }

    expect(getSkillTemplates().map((entry) => entry.dirName)).toEqual(['tspec']);
    const refs = getRouterSkillTemplate().references;
    expect(refs).toBeDefined();
    const withoutSkills = refs?.['without-skills.md'] ?? '';
    expect(withoutSkills).toContain('follow the returned `syntaxHint`');
    expect(withoutSkills).toContain('never Markdown syntax');
    const answers = refs?.['answers.md'] ?? '';
    expect(answers).toContain('every `.org` change document uses Org syntax');
    expect(answers).toContain('never Markdown syntax');
  });
});
