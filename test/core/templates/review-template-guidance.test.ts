import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadSchema } from '../../../src/core/artifact-graph/schema.js';
import { OrgDocument, readOrgDelta } from '../../../src/core/parsers/org-structure.js';
import {
  getOpsxApplyCommandTemplate,
  getOpsxProposeCommandTemplate,
  getOpsxVerifyCommandTemplate,
  getTspecSkillTemplate,
} from '../../../src/core/templates/skill-templates.js';
import { runCLI } from '../../helpers/run-cli.js';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const ORG_SCHEMA_PATH = path.join(REPO_ROOT, 'schemas', 'spec-driven-org', 'schema.yaml');
const TEMPLATES_DIR = path.join(REPO_ROOT, 'schemas', 'spec-driven-org', 'templates');

function artifactInstruction(id: string): string {
  const schema = loadSchema(ORG_SCHEMA_PATH);
  if (id === 'apply') return schema.apply?.instruction ?? '';
  return schema.artifacts.find(artifact => artifact.id === id)?.instruction ?? '';
}

describe('spec-driven-org human review template guidance', () => {
  it('keeps schema instructions, Skill, and command instructions aligned on review sections and 方案', async () => {
    const proposalInstruction = artifactInstruction('proposal');
    for (const heading of ['Intent', 'Scope', 'Permissions Requested', 'Acceptance']) {
      expect(proposalInstruction).toContain(`~${heading}~`);
    }

    const specsInstruction = artifactInstruction('specs');
    for (const heading of ['Constraints', 'Known Information', 'Authorization Needs', 'Acceptance']) {
      expect(specsInstruction).toContain(`~${heading}~`);
    }
    expect(artifactInstruction('design')).toContain('~方案~');
    expect(artifactInstruction('apply')).toContain('~proposal.org~ only as background');

    const guidanceSurfaces = [
      artifactInstruction('proposal'),
      artifactInstruction('specs'),
      artifactInstruction('design'),
      artifactInstruction('apply'),
      getTspecSkillTemplate().instructions,
      getOpsxProposeCommandTemplate().content,
      getOpsxApplyCommandTemplate().content,
      getOpsxVerifyCommandTemplate().content,
    ];
    for (const text of guidanceSurfaces) {
      expect(text).not.toContain('Technical Trade-offs');
      expect(text).not.toMatch(/technical trade-offs/i);
      expect(text).toContain('torcho-core');
    }

    expect(getTspecSkillTemplate().instructions).toContain('方案');
    expect(getTspecSkillTemplate().instructions).toContain('Permissions Requested');
    expect(getTspecSkillTemplate().instructions).toContain('Known Information');
    expect(getTspecSkillTemplate().instructions).toContain('MyConf');
    expect(getOpsxProposeCommandTemplate().content).toContain('方案');
    expect(getOpsxVerifyCommandTemplate().content).toContain('方案');

    const publishedSkill = await fs.readFile(path.join(REPO_ROOT, 'skills', 'tspec', 'SKILL.md'), 'utf8');
    expect(publishedSkill).toContain('方案');
    expect(publishedSkill).toContain('Permissions Requested');
    expect(publishedSkill).toContain('Known Information');
  });

  describe('filled package templates', () => {
    let tempRoot: string;
    let changeDir: string;

    beforeEach(async () => {
      tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-review-templates-'));
      const init = await runCLI(['init', '--tools', 'none'], { cwd: tempRoot });
      expect(init.exitCode, init.stdout + init.stderr).toBe(0);
      const created = await runCLI(
        ['new', 'change', 'review-template-check', '--schema', 'spec-driven-org', '--json'],
        { cwd: tempRoot }
      );
      expect(created.exitCode, created.stdout + created.stderr).toBe(0);
      changeDir = path.join(tempRoot, 'tspec', 'changes', 'review-template-check');

      const proposal = (await fs.readFile(path.join(TEMPLATES_DIR, 'proposal.org'), 'utf8'))
        .replace(
          '# Explain why this change is needed.',
          'Users need reviewable scope and permission requests before release automation runs.'
        )
        .replace(
          '# Describe the user-visible changes and call out breaking changes.',
          '- Add reviewable intent, scope, permission, and acceptance sections.'
        )
        .replace(
          '# State the desired outcome and human intent for review.',
          'Deliver a release summary that a human reviewer can approve explicitly.'
        )
        .replace(
          '# State covered scope and its boundary relative to other changes for the same requirement.',
          'Only summarize release notes inside the local repository.'
        )
        .replace(
          '# List actions, resources, scopes, approvers, and trusted authorization sources, plus the adjudicator and ~reject~ or ~pause~ policy for uncovered requests; requests and facts never grant permission.',
          '- Read local release notes from the repository workspace; no external write permission is requested.'
        )
        .replace(
          '# State verification means and matching Spec Requirement/Scenario names, and bind human confirmation to a content version without treating it as runtime permission.',
          '- Run ~tspec change validate review-template-check --strict~ and verify ~Requirement: Release summary~ and ~Scenario: Summary generated~.'
        );
      await fs.writeFile(path.join(changeDir, 'proposal.org'), proposal);

      const design = (await fs.readFile(path.join(TEMPLATES_DIR, 'design.org'), 'utf8')).replace(
        '# Describe the general approach: qualitative, process, or technical decisions, alternatives, and rationale.',
        'Compare a manual review checklist with a scripted summary; choose the scripted summary for repeatable evidence.'
      );
      await fs.writeFile(path.join(changeDir, 'design.org'), design);

      const spec = (await fs.readFile(path.join(TEMPLATES_DIR, 'spec.org'), 'utf8'))
        .replace(
          '# Include Purpose only for a new capability.',
          'Defines reviewable release summaries without granting deployment permission.'
        )
        .replace('Example requirement', 'Release summary')
        .replace(
          'The system SHALL describe the behavior using native Org prose.',
          'The system SHALL produce a release summary from local release notes.'
        )
        .replace('Example outcome', 'Summary generated');
      await fs.mkdir(path.join(changeDir, 'specs', 'release-summary'), { recursive: true });
      await fs.writeFile(path.join(changeDir, 'specs', 'release-summary', 'spec.org'), spec);
    });

    afterEach(async () => {
      await fs.rm(tempRoot, { recursive: true, force: true });
    });

    it('passes strict change validation and returns the updated schema instructions', async () => {
      const proposalDoc = new OrgDocument(await fs.readFile(path.join(changeDir, 'proposal.org'), 'utf8'));
      for (const heading of ['Intent', 'Scope', 'Permissions Requested', 'Acceptance']) {
        const section = proposalDoc.section(heading);
        expect(section).toBeDefined();
        expect(proposalDoc.body(section!)).not.toBe('');
      }

      const deltaText = await fs.readFile(
        path.join(changeDir, 'specs', 'release-summary', 'spec.org'),
        'utf8'
      );
      expect(readOrgDelta(deltaText).added.map(block => block.name)).toEqual(['Release summary']);

      const result = await runCLI(
        ['change', 'validate', 'review-template-check', '--strict', '--json'],
        { cwd: tempRoot }
      );
      expect(result.exitCode, result.stdout + result.stderr).toBe(0);
      const payload = JSON.parse(result.stdout);
      expect(payload.items[0]).toMatchObject({ valid: true, issues: [] });

      const instructions = await runCLI(
        ['instructions', 'design', '--change', 'review-template-check', '--full', '--json'],
        { cwd: tempRoot }
      );
      expect(instructions.exitCode, instructions.stdout + instructions.stderr).toBe(0);
      expect(JSON.parse(instructions.stdout).instruction).toContain('~方案~');
    });

    it('keeps default instructions output to a short --full pointer', async () => {
      const compact = await runCLI(
        ['instructions', 'proposal', '--change', 'review-template-check', '--json'],
        { cwd: tempRoot }
      );
      expect(compact.exitCode, compact.stdout + compact.stderr).toBe(0);
      const compactJson = JSON.parse(compact.stdout);
      expect(compactJson.hint).toContain('--full');
      expect(compactJson.instruction).toBeUndefined();
      expect(compactJson.template).toBeUndefined();

      const expanded = await runCLI(
        ['instructions', 'proposal', '--change', 'review-template-check', '--full', '--json'],
        { cwd: tempRoot }
      );
      expect(expanded.exitCode, expanded.stdout + expanded.stderr).toBe(0);
      const expandedJson = JSON.parse(expanded.stdout);
      expect(expandedJson.instruction).toContain('Permissions Requested');
      expect(expandedJson.template).toContain('* Intent');
    });

    it('still fails strict validation when a template requirement loses its outcome', async () => {
      const specPath = path.join(changeDir, 'specs', 'release-summary', 'spec.org');
      const spec = await fs.readFile(specPath, 'utf8');
      await fs.writeFile(
        specPath,
        spec.replace('- *THEN* the output lists *required* artifacts and identifies /optional/ artifacts.', '- Observe the output.')
      );

      const result = await runCLI(
        ['change', 'validate', 'review-template-check', '--strict', '--json'],
        { cwd: tempRoot }
      );
      expect(result.exitCode).toBe(1);
    });
  });
});
