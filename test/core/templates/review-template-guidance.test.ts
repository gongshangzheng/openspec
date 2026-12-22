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
const REQUIREMENT_ID = '11111111-1111-4111-8111-111111111111';

function artifactInstruction(id: string): string {
  const schema = loadSchema(ORG_SCHEMA_PATH);
  if (id === 'apply') return schema.apply?.instruction ?? '';
  return schema.artifacts.find(artifact => artifact.id === id)?.instruction ?? '';
}

function fillProposalTemplate(template: string): string {
  return template
    .replace(
      '# Explain why this change is needed.',
      'Users need a reviewable release authorization path before automation runs.'
    )
    .replace(
      '# Describe the user-visible changes and call out breaking changes.',
      '- Add a reviewed release authorization path for staging deployments.'
    )
    .replace(
      '# Only with review_contract: true: the desired outcome and human intent.',
      'Ship a reviewed authorization path that a human can explicitly approve.'
    )
    .replace(
      '# Only with review_contract: true: covered scope and its boundary relative to other Changes.',
      'Only staging release automation; production deployment stays out of scope.'
    )
    .replace(
      '# Only with review_contract: true: actions, resources, scopes, approvers, trusted authorization source, adjudicator, and ~reject~ or ~pause~ policy; requests never grant permission.',
      '- Request deploy on staging cluster from release-owner through ~torcho-core~; adjudicator is maintainer with ~pause~ policy.'
    )
    .replace(
      '# Only with review_contract: true: verification means, matching Spec Requirement/Scenario names, and a content version for confirmation; never runtime permission.',
      '- Run ~tspec change validate review-template-check --strict~ and verify ~Requirement: Reviewed release authorization~ with ~Scenario: Reviewed release authorization applies~.'
    );
}

function fillMinimalProposalTemplate(template: string): string {
  return template
    .replace(
      '# Explain why this change is needed.',
      'Users need a reviewable release authorization path before automation runs.'
    )
    .replace(
      '# Describe the user-visible changes and call out breaking changes.',
      '- Add a reviewed release authorization path for staging deployments.'
    );
}

function fillDesignTemplate(template: string): string {
  return template.replace(
    '# Describe the general approach: qualitative, process, or technical decisions, alternatives, and rationale.',
    'Compare a manual checklist with a scripted summary; choose the scripted summary for repeatable evidence.'
  );
}

function fillSpecTemplate(template: string): string {
  return template
    .replace(
      '# Include Purpose only for a new capability.',
      'Define reviewed release authorization for staging deployments.'
    )
    .replace(
      '** Requirement: Example requirement',
      [
        '** Requirement: Reviewed release authorization',
        ':PROPERTIES:',
        ':KNOWN_INFORMATION: cluster=staging; source=ops-record-7',
        ':AUTHORIZATION_NEEDS: action=deploy; resource=cluster; scope=staging; approver=release-owner; authorization_source=torcho-core; version=req-v1; adjudicator=maintainer; policy=pause',
        ':ACCEPTANCE: verify=tspec change validate; scenario=Reviewed release authorization applies',
        ':END:',
      ].join('\n')
    )
    .replace(
      'The system SHALL describe the behavior using native Org prose.',
      'The system SHALL request authorization before deploying.'
    )
    .replace('Example outcome', 'Reviewed release authorization applies')
    .replace('Example constraint', 'Staging only')
    .replace('Constraint enforced', 'Outside scope rejected');
}

function proposalReviewSections(proposal: string): Array<{ heading: string; body: string }> {
  const doc = new OrgDocument(proposal);
  return ['Intent', 'Scope', 'Permissions Requested', 'Acceptance'].map((heading) => ({
    heading,
    body: doc.body(doc.section(heading)!),
  }));
}

describe('spec-driven-org human review template guidance', () => {
  it('keeps schema instructions, Skill, and command instructions aligned on opt-in review fields and 方案', async () => {
    const proposalInstruction = artifactInstruction('proposal');
    expect(proposalInstruction).toContain('~review_contract: true~');
    expect(proposalInstruction).toContain('~requirement_refs~');
    expect(proposalInstruction).toContain('~tspec/requirements/requirements.org~');
    for (const heading of ['Intent', 'Scope', 'Permissions Requested', 'Acceptance']) {
      expect(proposalInstruction).toContain(`~${heading}~`);
    }

    const specsInstruction = artifactInstruction('specs');
    expect(specsInstruction).toContain('~** Constraint: <name>~');
    expect(specsInstruction).toContain('~review_contract: true~');
    expect(specsInstruction).toContain(':KNOWN_INFORMATION:');
    expect(specsInstruction).toContain(':AUTHORIZATION_NEEDS:');
    expect(specsInstruction).toContain(':ACCEPTANCE:');
    expect(specsInstruction).toMatch(/Never add unknown level-one sections/);
    expect(artifactInstruction('design')).toContain('~方案~');
    expect(artifactInstruction('apply')).toContain('~proposal.org~ only as background');
    expect(artifactInstruction('tasks')).toContain('~requirement_refs~');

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
    expect(getTspecSkillTemplate().instructions).toContain('requirement_refs');
    expect(getTspecSkillTemplate().instructions).toContain('tspec/requirements/requirements.org');
    expect(getTspecSkillTemplate().instructions).toContain('review_contract: true');
    expect(getOpsxProposeCommandTemplate().content).toContain('requirement_refs');
    expect(getOpsxProposeCommandTemplate().content).toContain('tspec/requirements/requirements.org');
    expect(getOpsxVerifyCommandTemplate().content).toContain('方案');

    const publishedSkill = await fs.readFile(path.join(REPO_ROOT, 'skills', 'tspec', 'SKILL.md'), 'utf8');
    expect(publishedSkill).toContain('方案');
    expect(publishedSkill).toContain('Permissions Requested');
    expect(publishedSkill).toContain('requirement_refs');
    expect(publishedSkill).toContain('tspec/requirements/requirements.org');
  });

  describe('filled package templates', () => {
    let tempRoot: string;
    let changeDir: string;
    let capacityDir: string;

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
      capacityDir = path.join(changeDir, 'specs', 'release-summary');
      await fs.mkdir(capacityDir, { recursive: true });

      await fs.writeFile(
        path.join(changeDir, 'proposal.org'),
        fillProposalTemplate(await fs.readFile(path.join(TEMPLATES_DIR, 'proposal.org'), 'utf8'))
      );
      await fs.writeFile(
        path.join(changeDir, 'design.org'),
        fillDesignTemplate(await fs.readFile(path.join(TEMPLATES_DIR, 'design.org'), 'utf8'))
      );
      await fs.writeFile(
        path.join(capacityDir, 'spec.org'),
        fillSpecTemplate(await fs.readFile(path.join(TEMPLATES_DIR, 'spec.org'), 'utf8'))
      );
    });

    afterEach(async () => {
      await fs.rm(tempRoot, { recursive: true, force: true });
    });

    it('passes strict validation for an ordinary Change that leaves review headings as comments', async () => {
      await fs.writeFile(
        path.join(changeDir, 'proposal.org'),
        fillMinimalProposalTemplate(await fs.readFile(path.join(TEMPLATES_DIR, 'proposal.org'), 'utf8'))
      );
      const proposalDoc = new OrgDocument(await fs.readFile(path.join(changeDir, 'proposal.org'), 'utf8'));
      for (const heading of ['Intent', 'Scope', 'Permissions Requested', 'Acceptance']) {
        expect(proposalDoc.section(heading)).toBeDefined();
        expect(proposalDoc.body(proposalDoc.section(heading)!)).toBe('');
      }
      for (const { heading, body } of proposalReviewSections(
        await fs.readFile(path.join(changeDir, 'proposal.org'), 'utf8')
      )) {
        expect(body, heading).toBe('');
      }
      const deltaText = await fs.readFile(path.join(capacityDir, 'spec.org'), 'utf8');
      expect(readOrgDelta(deltaText).added.map(block => block.name)).toEqual([
        'Reviewed release authorization',
        'Constraint: Staging only',
      ]);

      const metadataPath = path.join(changeDir, '.openspec.yaml');
      await fs.writeFile(metadataPath, 'schema: spec-driven-org\n');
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

    it('passes strict validation and preserves all four review items through sync when review_contract is enabled', async () => {
      await writeReviewContractFixture(tempRoot, changeDir);

      const result = await runCLI(
        ['change', 'validate', 'review-template-check', '--strict', '--json'],
        { cwd: tempRoot }
      );
      expect(result.exitCode, result.stdout + result.stderr).toBe(0);
      expect(JSON.parse(result.stdout).items[0]).toMatchObject({ valid: true, issues: [] });

      const synced = await runCLI(['sync', 'review-template-check', '--json'], { cwd: tempRoot });
      expect(synced.exitCode, synced.stdout + synced.stderr).toBe(0);
      const syncedPayload = JSON.parse(synced.stdout);
      expect(syncedPayload.specsUpdated).toBe(true);
      expect(syncedPayload.warnings).toEqual([]);

      const mainSpecPath = path.join(tempRoot, 'tspec', 'specs', 'release-summary', 'spec.org');
      const mainSpec = await fs.readFile(mainSpecPath, 'utf8');
      expect(mainSpec).toContain(':KNOWN_INFORMATION: cluster=staging; source=ops-record-7');
      expect(mainSpec).toContain(
        ':AUTHORIZATION_NEEDS: action=deploy; resource=cluster; scope=staging; approver=release-owner; authorization_source=torcho-core; version=req-v1; adjudicator=maintainer; policy=pause'
      );
      expect(mainSpec).toContain(':ACCEPTANCE: verify=tspec change validate; scenario=Reviewed release authorization applies');
      expect(mainSpec).toContain('** Constraint: Staging only');
      expect(mainSpec).toContain('*** Scenario: Outside scope rejected');

      const specResult = await runCLI(
        ['spec', 'validate', 'release-summary', '--strict', '--json'],
        { cwd: tempRoot }
      );
      expect(specResult.exitCode, specResult.stdout + specResult.stderr).toBe(0);
    });

    it('reports a non-empty warning and keeps review properties when MODIFIED omits them', async () => {
      await writeReviewContractFixture(tempRoot, changeDir);

      const first = await runCLI(['sync', 'review-template-check', '--json'], { cwd: tempRoot });
      expect(first.exitCode, first.stdout + first.stderr).toBe(0);

      await fs.writeFile(
        path.join(capacityDir, 'spec.org'),
        [
          '* MODIFIED Requirements',
          '** Requirement: Reviewed release authorization',
          'The system SHALL request authorization before deploying to staging.',
          '',
          '*** Scenario: Reviewed release authorization applies',
          '- *WHEN* deployment is requested',
          '- *THEN* authorization is checked',
          '',
          '** Constraint: Staging only',
          'The system MUST reject deployment outside staging.',
          '',
          '*** Scenario: Outside scope rejected',
          '- *GIVEN* a production deployment request',
          '- *THEN* it is rejected',
        ].join('\n')
      );
      const second = await runCLI(['sync', 'review-template-check', '--json'], { cwd: tempRoot });
      expect(second.exitCode, second.stdout + second.stderr).toBe(0);
      const secondPayload = JSON.parse(second.stdout);
      expect(secondPayload.warnings.length).toBeGreaterThan(0);
      expect(secondPayload.warnings.join('\n')).toMatch(/omitted review propert/i);

      const mainSpec = await fs.readFile(
        path.join(tempRoot, 'tspec', 'specs', 'release-summary', 'spec.org'),
        'utf8'
      );
      for (const property of [':KNOWN_INFORMATION:', ':AUTHORIZATION_NEEDS:', ':ACCEPTANCE:']) {
        expect(mainSpec).toContain(property);
      }
      expect(mainSpec).toContain('request authorization before deploying to staging');
    });

    it('fails strict validation when a review-contract Proposal section is empty', async () => {
      await writeReviewContractFixture(tempRoot, changeDir);
      const proposalPath = path.join(changeDir, 'proposal.org');
      const proposal = await fs.readFile(proposalPath, 'utf8');
      await fs.writeFile(
        proposalPath,
        proposal.replace(/\* Intent\n(.*)\n\n\* Scope/s, '* Intent\n\n* Scope')
      );

      const result = await runCLI(
        ['change', 'validate', 'review-template-check', '--strict', '--json'],
        { cwd: tempRoot }
      );
      expect(result.exitCode).toBe(1);
      const payload = JSON.parse(result.stdout);
      expect(payload.items[0].issues.map((issue: { message: string }) => issue.message)).toContain(
        'review_contract is enabled but Proposal section "Intent" is missing or empty'
      );
    });

    it('fails strict validation when requirement_refs is missing or its version mismatches', async () => {
      await writeReviewContractFixture(tempRoot, changeDir);
      const metadataPath = path.join(changeDir, '.openspec.yaml');
      await fs.writeFile(metadataPath, ['schema: spec-driven-org', 'review_contract: true'].join('\n'));

      const missing = await runCLI(
        ['change', 'validate', 'review-template-check', '--strict', '--json'],
        { cwd: tempRoot }
      );
      expect(missing.exitCode).toBe(1);
      expect(missing.stdout + missing.stderr).toContain('requirement_refs is missing or empty');

      await fs.writeFile(
        metadataPath,
        [
          'schema: spec-driven-org',
          'review_contract: true',
          'requirement_refs:',
          `  - id: ${REQUIREMENT_ID}`,
          '    version: req-v2',
        ].join('\n')
      );
      const mismatched = await runCLI(
        ['change', 'validate', 'review-template-check', '--strict', '--json'],
        { cwd: tempRoot }
      );
      expect(mismatched.exitCode).toBe(1);
      expect(mismatched.stdout + mismatched.stderr).toContain('does not match current req-v1');
    });

    it('fails strict validation when a Constraint has no scenario', async () => {
      const specPath = path.join(capacityDir, 'spec.org');
      const spec = await fs.readFile(specPath, 'utf8');
      await fs.writeFile(
        specPath,
        spec.replace(
          '\n*** Scenario: Outside scope rejected\n- *GIVEN* a request outside the stated scope\n- *THEN* the system rejects it with a scope diagnostic.\n',
          '\n'
        )
      );

      const result = await runCLI(
        ['change', 'validate', 'review-template-check', '--strict', '--json'],
        { cwd: tempRoot }
      );
      expect(result.exitCode).toBe(1);
      const payload = JSON.parse(result.stdout);
      expect(payload.items[0].issues.map((issue: { message: string }) => issue.message)).toContain(
        'ADDED "Constraint: Staging only" is a Constraint and must include at least one scenario'
      );
    });

    it('fails strict validation when a legacy review section is placed at level one', async () => {
      const specPath = path.join(capacityDir, 'spec.org');
      await fs.appendFile(
        specPath,
        '\n* Constraints\n** Constraint: Legacy retention\nThe system MUST retain records for seven years.\n'
      );

      const result = await runCLI(
        ['change', 'validate', 'review-template-check', '--strict', '--json'],
        { cwd: tempRoot }
      );
      expect(result.exitCode).toBe(1);
      const payload = JSON.parse(result.stdout);
      expect(payload.items[0].issues.map((issue: { message: string }) => issue.message)).toContain(
        'Section "* Constraints" is not carried into the main spec. Record Known Information, Authorization Needs, and Acceptance in the Requirement :PROPERTIES: drawer, and write Constraints as "** Constraint: <name>" Requirement blocks with scenarios.'
      );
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
      expect(expandedJson.instruction).toContain('requirement_refs');
      expect(expandedJson.template).toContain('* Intent');
    });

    it('still fails strict validation when a template requirement loses its outcome', async () => {
      const specPath = path.join(capacityDir, 'spec.org');
      const spec = await fs.readFile(specPath, 'utf8');
      await fs.writeFile(
        specPath,
        spec.replace(
          '- *THEN* the output lists *required* artifacts and identifies /optional/ artifacts.',
          '- Observe the output.'
        )
      );

      const result = await runCLI(
        ['change', 'validate', 'review-template-check', '--strict', '--json'],
        { cwd: tempRoot }
      );
      expect(result.exitCode).toBe(1);
    });
  });
});

async function writeReviewContractFixture(tempRoot: string, changeDir: string): Promise<void> {
  await fs.writeFile(
    path.join(changeDir, '.openspec.yaml'),
    [
      'schema: spec-driven-org',
      'review_contract: true',
      'requirement_refs:',
      `  - id: ${REQUIREMENT_ID}`,
      '    version: req-v1',
    ].join('\n')
  );
  await fs.mkdir(path.join(tempRoot, 'tspec', 'requirements'), { recursive: true });
  await fs.writeFile(
    path.join(tempRoot, 'tspec', 'requirements', 'requirements.org'),
    [
      '#+TITLE: Requirements',
      '',
      '* Confirmed release authorization',
      ':PROPERTIES:',
      `:ID: ${REQUIREMENT_ID}`,
      ':CONFIRMED_VERSION: req-v1',
      ':END:',
      'Release deploys need release-owner approval.',
    ].join('\n')
  );
}
