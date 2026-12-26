import { describe, expect, it } from 'vitest';

import { PROJECT_ROOT_GUARD } from '../../../src/core/templates/workflows/project-root.js';
import { getRouterSkillTemplate } from '../../../src/core/templates/workflows/router.js';
import { STORE_SELECTION_GUIDANCE } from '../../../src/core/templates/workflows/store-selection.js';
import { HUMAN_REVIEW_GUIDANCE, ORG_SKILL_GUIDANCE } from '../../../src/core/org-authoring-guidance.js';
import {
  generateSkillContent,
  getCommandContents,
  getSkillTemplates,
} from '../../../src/core/shared/skill-generation.js';

/**
 * Regression coverage for #1645, updated for the slimmed shared preflight
 * contract: every workflow still checks `tspec change list --json` before writing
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

  it('has the router check for a root before it treats a request as tspec work', () => {
    expect(getRouterSkillTemplate().instructions).toContain('`tspec change list --json` reports `"root": null`');
  });

  it('warns about an uninitialized project in every deployed opsx command', () => {
    for (const entry of getCommandContents()) {
      expect(entry.body, entry.id).toContain(PROJECT_ROOT_GUARD);
    }
  });

  it('names the machine-readable signal rather than a guess', () => {
    expect(PROJECT_ROOT_GUARD).toContain('tspec change list --json');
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

    expect(autoSelected).toContain('did not name tspec or this skill');
    expect(autoSelected).toContain('answer normally');
    expect(autoSelected).toContain('without mentioning tspec setup');
    expect(autoSelected).not.toContain('tspec init');
    expect(autoSelected).not.toContain('--store <id>');
  });

  it('asks when the user named tspec or this skill, or invoked it by name', () => {
    const explicit = branch('**Explicit tspec request**');

    expect(explicit).toContain('named or invoked tspec/this skill');
    expect(explicit).toContain('stop before writing and ask');
    expect(explicit).toContain('`tspec init`');
    expect(explicit).toContain('`--store <id>`');
    expect(explicit).toContain('continue without tspec');
  });

  it('carries the explicit branch into every deployed opsx command', () => {
    for (const [label, body] of renderedBodies()) {
      if (!label.startsWith('command ')) continue;
      expect(body, label).toContain('**Explicit tspec request**');
      expect(body, label).toContain('stop before writing and ask');
    }
  });

  it('never lets any branch create the root as a side effect', () => {
    expect(PROJECT_ROOT_GUARD).toContain(
      'Never run `tspec init` or create `tspec/` files as a side effect'
    );
  });

  it('contains no obsolete tspec worktree references in deployed workflow templates', () => {
    for (const [label, body] of renderedBodies()) {
      expect(body, label).not.toContain('tspec worktree');
    }
    const router = getSkillTemplates().find(({ workflowId }) => workflowId === 'router')!;
    expect(router.template.instructions).not.toContain('tspec worktree');
  });

  it('precedes every command block and write instruction it guards', () => {
    const writeMarkers = [
      '```', // any command block, whatever the language tag
      'tspec change new',
      'tspec archive',
      'tspec sync',
      'tspec instructions',
      'tspec change validate',
    ];

    for (const [label, body] of renderedBodies()) {
      const guardStart = body.indexOf(PROJECT_ROOT_GUARD);
      expect(guardStart, label).toBeGreaterThanOrEqual(0);

      const frontmatter = /^---\n[\s\S]*?\n---\n/.exec(body)?.[0] ?? '';
      const beforeGuard = body.slice(frontmatter.length, guardStart).replace(ORG_SKILL_GUIDANCE, '').replace(HUMAN_REVIEW_GUIDANCE, '');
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

  it('scopes every deployed skill description to tspec', () => {
    for (const { template, dirName } of getSkillTemplates()) {
      expect(template.description, dirName).toContain('tspec');
    }
  });
});
