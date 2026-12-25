import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify as stringifyYaml } from 'yaml';

import {
  canonicalizeSpecSubjects,
  readReviewConfirmationContext,
  readReviewConfirmationRecords,
  readReviewSubjects,
  resolveReviewConfirmationState,
} from '../../../src/core/validation/review-decisions.js';
import { runCLI } from '../../helpers/run-cli.js';

const REQUIREMENT_ID = '11111111-1111-4111-8111-111111111111';
const APPROVER = 'release-owner';

function hash(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function decisions(history: unknown[]): string {
  return stringifyYaml({ format_version: 2, pending: undefined, history });
}

function confirmation(subject: 'proposal' | 'spec', subjectHash: string, approver = APPROVER) {
  return {
    outcome: 'decided',
    question: subject === 'proposal' ? 'Confirm the current proposal version.' : 'Confirm the current Spec version.',
    reason: 'Human review confirmation.',
    resume_state: 'Revising',
    selected_slug: 'confirm-review',
    decision_reason: 'The reviewed content is accepted.',
    decider: 'human',
    subject,
    subject_hash: subjectHash,
    approver,
    decided_at: '2026-12-25T00:00:00.000Z',
  };
}

function questionOnlyConfirmation(subject: 'proposal' | 'spec', subjectHash: string) {
  const { subject: _subject, ...entry } = confirmation(subject, subjectHash);
  return entry;
}

async function writeReviewChange(root: string): Promise<{
  changeDir: string;
  proposal: string;
  spec: string;
}> {
  const changeDir = path.join(root, 'tspec', 'changes', 'review-decision-check');
  const capacityDir = path.join(changeDir, 'specs', 'release-summary');
  await fs.mkdir(capacityDir, { recursive: true });
  await fs.mkdir(path.join(root, 'tspec', 'requirements'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'tspec', 'requirements', 'requirements.org'),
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
  const proposal = [
    '#+TITLE: Reviewable release authorization',
    '',
    '* Why',
    'Release automation needs a reviewed authorization path.',
    '',
    '* What Changes',
    '- Add a version-bound review confirmation.',
    '',
    '* Intent',
    'Ship a reviewed authorization path.',
    '',
    '* Scope',
    'Staging release automation only.',
    '',
    '* Permissions Requested',
    'Request deploy on staging from release-owner through torcho-core; policy is pause.',
    '',
    '* Acceptance',
    'Run tspec change validate review-decision-check --strict.',
  ].join('\n');
  const spec = [
    '* ADDED Requirements',
    '** Requirement: Reviewed release authorization',
    ':PROPERTIES:',
    ':KNOWN_INFORMATION: cluster=staging; source=ops-record-7',
    ':AUTHORIZATION_NEEDS: action=deploy; resource=cluster; scope=staging; approver=release-owner; authorization_source=torcho-core; version=req-v1; adjudicator=maintainer; policy=pause',
    ':ACCEPTANCE: verify=tspec change validate; scenario=Reviewed release authorization applies',
    ':END:',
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
  ].join('\n');
  await fs.writeFile(path.join(changeDir, 'proposal.org'), proposal);
  await fs.writeFile(path.join(changeDir, 'design.org'), ['* Context', 'Reviewable.', '', '* Approach', 'Use a version-bound confirmation.'].join('\n'));
  await fs.writeFile(path.join(capacityDir, 'spec.org'), spec);
  return { changeDir, proposal, spec };
}

describe('review confirmation content hashing and decision binding', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-review-decisions-'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('binds a confirmation to the current subject hash and reports content changes as expired', async () => {
    const { changeDir, proposal, spec } = await writeReviewChange(root);
    const subjects = readReviewSubjects(changeDir);
    expect(subjects.proposal).toBe(proposal);
    expect(subjects.spec).toBe(canonicalizeSpecSubjects([{ relativePath: 'release-summary/spec.org', content: spec }]));
    await fs.writeFile(
      path.join(changeDir, 'decisions.yaml'),
      decisions([
        confirmation('proposal', hash(proposal)),
        confirmation('spec', hash(canonicalizeSpecSubjects([{ relativePath: 'release-summary/spec.org', content: spec }]))),
      ])
    );

    expect(resolveReviewConfirmationState('proposal', proposal, readReviewConfirmationRecords(changeDir).records).status).toBe('confirmed');
    expect(resolveReviewConfirmationState('spec', subjects.spec!, readReviewConfirmationRecords(changeDir).records).status).toBe('confirmed');
    expect(readReviewConfirmationContext(changeDir, subjects).states.map((state) => state.status)).toEqual(['confirmed', 'confirmed']);

    const changedProposal = `${proposal}\n- The scope boundary changed after confirmation.`;
    await fs.writeFile(path.join(changeDir, 'proposal.org'), changedProposal);
    const changed = readReviewSubjects(changeDir);
    const expired = resolveReviewConfirmationState('proposal', changed.proposal!, readReviewConfirmationRecords(changeDir).records);
    expect(expired).toMatchObject({ status: 'expired', subject: 'proposal' });
    expect(readReviewConfirmationContext(changeDir, changed).states.map((state) => state.status)).toEqual(['expired', 'confirmed']);
    expect(readReviewConfirmationContext(changeDir, changed).issues).toEqual([]);
  });

  it('rejects missing subject_hash, missing approver, and malformed subject while preserving history', async () => {
    const { changeDir, proposal } = await writeReviewChange(root);
    await fs.writeFile(
      path.join(changeDir, 'decisions.yaml'),
      decisions([
        { ...confirmation('proposal', hash(proposal)), subject_hash: undefined },
        { ...confirmation('proposal', hash(proposal)), approver: '  ' },
        { ...confirmation('proposal', hash(proposal)), subject: 'design' },
        { ...confirmation('proposal', hash(proposal)), subject: undefined, question: 'Review confirmation.' },
        confirmation('proposal', hash(proposal)),
      ])
    );
    const read = readReviewConfirmationRecords(changeDir);
    expect(read.records).toHaveLength(1);
    expect(read.records[0]).toMatchObject({ subject: 'proposal', approver: APPROVER });
    expect(read.issues.map((issue) => issue.message)).toEqual([
      expect.stringContaining('subject_hash is required'),
      expect.stringContaining('approver is required'),
      expect.stringContaining("subject must be proposal or spec, got 'design'"),
      expect.stringContaining('subject is required'),
    ]);
    for (const issue of read.issues) {
      expect(issue.message).toContain('does not grant execution authorization');
    }
    await fs.writeFile(
      path.join(changeDir, 'decisions.yaml'),
      decisions([confirmation('proposal', hash(proposal)), confirmation('spec', hash(proposal))])
    );
    expect(readReviewConfirmationRecords(changeDir).records.map((record) => record.subject)).toEqual(['proposal', 'spec']);
    const questionOnly = [questionOnlyConfirmation('spec', hash(proposal))];
    await fs.writeFile(path.join(changeDir, 'decisions.yaml'), decisions(questionOnly));
    expect(readReviewConfirmationRecords(changeDir).records[0]?.subject).toBe('spec');
    const historyText = await fs.readFile(path.join(changeDir, 'decisions.yaml'), 'utf-8');
    expect(historyText).toContain('Human review confirmation.');
    expect(historyText).toContain('decision_reason');
    expect(historyText).toContain('decided_at');
  });

  it('requires proposal and spec confirmations under review_contract and keeps stale confirmation text in history', async () => {
    const { changeDir, proposal, spec } = await writeReviewChange(root);
    const oldSpec = `${spec}\n- An older reviewed detail.`;
    const oldSpecSubject = canonicalizeSpecSubjects([{ relativePath: 'release-summary/spec.org', content: oldSpec }]);
    await fs.writeFile(
      path.join(changeDir, 'decisions.yaml'),
      decisions([
        confirmation('proposal', hash(proposal)),
        confirmation('spec', hash(oldSpecSubject)),
      ])
    );

    const result = await runCLI(['change', 'validate', 'review-decision-check', '--strict', '--json'], { cwd: root });
    expect(result.exitCode).toBe(1);
    const messages = JSON.parse(result.stdout).items[0].issues.map((issue: { message: string }) => issue.message);
    expect(messages).toEqual(expect.arrayContaining([expect.stringContaining('spec confirmation')]));
    expect(messages).toEqual(expect.arrayContaining([expect.stringContaining('is expired')]));

    const records = readReviewConfirmationRecords(changeDir).records;
    expect(records.map((record) => record.subjectHash)).toEqual([hash(proposal), hash(oldSpecSubject)]);
    expect(readReviewConfirmationContext(changeDir, readReviewSubjects(changeDir)).states.map((state) => state.status)).toEqual([
      'confirmed',
      'expired',
    ]);
  });

  it('leaves an unconfirmed review-contract subject as structure-valid but reports malformed records', async () => {
    const { changeDir } = await writeReviewChange(root);
    const result = await runCLI(['change', 'validate', 'review-decision-check', '--strict', '--json'], { cwd: root });
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).items[0]).toMatchObject({ valid: true, issues: [] });

    await fs.writeFile(
      path.join(changeDir, 'decisions.yaml'),
      decisions([{ ...confirmation('proposal', hash('current proposal')), approver: '' }])
    );
    const malformed = await runCLI(['change', 'validate', 'review-decision-check', '--strict', '--json'], { cwd: root });
    expect(malformed.exitCode).toBe(1);
    const messages = JSON.parse(malformed.stdout).items[0].issues.map((issue: { message: string }) => issue.message);
    expect(messages).toEqual(expect.arrayContaining([expect.stringContaining('approver is required')]));
    expect(messages.join('\n')).toContain('does not grant execution authorization');
  });

  it('reports expired confirmations as warnings on ordinary Changes', async () => {
    const { changeDir, proposal } = await writeReviewChange(root);
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(
      path.join(changeDir, 'decisions.yaml'),
      decisions([confirmation('proposal', hash(`${proposal}\n- Older version.`))])
    );
    const result = await runCLI(['change', 'validate', 'review-decision-check', '--json'], { cwd: root });
    expect(result.exitCode).toBe(0);
    const issues = JSON.parse(result.stdout).items[0].issues;
    expect(issues).toEqual([
      expect.objectContaining({ level: 'WARNING', path: 'decisions.yaml' }),
    ]);
    expect(issues[0].message).toContain('is older than the current proposal');
  });

  it('canonicalizes spec subjects by relative path across creation order', async () => {
    const { changeDir } = await writeReviewChange(root);
    const secondCapabilityDir = path.join(changeDir, 'specs', 'access-control');
    await fs.mkdir(secondCapabilityDir, { recursive: true });
    await fs.writeFile(
      path.join(secondCapabilityDir, 'spec.org'),
      ['* ADDED Requirements', '** Requirement: Access control', 'The system SHALL check access.', '', '*** Scenario: Access denied', '- *WHEN* access is requested', '- *THEN* it is denied'].join('\n')
    );
    const first = readReviewSubjects(changeDir).spec;
    const secondCapability = await fs.readFile(path.join(secondCapabilityDir, 'spec.org'), 'utf-8');
    const releaseSummary = await fs.readFile(path.join(changeDir, 'specs', 'release-summary', 'spec.org'), 'utf-8');
    expect(first).toBe(canonicalizeSpecSubjects([
      { relativePath: 'access-control/spec.org', content: secondCapability },
      { relativePath: 'release-summary/spec.org', content: releaseSummary },
    ]));
    expect(first).toBe(canonicalizeSpecSubjects([
      { relativePath: 'release-summary/spec.org', content: releaseSummary },
      { relativePath: 'access-control/spec.org', content: secondCapability },
    ]));
  });

  it('reports exact history entry line numbers from the YAML AST across comments and key orders', async () => {
    const { changeDir, proposal } = await writeReviewChange(root);
    const validHash = hash(proposal);
    const yamlText = [
      'format_version: 2',
      'history:',
      '  # - outcome: comment decoy',
      '  - note: |',
      '      - outcome: scalar decoy',
      '  - question: Confirm the current proposal version.',
      '    subject: proposal',
      `    subject_hash: ${validHash}`,
      '    approver: ""',
      '  - {',
      '      subject: spec,',
      `      subject_hash: ${validHash},`,
      `      approver: ${APPROVER}`,
      '    }',
      '',
    ].join('\n');
    await fs.writeFile(path.join(changeDir, 'decisions.yaml'), yamlText);
    const read = readReviewConfirmationRecords(changeDir);
    expect(read.issues).toEqual([
      expect.objectContaining({
        level: 'ERROR',
        path: 'decisions.yaml',
        line: 6,
        message: expect.stringContaining('approver is required'),
      }),
    ]);
    expect(read.records).toEqual([
      expect.objectContaining({
        subject: 'spec',
        subjectHash: validHash,
        approver: APPROVER,
        line: 10,
      }),
    ]);
  });
});
