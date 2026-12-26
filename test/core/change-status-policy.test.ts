import { describe, expect, it } from 'vitest';

import {
  buildNextSteps,
  resolveNextStep,
  type ChangeNextStepsInput,
  type ChangeStatusPolicyArtifact,
  type PendingDecision,
} from '../../src/core/change-status-policy.js';

/**
 * `resolveNextStep` is the single source for the one command that moves a
 * change forward. Two surfaces render it: the JSON `nextSteps` sentence
 * (a published agent contract) and the text `Next:` line. These tests pin the
 * sentences verbatim so the split into command + sentence cannot quietly
 * reword the contract, and assert the command is always a substring of the
 * sentence so the two surfaces can never name different commands.
 */
describe('change status policy - next step', () => {
  const artifacts = (
    ...pairs: Array<[string, ChangeStatusPolicyArtifact['status']]>
  ): ChangeStatusPolicyArtifact[] => pairs.map(([id, status]) => ({ id, status }));

  const input = (overrides: Partial<ChangeNextStepsInput> = {}): ChangeNextStepsInput => ({
    changeName: 'add-dark-mode',
    artifactStatuses: artifacts(['proposal', 'done'], ['specs', 'ready'], ['tasks', 'blocked']),
    allArtifactsComplete: false,
    ...overrides,
  });

  describe('an artifact is ready', () => {
    it('names that artifact instructions command', () => {
      expect(resolveNextStep(input())).toEqual({
        command: 'tspec instructions specs --change "add-dark-mode" --json',
        sentence:
          'Run tspec instructions specs --change "add-dark-mode" --json before writing that artifact.',
      });
    });

    it('picks the FIRST ready artifact, not the last', () => {
      // The array arrives in dependency order with the schema's declaration
      // order breaking ties, so first-ready is the artifact to write next.
      const step = resolveNextStep(
        input({
          artifactStatuses: artifacts(
            ['proposal', 'done'],
            ['specs', 'ready'],
            ['design', 'ready']
          ),
        })
      );

      expect(step?.command).toContain('tspec instructions specs ');
      expect(step?.command).not.toContain('design');
    });

    it('never names a skipped artifact', () => {
      // skip_specs artifacts satisfy dependencies but must not be created,
      // so pointing at one would send the author to write a forbidden file.
      const step = resolveNextStep(
        input({
          artifactStatuses: artifacts(
            ['proposal', 'done'],
            ['specs', 'skipped'],
            ['design', 'ready']
          ),
        })
      );

      expect(step?.command).toContain('tspec instructions design ');
      expect(step?.command).not.toContain('specs');
    });

    it('wins over allArtifactsComplete when both could apply', () => {
      const step = resolveNextStep(input({ allArtifactsComplete: true }));

      expect(step?.command).toContain('tspec instructions specs ');
    });
  });

  describe('planning is complete', () => {
    it('names the apply instructions command', () => {
      const step = resolveNextStep(
        input({
          artifactStatuses: artifacts(['proposal', 'done'], ['specs', 'done']),
          allArtifactsComplete: true,
        })
      );

      expect(step).toEqual({
        command: 'tspec instructions apply --change "add-dark-mode" --json',
        sentence:
          'All planning artifacts are complete. Run tspec instructions apply --change "add-dark-mode" --json to inspect implementation progress.',
      });
    });
  });

  describe('store selection', () => {
    it('carries --store in both the command and the sentence', () => {
      for (const allArtifactsComplete of [false, true]) {
        const step = resolveNextStep(
          input({
            artifactStatuses: allArtifactsComplete
              ? artifacts(['proposal', 'done'])
              : artifacts(['proposal', 'ready']),
            allArtifactsComplete,
            storeId: 'team-context',
          })
        );

        // A command that drops the flag resolves against the pointer repo
        // instead of the store the status was read from.
        expect(step?.command).toContain('--store team-context --json');
        expect(step?.sentence).toContain('--store team-context --json');
      }
    });

    it('omits the flag entirely for a repo-local root', () => {
      expect(resolveNextStep(input())?.command).not.toContain('--store');
    });
  });

  describe('no next step', () => {
    it('resolves to undefined when nothing is ready and planning is unfinished', () => {
      const step = resolveNextStep(
        input({
          artifactStatuses: artifacts(['proposal', 'done'], ['specs', 'blocked']),
          allArtifactsComplete: false,
        })
      );

      expect(step).toBeUndefined();
    });

    it('leaves nextSteps empty rather than inventing a step', () => {
      expect(
        buildNextSteps(
          input({
            artifactStatuses: artifacts(['specs', 'blocked']),
            allArtifactsComplete: false,
          })
        )
      ).toEqual([]);
    });
  });

  describe('a decision is pending', () => {
    const pending: PendingDecision = {
      question: 'Keep the dual-reader or break?',
      options: [
        { slug: 'keep-dual-reader', summary: 'Ship both formats this release' },
        { slug: 'break-to-single-format', summary: 'Drop the legacy reader' },
      ],
    };

    it('outranks a ready artifact and a complete plan alike', () => {
      for (const candidate of [
        input(),
        input({ allArtifactsComplete: true }),
        input({ artifactStatuses: artifacts(['proposal', 'ready']) }),
      ]) {
        const step = resolveNextStep({ ...candidate, pendingDecision: pending });

        expect(step?.sentence).toContain('A decision is pending: Keep the dual-reader or break?');
        expect(step?.sentence).not.toContain('instructions');
        expect(step?.sentence).not.toContain('apply');
      }
    });

    it('names every option as a tspec decide command with its summary', () => {
      const step = resolveNextStep(input({ pendingDecision: pending }));

      expect(step?.sentence).toContain(
        'tspec decide keep-dual-reader --change "add-dark-mode" --reason "<why>" — Ship both formats this release'
      );
      expect(step?.sentence).toContain(
        'tspec decide break-to-single-format --change "add-dark-mode" --reason "<why>" — Drop the legacy reader'
      );
      // The command field is the first option, so the text Next: line is runnable.
      expect(step?.command).toBe('tspec decide keep-dual-reader --change "add-dark-mode" --reason "<why>"');
    });

    it('collapses newlines so JSON next and text Next: stay on one line', () => {
      const multilinePending: PendingDecision = {
        question: 'Keep the dual-reader\nor break?',
        options: [{ slug: 'keep-dual-reader', summary: 'Ship both\nformats' }],
      };
      const step = resolveNextStep(input({ pendingDecision: multilinePending }));

      expect(step?.sentence).not.toContain('\n');
      expect(step?.sentence).toContain('Keep the dual-reader or break?');
      expect(step?.sentence).toContain('Ship both formats');
      expect(buildNextSteps(input({ pendingDecision: multilinePending }))).toEqual([step!.sentence]);
    });

    it('carries --store in pending decision commands when storeId is set', () => {
      const step = resolveNextStep(input({ pendingDecision: pending, storeId: 'team-context' }));

      expect(step?.command).toBe(
        'tspec decide keep-dual-reader --change "add-dark-mode" --store team-context --reason "<why>"'
      );
      expect(step?.sentence).toContain('--store team-context --reason "<why>"');
    });

    it('falls back to the pending listing when no option carries a slug', () => {
      const step = resolveNextStep({
        ...input(),
        pendingDecision: { question: 'Which schema?', options: [] },
      });

      expect(step?.command).toBe('tspec decide --change "add-dark-mode" --pending');
      expect(step?.sentence).toBe(
        'A decision is pending: Which schema? Run tspec decide --change "add-dark-mode" --pending to inspect it.'
      );
    });
  });

  describe('a research reverification blocker is active', () => {
    const blocker = {
      roots: ['4e946e50-068a-4f76-a34a-a2a89c09e5e9'],
      reasons: ['derived_needs_reverification', 'refuted_dependency'],
    };

    it('outranks a ready artifact and a complete plan alike', () => {
      for (const candidate of [
        input(),
        input({ allArtifactsComplete: true }),
        input({ artifactStatuses: artifacts(['proposal', 'ready']) }),
      ]) {
        const step = resolveNextStep({ ...candidate, researchBlocker: blocker });

        expect(step?.command).toBe(
          'tspec research diagnostics --viewer "<viewer>" --closure-root 4e946e50-068a-4f76-a34a-a2a89c09e5e9 --json'
        );
        expect(step?.sentence).toContain('Research support chain requires reverification');
        expect(step?.sentence).toContain('derived_needs_reverification, refuted_dependency');
        expect(step?.sentence).toContain(step!.command);
        expect(step?.sentence).not.toContain('instructions');
      }
    });

    it('ranks below a pending decision', () => {
      const pending: PendingDecision = {
        question: 'Approve the scope revision?',
        options: [{ slug: 'approve-scope', summary: 'Accept the revised scope' }],
      };
      const step = resolveNextStep({
        ...input(),
        pendingDecision: pending,
        researchBlocker: blocker,
      });

      expect(step?.command).toBe(
        'tspec decide approve-scope --change "add-dark-mode" --reason "<why>"'
      );
      expect(step?.sentence).not.toContain('research diagnostics');
    });

    it('carries --store and advances once the blocker clears', () => {
      const blocked = resolveNextStep(
        input({ researchBlocker: blocker, storeId: 'team-context' })
      );
      expect(blocked?.command).toBe(
        'tspec research diagnostics --viewer "<viewer>" --closure-root 4e946e50-068a-4f76-a34a-a2a89c09e5e9 --store team-context --json'
      );

      const cleared = resolveNextStep(input({ storeId: 'team-context' }));
      expect(cleared?.command).toBe(
        'tspec instructions specs --change "add-dark-mode" --store team-context --json'
      );
      expect(cleared?.sentence).not.toContain('reverification');
    });
  });

  describe('buildNextSteps stays the published contract', () => {
    it('is exactly the resolved sentence, one entry', () => {
      for (const candidate of [
        input(),
        input({ artifactStatuses: artifacts(['proposal', 'done']), allArtifactsComplete: true }),
        input({ storeId: 'team-context' }),
      ]) {
        const step = resolveNextStep(candidate);
        const steps = buildNextSteps(candidate);

        expect(steps).toEqual([step!.sentence]);
        // The rendered `Next:` line must be quotable from the JSON sentence.
        expect(steps[0]).toContain(step!.command);
      }
    });
  });
});
