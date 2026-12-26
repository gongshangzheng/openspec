import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { runCLI } from '../helpers/run-cli.js';
import { cleanupTempPath } from '../helpers/temp-cleanup.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { RESEARCH_TYP_TODO_VALUE } from '../../src/core/research/org-entity-model.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const CHANGE_QUESTION_ID = '84a84219-8c95-4660-a0b7-875ef557b4bb';

function researchOrg(questionId: string): string {
  return [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: audio-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,research-agent',
    '',
    '** QUESTION Audio attention ablation',
    ':PROPERTIES:',
    `:ID: ${questionId}`,
    `:DOMAIN_ID: ${DOMAIN_ID}`,
    ':QUESTION: Does disabling cross-frame attention increase WER?',
    ':METRIC_REF: wer',
    ':STOP_CONDITION: Support, refutation, or inconclusive at the declared threshold.',
    ':VERSION: 1',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
    '',
  ].join('\n');
}

function validProposal(): string {
  return [
    '#+TITLE: Proposal',
    '',
    '* Why',
    'Describe the change motivation.',
    '',
    '* What Changes',
    'Add the behavior delta.',
    '',
  ].join('\n');
}

function validSpecDelta(): string {
  return [
    '#+TITLE: Audio delta',
    '',
    '* Purpose',
    'Audio behavior contract.',
    '',
    '* ADDED Requirements',
    '',
    '** Requirement: Audio check',
    'The system SHALL report the audio result.',
    '',
    '*** Scenario: Basic check',
    '- *WHEN* check runs',
    '- *THEN* result is reported',
    '',
  ].join('\n');
}

function createProject(options: { researchEnabled: boolean; researchRoot?: boolean }): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-research-workflow-cli-'));
  fs.mkdirSync(path.join(root, 'tspec', 'specs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'tspec', 'changes', 'archive'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'tspec', 'config.yaml'),
    options.researchEnabled
      ? 'schema: spec-driven-org\nresearch:\n  enabled: true\n'
      : 'schema: spec-driven-org\n',
    'utf-8'
  );
  if (options.researchRoot !== false && options.researchEnabled) {
    fs.mkdirSync(path.join(root, 'tspec', 'research'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'tspec', 'research', 'audio.org'),
      researchOrg(QUESTION_ID),
      'utf-8'
    );
  }
  return root;
}

function verifiedTasksOrg(): string {
  const criteria = 'Research question entry checks pass.';
  const sha = computeCriteriaSha256(criteria)!;
  return [
    '#+TITLE: Tasks',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    '',
    '* DONE Record research entry',
    ':PROPERTIES:',
    ':ID: research-entry-1',
    ':END:',
    'Entry check.',
    '** Criteria',
    criteria,
    '** Evidences',
    '*** [PASS] 2026-12-26T12:00:00.000Z Verified research entry',
    ':PROPERTIES:',
    ':ID: abe403a0-8119-5971-a3e2-82926ce6f783',
    ':SLUG: rec-01',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${sha}`,
    ':RECORDED_AT: 2026-12-26T12:00:00.000Z',
    ':END:',
    'passed',
    '',
  ].join('\n');
}

function writeChange(
  root: string,
  name: string,
  files: {
    metadata: string;
    proposal?: boolean;
    specDelta?: boolean;
    researchEntry?: boolean;
    researchContent?: string;
    tasks?: boolean;
  }
): string {
  const changeDir = path.join(root, 'tspec', 'changes', name);
  fs.mkdirSync(changeDir, { recursive: true });
  fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), files.metadata, 'utf-8');
  if (files.proposal) {
    fs.writeFileSync(path.join(changeDir, 'proposal.org'), validProposal(), 'utf-8');
  }
  if (files.specDelta) {
    const specDir = path.join(changeDir, 'specs', 'audio-behavior');
    fs.mkdirSync(specDir, { recursive: true });
    fs.writeFileSync(path.join(specDir, 'spec.org'), validSpecDelta(), 'utf-8');
  }
  if (files.researchEntry) {
    const researchDir = path.join(changeDir, 'research', 'audio');
    fs.mkdirSync(researchDir, { recursive: true });
    fs.writeFileSync(
      path.join(researchDir, 'question.org'),
      files.researchContent ?? researchOrg(CHANGE_QUESTION_ID),
      'utf-8'
    );
  }
  if (files.tasks) {
    fs.writeFileSync(path.join(changeDir, 'tasks.org'), verifiedTasksOrg(), 'utf-8');
  }
  return changeDir;
}

describe('research change workflow CLI enforcement', () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) cleanupTempPath(root);
  });

  it('accepts research mode without proposal or spec deltas on validate and archive', async () => {
    const root = createProject({ researchEnabled: true });
    roots.push(root);
    writeChange(root, 'audio-study', {
      metadata: 'schema: spec-driven-org\nplan_mode: research\n',
      researchEntry: true,
      tasks: true,
    });

    const validate = await runCLI(['change', 'validate', 'audio-study', '--strict', '--json'], { cwd: root });
    expect(validate.exitCode, validate.stdout + validate.stderr).toBe(0);
    const report = JSON.parse(validate.stdout) as { items: Array<{ valid: boolean; issues: unknown[] }> };
    expect(report.items[0]).toMatchObject({ valid: true, issues: [] });

    const archive = await runCLI(['archive', 'audio-study', '--yes', '--json'], { cwd: root });
    expect(archive.exitCode, archive.stdout + archive.stderr).toBe(0);
  });

  it('rejects proposal and spec deltas in research mode on both validate and archive', async () => {
    const root = createProject({ researchEnabled: true });
    roots.push(root);
    writeChange(root, 'bad-research', {
      metadata: 'schema: spec-driven-org\nplan_mode: research\n',
      proposal: true,
      specDelta: true,
      researchEntry: true,
    });

    const validate = await runCLI(['change', 'validate', 'bad-research', '--strict', '--json'], { cwd: root });
    expect(validate.exitCode).toBe(1);
    expect(validate.stdout).toContain('proposal_mismatch');
    expect(validate.stdout).toContain('invalid_plan_mode');

    const archive = await runCLI(['archive', 'bad-research', '--yes', '--json'], { cwd: root });
    expect(archive.exitCode).toBe(1);
    expect(archive.stdout).toContain('proposal_mismatch');
    expect(archive.stdout).toContain('invalid_plan_mode');
  });

  it('keeps spec mode isolated from global research and rejects change-local research entries', async () => {
    const root = createProject({ researchEnabled: true });
    roots.push(root);
    writeChange(root, 'clean-spec', {
      metadata: 'schema: spec-driven-org\nplan_mode: spec\n',
      proposal: true,
      specDelta: true,
    });
    writeChange(root, 'leaky-spec', {
      metadata: 'schema: spec-driven-org\nplan_mode: spec\n',
      proposal: true,
      specDelta: true,
      researchEntry: true,
    });

    const clean = await runCLI(['change', 'validate', 'clean-spec', '--strict', '--json'], { cwd: root });
    expect(clean.exitCode, clean.stdout + clean.stderr).toBe(0);

    const leaky = await runCLI(['change', 'validate', 'leaky-spec', '--strict', '--json'], { cwd: root });
    expect(leaky.exitCode).toBe(1);
    expect(leaky.stdout).toContain('research_mode_mismatch');

    const leakyArchive = await runCLI(['archive', 'leaky-spec', '--yes', '--json'], { cwd: root });
    expect(leakyArchive.exitCode).toBe(1);
    expect(leakyArchive.stdout).toContain('research_mode_mismatch');
  });

  it('validates both tracks separately in mixed mode', async () => {
    const root = createProject({ researchEnabled: true });
    roots.push(root);
    writeChange(root, 'valid-mixed', {
      metadata: 'schema: spec-driven-org\nplan_mode: mixed\n',
      proposal: true,
      specDelta: true,
      researchEntry: true,
    });
    writeChange(root, 'incomplete-mixed', {
      metadata: 'schema: spec-driven-org\nplan_mode: mixed\n',
      proposal: true,
    });

    const valid = await runCLI(['change', 'validate', 'valid-mixed', '--strict', '--json'], { cwd: root });
    expect(valid.exitCode, valid.stdout + valid.stderr).toBe(0);

    const incomplete = await runCLI(['change', 'validate', 'incomplete-mixed', '--strict', '--json'], { cwd: root });
    expect(incomplete.exitCode).toBe(1);
    expect(incomplete.stdout).toContain('research_entry_missing');
    expect(incomplete.stdout).toContain('spec_delta_missing');
  });

  it('rejects missing or invalid plan_mode and fails closed on missing research root', async () => {
    const root = createProject({ researchEnabled: true });
    roots.push(root);
    writeChange(root, 'no-mode', {
      metadata: 'schema: spec-driven-org\n',
      proposal: true,
      specDelta: true,
    });
    writeChange(root, 'bad-mode', {
      metadata: 'schema: spec-driven-org\nplan_mode: bogus\n',
      proposal: true,
      specDelta: true,
    });

    const noMode = await runCLI(['change', 'validate', 'no-mode', '--json'], { cwd: root });
    expect(noMode.exitCode).toBe(1);
    expect(noMode.stdout).toContain('missing_plan_mode');

    const badMode = await runCLI(['change', 'validate', 'bad-mode', '--json'], { cwd: root });
    expect(badMode.exitCode).toBe(1);
    expect(badMode.stdout).toContain('invalid_plan_mode');

    const noModeArchive = await runCLI(['archive', 'no-mode', '--yes', '--json'], { cwd: root });
    expect(noModeArchive.exitCode).toBe(1);
    expect(noModeArchive.stdout).toContain('missing_plan_mode');

    const noRoot = createProject({ researchEnabled: true, researchRoot: false });
    roots.push(noRoot);
    writeChange(noRoot, 'study-no-root', {
      metadata: 'schema: spec-driven-org\nplan_mode: research\n',
      researchEntry: true,
    });
    const missingRoot = await runCLI(['change', 'validate', 'study-no-root', '--json'], { cwd: noRoot });
    expect(missingRoot.exitCode).toBe(1);
    expect(missingRoot.stdout).toContain('research_root_missing');
    expect(fs.existsSync(path.join(noRoot, 'tspec', 'research'))).toBe(false);
  });

  it('enforces plan_mode through change quick --apply when research is enabled', async () => {
    const root = createProject({ researchEnabled: true });
    roots.push(root);
    const created = await runCLI(
      ['change', 'quick', 'quick-research-check', '--summary', 'Quick change in research project', '--json'],
      { cwd: root }
    );
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);

    const applied = await runCLI(['change', 'quick', 'quick-research-check', '--apply', '--json'], { cwd: root });
    expect(applied.exitCode).toBe(1);
    expect(applied.stdout).toContain('missing_plan_mode');
  });

  it('leaves ordinary projects unaffected and rejects explicit plan_mode with research_disabled', async () => {
    const root = createProject({ researchEnabled: false });
    roots.push(root);
    writeChange(root, 'ordinary', {
      metadata: 'schema: spec-driven-org\n',
      proposal: true,
      specDelta: true,
    });
    writeChange(root, 'explicit-mode', {
      metadata: 'schema: spec-driven-org\nplan_mode: research\n',
      researchEntry: true,
    });

    const ordinary = await runCLI(['change', 'validate', 'ordinary', '--strict', '--json'], { cwd: root });
    expect(ordinary.exitCode, ordinary.stdout + ordinary.stderr).toBe(0);
    expect(ordinary.stdout).not.toContain('plan_mode');

    const disabled = await runCLI(['change', 'validate', 'explicit-mode', '--json'], { cwd: root });
    expect(disabled.exitCode).toBe(1);
    expect(disabled.stdout).toContain('research_disabled');

    const disabledArchive = await runCLI(['archive', 'explicit-mode', '--yes', '--json'], { cwd: root });
    expect(disabledArchive.exitCode).toBe(1);
    expect(disabledArchive.stdout).toContain('research_disabled');
  });
});
