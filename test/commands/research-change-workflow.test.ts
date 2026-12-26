import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { runCLI } from '../helpers/run-cli.js';
import { cleanupTempPath } from '../helpers/temp-cleanup.js';
import { ArchiveCommand } from '../../src/core/archive.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { RESEARCH_TYP_TODO_VALUE } from '../../src/core/research/org-entity-model.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const OTHER_DOMAIN_ID = '2e0a6d51-6f31-4d78-942f-068cf9ad08f2';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const CHANGE_QUESTION_ID = '84a84219-8c95-4660-a0b7-875ef557b4bb';
const DEF_ID = '39f7a233-24dd-4d29-925f-936b3b74439f';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const UNRELATED_HYP_ID = '6e96e39f-54f2-48b8-97ad-2b8d1d8f8a7c';
const PLANNED_EXP_ID = '912f945b-5180-4cf6-a52f-970c763f6f43';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const OBS_ID = '55bda36f-9988-4992-a1c8-48e6f0473ee3';
const ANOMALY_ID = '56bda36f-9988-4992-a1c8-48e6f0473ee4';
const CONC_ID = '4e946e50-068a-4f76-a34a-a2a89c09e5e9';
const JUDGMENT_ID = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a7d';
const ANSWER_JUDGMENT_ID = '8e96e39f-54f2-48b8-97ad-2b8d1d8f8a7e';
const REFUTE_JUDGMENT_ID = '9e96e39f-54f2-48b8-97ad-2b8d1d8f8a7f';
const EVENT_1 = 'a1111111-1111-4111-8111-111111111111';
const EVENT_2 = 'a2222222-2222-4222-8222-222222222222';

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
  fs.writeFileSync(path.join(changeDir, '.tspec.yaml'), files.metadata, 'utf-8');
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

  function audioStudyOrg(state: 'refuted' | 'inconclusive', extraNodes: string[] = []): string {
    const answerBlock = state === 'inconclusive'
      ? [
          `:ANSWER_FOR: ${QUESTION_ID}`,
          ':ANSWER_KIND: inconclusive',
        ]
      : [];
    const judgmentBlock = state === 'inconclusive'
      ? [
          '** JUDGMENT Independent inconclusive judgment',
          ':PROPERTIES:',
          `:ID: ${ANSWER_JUDGMENT_ID}`,
          ':JUDGE_KIND: human',
          ':JUDGE_ID: owner@1',
          `:TARGET: ${CONC_ID}`,
          `:EVIDENCE: ${EXP_ID}`,
          ':VERDICT: inconclusive',
          ':SCOPE: synthetic-noisy-speech@2026-12',
          ':READERS: owner,research-agent',
          ':END:',
        ]
      : [
          '** JUDGMENT Independent negative judgment',
          ':PROPERTIES:',
          `:ID: ${JUDGMENT_ID}`,
          ':JUDGE_KIND: human',
          ':JUDGE_ID: owner@1',
          `:TARGET: ${HYP_ID}`,
          `:EVIDENCE: ${EXP_ID}`,
          ':VERDICT: refute',
          ':SCOPE: synthetic-noisy-speech@2026-12',
          ':READERS: owner,research-agent',
          ':END:',
        ];
    return [
      `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
      `#+DOMAIN_ID: ${DOMAIN_ID}`,
      '#+DOMAIN_VERSION: audio-v1',
      '#+DOMAIN_SCOPE: audio-attention',
      '#+DOMAIN_READERS: owner,research-agent',
      '',
      '** DEF Word error rate',
      ':PROPERTIES:',
      `:ID: ${DEF_ID}`,
      ':SOURCE: repo:asr-eval:docs/wer.org@audio-v1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
      ':END:',
      '',
      '** HYP Disabling cross-frame attention improves WER',
      ':PROPERTIES:',
      `:ID: ${HYP_ID}`,
      `:STATE: ${state}`,
      `:QUESTION: ${QUESTION_ID}`,
      ':AUTHOR_ID: research-agent@1',
      `:BY: ${EXP_ID}`,
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
      ':END:',
      '',
      '** EXP Cross-frame attention ablation',
      ':PROPERTIES:',
      `:ID: ${EXP_ID}`,
      ':STATE: completed',
      `:HYP: ${HYP_ID}`,
      ':AUTHOR_ID: experiment-runner@1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
      ':END:',
      '',
      '** OBS No WER improvement observed',
      ':PROPERTIES:',
      `:ID: ${OBS_ID}`,
      ':ATTR: expected',
      ':AUTHOR_ID: research-agent@1',
      ':SOURCE: artifact:audio-ablation-run@2026-12',
      ':OBSERVED_AT: 2026-12-24T09:00:00Z',
      `:EXP: ${EXP_ID}`,
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
      ':END:',
      '',
      '** CONC Audio negative conclusion',
      ':PROPERTIES:',
      `:ID: ${CONC_ID}`,
      `:HYP: ${HYP_ID}`,
      `:FROM: ${EXP_ID}`,
      ...answerBlock,
      ':AUTHOR_ID: research-agent@1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
      ':END:',
      '',
      ...judgmentBlock,
      ...extraNodes,
      '',
    ].join('\n');
  }

  function audioStudyEvents(state: 'refuted' | 'inconclusive'): string {
    return [
      '#+TITLE: Research Events',
      '',
      '* EVENT exp-completed',
      ':PROPERTIES:',
      `:ID: ${EVENT_1}`,
      `:ENTITY: ${EXP_ID}`,
      ':REVISION: 1',
      ':EVENT: state_transition',
      ':STATE: completed',
      ':END:',
      '',
      '* EVENT hyp-settled',
      ':PROPERTIES:',
      `:ID: ${EVENT_2}`,
      `:ENTITY: ${HYP_ID}`,
      ':REVISION: 1',
      ':EVENT: state_transition',
      ':STATE: ' + state,
      ':END:',
      '',
    ].join('\n');
  }

  it('archives audio refuted and inconclusive studies while ignoring unrelated open HYP and pending anomalies', async () => {
    const root = createProject({ researchEnabled: true });
    roots.push(root);
    fs.writeFileSync(
      path.join(root, 'tspec', 'research', 'other-domain.org'),
      [
        `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
        `#+DOMAIN_ID: ${OTHER_DOMAIN_ID}`,
        '#+DOMAIN_VERSION: other-v1',
        '#+DOMAIN_SCOPE: other-domain',
        '#+DOMAIN_READERS: owner,research-agent',
        '',
        '** HYP Unrelated open hypothesis',
        ':PROPERTIES:',
        `:ID: ${UNRELATED_HYP_ID}`,
        ':STATE: open',
        `:QUESTION: ${QUESTION_ID}`,
        ':AUTHOR_ID: research-agent@2',
        ':SCOPE: other-scope@2026-12',
        ':READERS: owner,research-agent',
        ':END:',
        '',
        '** EXP Unrelated planned experiment',
        ':PROPERTIES:',
        `:ID: ${PLANNED_EXP_ID}`,
        ':STATE: planned',
        `:HYP: ${UNRELATED_HYP_ID}`,
        ':AUTHOR_ID: experiment-runner@2',
        ':SCOPE: other-scope@2026-12',
        ':READERS: owner,research-agent',
        ':END:',
        '',
        '** OBS Unrelated pending anomaly',
        ':PROPERTIES:',
        `:ID: ${ANOMALY_ID}`,
        ':ATTR: anomaly',
        ':AUTHOR_ID: research-agent@2',
        ':SOURCE: artifact:other-anomaly@2026-12',
        ':OBSERVED_AT: 2026-12-25T10:00:00Z',
        ':SCOPE: other-scope@2026-12',
        ':READERS: owner,research-agent',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );

    const refutedDir = writeChange(root, 'audio-refuted', {
      metadata: 'schema: spec-driven-org\nplan_mode: research\n',
      researchEntry: true,
      researchContent: audioStudyOrg('refuted'),
      tasks: true,
    });
    fs.writeFileSync(
      path.join(refutedDir, 'research', 'audio', 'audio.events.org'),
      audioStudyEvents('refuted'),
      'utf-8'
    );
    const refutedValidate = await runCLI(['change', 'validate', 'audio-refuted', '--strict', '--json'], { cwd: root });
    expect(refutedValidate.exitCode, refutedValidate.stdout + refutedValidate.stderr).toBe(0);
    const refutedArchive = await runCLI(['archive', 'audio-refuted', '--yes', '--json'], { cwd: root });
    expect(refutedArchive.exitCode, refutedArchive.stdout + refutedArchive.stderr).toBe(0);
    const archivedInfo = (JSON.parse(refutedArchive.stdout) as { archive: { path: string } }).archive;
    const archivedStudy = fs.readFileSync(path.join(archivedInfo.path, 'research', 'audio', 'question.org'), 'utf-8');
    expect(archivedStudy).toContain(':STATE: refuted');
    expect(archivedStudy).toContain('No WER improvement observed');
    expect(fs.existsSync(path.join(root, 'tspec', 'publication'))).toBe(false);

    const incRoot = createProject({ researchEnabled: true });
    roots.push(incRoot);
    const incDir = writeChange(incRoot, 'audio-inconclusive', {
      metadata: 'schema: spec-driven-org\nplan_mode: research\n',
      researchEntry: true,
      researchContent: audioStudyOrg('inconclusive'),
      tasks: true,
    });
    fs.writeFileSync(
      path.join(incDir, 'research', 'audio', 'audio.events.org'),
      audioStudyEvents('inconclusive'),
      'utf-8'
    );
    const incArchive = await runCLI(['archive', 'audio-inconclusive', '--yes', '--json'], { cwd: incRoot });
    expect(incArchive.exitCode, incArchive.stdout + incArchive.stderr).toBe(0);
    const incArchivedInfo = (JSON.parse(incArchive.stdout) as { archive: { path: string } }).archive;
    const incStudy = fs.readFileSync(path.join(incArchivedInfo.path, 'research', 'audio', 'question.org'), 'utf-8');
    expect(incStudy).toContain(':STATE: inconclusive');
    expect(incStudy).toContain(':ANSWER_KIND: inconclusive');
  });

  it('rejects legacy bridge properties in tasks.org, specs, and research documents', async () => {
    const root = createProject({ researchEnabled: true });
    roots.push(root);
    const criteria = 'Entry checks pass.';
    const sha = computeCriteriaSha256(criteria)!;
    const changeDir = writeChange(root, 'legacy-bridge-change', {
      metadata: 'schema: spec-driven-org\nplan_mode: research\n',
      researchEntry: true,
    });
    fs.writeFileSync(
      path.join(changeDir, 'tasks.org'),
      [
        '#+TITLE: Tasks',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '',
        '* DONE Record entry',
        ':PROPERTIES:',
        ':ID: legacy-1',
        ':SPEC_SCENARIOS: spec-1',
        ':ACCEPTANCE_DEPENDS_ON: hyp-1',
        ':REASONING_REFS: conc-1',
        ':END:',
        'Legacy fields.',
        '** Criteria',
        criteria,
        '** Evidences',
        '*** [PASS] 2026-12-26T12:00:00.000Z Verified',
        ':PROPERTIES:',
        ':ID: abe403a0-8119-5971-a3e2-82926ce6f783',
        ':SLUG: rec-01',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${sha}`,
        ':RECORDED_AT: 2026-12-26T12:00:00.000Z',
        ':END:',
        'passed',
        '',
      ].join('\n'),
      'utf-8'
    );

    const validate = await runCLI(['change', 'validate', 'legacy-bridge-change', '--json'], { cwd: root });
    expect(validate.exitCode).toBe(1);
    expect(validate.stdout).toContain('SPEC_SCENARIOS');
    expect(validate.stdout).toContain('ACCEPTANCE_DEPENDS_ON');
    expect(validate.stdout).toContain('REASONING_REFS');

    const archive = await runCLI(['archive', 'legacy-bridge-change', '--yes', '--json'], { cwd: root });
    expect(archive.exitCode).toBe(1);
    expect(archive.stdout).toContain('SPEC_SCENARIOS');
  });

  it('aborts mixed archive on concurrent baseline change or manual edit without half-applying specs', async () => {
    const root = createProject({ researchEnabled: true });
    roots.push(root);
    const changeDir = writeChange(root, 'mixed-concurrent', {
      metadata: 'schema: spec-driven-org\nplan_mode: mixed\n',
      proposal: true,
      specDelta: true,
      researchEntry: true,
      researchContent: audioStudyOrg('refuted'),
      tasks: true,
    });
    fs.writeFileSync(
      path.join(changeDir, 'research', 'audio', 'audio.events.org'),
      audioStudyEvents('refuted'),
      'utf-8'
    );
    const mainSpecPath = path.join(root, 'tspec', 'specs', 'audio-behavior', 'spec.org');
    fs.mkdirSync(path.dirname(mainSpecPath), { recursive: true });
    const originalSpec = [
      '#+TITLE: Audio behavior',
      '',
      '* Purpose',
      'Audio behavior contract.',
      '',
      '* Requirements',
      '',
      '** Requirement: Existing audio rule',
      'The system SHALL preserve existing behavior.',
      '',
      '*** Scenario: Existing check',
      '- *WHEN* existing check runs',
      '- *THEN* existing behavior holds',
      '',
    ].join('\n');
    fs.writeFileSync(mainSpecPath, originalSpec, 'utf-8');

    const globalAudioPath = path.join(root, 'tspec', 'research', 'audio.org');
    const originalGlobal = fs.readFileSync(globalAudioPath, 'utf-8');
    const concurrentGlobal = [
      originalGlobal,
      '',
      '** JUDGMENT Manual refutation added outside change',
      ':PROPERTIES:',
      `:ID: ${REFUTE_JUDGMENT_ID}`,
      ':JUDGE_KIND: human',
      ':JUDGE_ID: owner@2',
      `:TARGET: ${CONC_ID}`,
      ':VERDICT: refute',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
      ':END:',
      '',
    ].join('\n');

    const prevCwd = process.cwd();
    const prevExitCode = process.exitCode;
    process.chdir(root);
    try {
      await expect(
        new ArchiveCommand().execute('mixed-concurrent', {
          yes: true,
          beforeArchiveMove: async () => {
            fs.writeFileSync(globalAudioPath, concurrentGlobal, 'utf-8');
          },
        })
      ).rejects.toThrow(/modified: research\/audio\.org/u);
    } finally {
      process.chdir(prevCwd);
      process.exitCode = prevExitCode;
    }

    expect(fs.readFileSync(globalAudioPath, 'utf-8')).toBe(concurrentGlobal);
    expect(fs.readFileSync(mainSpecPath, 'utf-8')).toBe(originalSpec);
    expect(fs.existsSync(changeDir)).toBe(true);
    expect(fs.existsSync(path.join(root, 'tspec', 'publication'))).toBe(false);
  });

  it('reports both baseline diff and conflict diagnostics when a manual edit introduces a duplicate UUID', async () => {
    const root = createProject({ researchEnabled: true });
    roots.push(root);
    const changeDir = writeChange(root, 'mixed-dup-race', {
      metadata: 'schema: spec-driven-org\nplan_mode: mixed\n',
      proposal: true,
      specDelta: true,
      researchEntry: true,
      researchContent: audioStudyOrg('refuted'),
      tasks: true,
    });
    fs.writeFileSync(
      path.join(changeDir, 'research', 'audio', 'audio.events.org'),
      audioStudyEvents('refuted'),
      'utf-8'
    );
    const globalAudioPath = path.join(root, 'tspec', 'research', 'audio.org');
    const duplicateGlobal = [
      fs.readFileSync(globalAudioPath, 'utf-8'),
      '',
      '** DEF Duplicate metric',
      ':PROPERTIES:',
      `:ID: ${DEF_ID}`,
      ':SOURCE: repo:asr-eval:docs/wer.org@audio-v1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
      ':END:',
      '',
    ].join('\n');

    const prevCwd = process.cwd();
    const prevExitCode = process.exitCode;
    process.chdir(root);
    try {
      await expect(
        new ArchiveCommand().execute('mixed-dup-race', {
          yes: true,
          beforeArchiveMove: async () => {
            fs.writeFileSync(globalAudioPath, duplicateGlobal, 'utf-8');
          },
        })
      ).rejects.toThrow(/modified: research\/audio\.org\); revalidation diagnostics:.*duplicate UUID/u);
    } finally {
      process.chdir(prevCwd);
      process.exitCode = prevExitCode;
    }

    expect(fs.readFileSync(globalAudioPath, 'utf-8')).toBe(duplicateGlobal);
    expect(fs.existsSync(changeDir)).toBe(true);
    expect(fs.existsSync(path.join(root, 'tspec', 'specs', 'audio-behavior', 'spec.org'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'tspec', 'publication'))).toBe(false);
  });

  it('archives a clean mixed change without falsely flagging its own spec write as a baseline change', async () => {
    const root = createProject({ researchEnabled: true });
    roots.push(root);
    const changeDir = writeChange(root, 'mixed-clean', {
      metadata: 'schema: spec-driven-org\nplan_mode: mixed\n',
      proposal: true,
      specDelta: true,
      researchEntry: true,
      researchContent: audioStudyOrg('refuted'),
      tasks: true,
    });
    fs.writeFileSync(
      path.join(changeDir, 'research', 'audio', 'audio.events.org'),
      audioStudyEvents('refuted'),
      'utf-8'
    );

    const archived = await runCLI(['archive', 'mixed-clean', '--yes', '--json'], { cwd: root });
    expect(archived.exitCode, archived.stdout + archived.stderr).toBe(0);
    expect(fs.existsSync(path.join(root, 'tspec', 'specs', 'audio-behavior', 'spec.org'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'tspec', 'publication'))).toBe(false);
  });
});
