import { describe, expect, it } from 'vitest';

import { PROJECT_ROOT_GUARD } from '../../../src/core/templates/workflows/project-root.js';
import { STORE_SELECTION_GUIDANCE } from '../../../src/core/templates/workflows/store-selection.js';
import { getFeedbackSkillTemplate } from '../../../src/core/templates/skill-templates.js';
import {
  generateSkillContent,
  getCommandContents,
  getSkillTemplates,
} from '../../../src/core/shared/skill-generation.js';

/**
 * Regression coverage for #1645, updated for the slimmed shared preflight
 * contract: every workflow still checks `openspec list --json` before writing
 * and distinguishes uninitialized repos, unregistered declared stores,
 * auto-selected triggers, and explicit requests without repeating multi-KB prose.
 */
const workflowSkills = () => getSkillTemplates().filter(({ workflowId }) => workflowId !== 'router');

describe('project root guard', () => {
  /** One bullet of the no-root branch list, from its anchor to the next. */
  function branch(anchor: string): string {
    const start = PROJECT_ROOT_GUARD.indexOf(anchor);
    expect(start, `${anchor} is missing`).toBeGreaterThanOrEqual(0);
    const next = PROJECT_ROOT_GUARD.indexOf('\n- ', start);
    return PROJECT_ROOT_GUARD.slice(start, next === -1 ? undefined : next);
  }

  // Both surfaces, rendered exactly as they ship.
  function renderedBodies(): Array<[string, string]> {
    return [
      ...workflowSkills().map(
        ({ template, dirName }): [string, string] => [
          `skill ${dirName}`,
          generateSkillContent(template, 'PARITY-BASELINE'),
        ]
      ),
      ...getCommandContents().map(
        (entry): [string, string] => [`command ${entry.id}`, entry.body]
      ),
    ];
  }

  it('keeps the shared store-selection and project-root guards concise', () => {
    const lines = PROJECT_ROOT_GUARD.split('\n').filter((line) => line.trim().length > 0);
    expect(lines.length).toBeLessThanOrEqual(5);

    const combinedBytes =
      Buffer.byteLength(STORE_SELECTION_GUIDANCE, 'utf8') +
      Buffer.byteLength(PROJECT_ROOT_GUARD, 'utf8');
    expect(combinedBytes).toBeLessThan(1500);
  });

  it('warns about an uninitialized project in every deployed skill', () => {
    for (const { template, dirName } of workflowSkills()) {
      const content = generateSkillContent(template, 'PARITY-BASELINE');
      expect(content, dirName).toContain(PROJECT_ROOT_GUARD);
    }
  });

  it('has the router check for a root before it treats a request as OpenSpec work', () => {
    const router = getSkillTemplates().find(({ workflowId }) => workflowId === 'router')!;
    expect(router.template.instructions).toContain('`openspec list --json` reports `"root": null`');
  });

  it('warns about an uninitialized project in every deployed opsx command', () => {
    for (const entry of getCommandContents()) {
      expect(entry.body, entry.id).toContain(PROJECT_ROOT_GUARD);
    }
  });

  // Feedback files a GitHub issue through `openspec feedback`; it never reads
  // or writes a root, so it ships outside both registries and carries neither
  // the store teaching nor this guard.
  it('leaves the rootless feedback skill alone', () => {
    expect(getFeedbackSkillTemplate().instructions).not.toContain('**Project check:**');
    expect(getFeedbackSkillTemplate().instructions).not.toContain('**Store selection:**');
  });

  it('names the machine-readable signal rather than a guess', () => {
    expect(PROJECT_ROOT_GUARD).toContain('openspec list --json');
    expect(PROJECT_ROOT_GUARD).toContain('with `--store <id>` if a store is selected');
    expect(PROJECT_ROOT_GUARD).toContain('`"root": null`');
    expect(PROJECT_ROOT_GUARD).toContain('a non-zero exit with `"root": null` is normal');
  });

  it('does not mistake an unregistered declared store for an uninitialized project', () => {
    expect(PROJECT_ROOT_GUARD).toContain('starts with `Declared in`');
    expect(PROJECT_ROOT_GUARD).toContain('Invalid store declaration in');
    expect(PROJECT_ROOT_GUARD).toContain('stop before writing');
    expect(PROJECT_ROOT_GUARD).toContain('`message` and `fix`');
    expect(PROJECT_ROOT_GUARD.indexOf('starts with `Declared in`')).toBeLessThan(
      PROJECT_ROOT_GUARD.indexOf('**Auto-selected**')
    );
  });

  it('gets out of the way when it selected itself', () => {
    const autoSelected = branch('**Auto-selected**');

    expect(autoSelected).toContain('did not name OpenSpec or this skill');
    expect(autoSelected).toContain('answer normally');
    expect(autoSelected).toContain('without mentioning OpenSpec setup');
    expect(autoSelected).not.toContain('openspec init');
    expect(autoSelected).not.toContain('--store <id>');
  });

  it('asks when the user named OpenSpec or this skill, or invoked it by name', () => {
    const explicit = branch('**Explicit OpenSpec request**');

    expect(explicit).toContain('named or invoked OpenSpec/this skill');
    expect(explicit).toContain('stop before writing and ask');
    expect(explicit).toContain('`openspec init`');
    expect(explicit).toContain('`--store <id>`');
    expect(explicit).toContain('continue without OpenSpec');
  });

  it('carries the explicit branch into every deployed opsx command', () => {
    for (const [label, body] of renderedBodies()) {
      if (!label.startsWith('command ')) continue;
      expect(body, label).toContain('**Explicit OpenSpec request**');
      expect(body, label).toContain('stop before writing and ask');
    }
  });

  it('never lets any branch create the root as a side effect', () => {
    expect(PROJECT_ROOT_GUARD).toContain(
      'Never run `openspec init` or create `openspec/` files as a side effect'
    );
  });

  it('contains no obsolete openspec worktree references in deployed workflow templates', () => {
    for (const [label, body] of renderedBodies()) {
      expect(body, label).not.toContain('openspec worktree');
    }
    const router = getSkillTemplates().find(({ workflowId }) => workflowId === 'router')!;
    expect(router.template.instructions).not.toContain('openspec worktree');
  });

  it('precedes every command block and write instruction it guards', () => {
    const writeMarkers = [
      '```', // any command block, whatever the language tag
      'openspec new change',
      'openspec archive',
      'openspec sync',
      'openspec instructions',
      'openspec validate',
    ];

    for (const [label, body] of renderedBodies()) {
      const guardStart = body.indexOf(PROJECT_ROOT_GUARD);
      expect(guardStart, label).toBeGreaterThanOrEqual(0);

      const frontmatter = /^---\n[\s\S]*?\n---\n/.exec(body)?.[0] ?? '';
      const beforeGuard = body.slice(frontmatter.length, guardStart);
      for (const marker of writeMarkers) {
        expect(beforeGuard, `${label} runs "${marker}" before the project check`).not.toContain(
          marker
        );
      }
    }
  });

  it('sits directly under the store-selection guidance', () => {
    for (const [label, body] of renderedBodies()) {
      const storeStart = body.indexOf(STORE_SELECTION_GUIDANCE);
      expect(storeStart, label).toBeGreaterThanOrEqual(0);
      expect(body.indexOf(PROJECT_ROOT_GUARD), label).toBe(
        storeStart + STORE_SELECTION_GUIDANCE.length + '\n\n'.length
      );
    }
  });

  it('scopes every deployed skill description to OpenSpec', () => {
    for (const { template, dirName } of getSkillTemplates()) {
      expect(template.description, dirName).toContain('OpenSpec');
    }
  });
});
