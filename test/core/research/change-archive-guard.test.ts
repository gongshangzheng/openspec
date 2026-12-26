import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  checkResearchArchiveReadiness,
  collectResearchArchiveBaseline,
  computeResearchArchiveBaselineHash,
  diffResearchArchiveBaselines,
  resumeResearchArchive,
  validateChangeResearchArchive,
  type ResearchArchiveBaseline,
  type ResearchArchiveJournal,
  type ResearchArchiveReadinessInput,
  type ResearchArchiveRecoveryInput,
} from '../../../src/core/research/change-archive-guard.js';
import {
  RESEARCH_TYP_TODO_VALUE,
} from '../../../src/core/research/org-entity-model.js';
import {
  parseReasoningDocument,
  type ReasoningEvent,
} from '../../../src/core/research/reasoning-records.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const DEF_ID = '39f7a233-24dd-4d29-925f-936b3b74439f';
const AXIOM_ID = 'afb9dd3f-8141-4b96-a24b-d59f4b1395ec';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const OBS_ID = '55bda36f-9988-4992-a1c8-48e6f0473ee3';
const ANOMALY_ID = '56bda36f-9988-4992-a1c8-48e6f0473ee4';
const ANOMALY_JUDGMENT_ID = '57bda36f-9988-4992-a1c8-48e6f0473ee5';
const CONC_ID = '4e946e50-068a-4f76-a34a-a2a89c09e5e9';
const ANSWER_ID = '4f946e50-068a-4f76-a34a-a2a89c09e5ea';
const ANSWER_JUDGMENT_ID = '5f946e50-068a-4f76-a34a-a2a89c09e5eb';
const JUDGMENT_ID = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a7d';
const UNRELATED_HYP_ID = '6e96e39f-54f2-48b8-97ad-2b8d1d8f8a7c';
const EVENT_ID = 'a1111111-1111-4111-8111-111111111111';
const SECOND_EVENT_ID = 'a2222222-2222-4222-8222-222222222222';
const CHANGE_HASH = 'b'.repeat(64);

function doc(content: string, sourcePath = 'audio.org'): ReturnType<typeof parseReasoningDocument> {
  const org = [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: audio-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,research-agent',
    '',
    content,
  ].join('\n');
  return parseReasoningDocument(org, sourcePath);
}

function node(type: string, title: string, properties: string[]): string {
  return [`** ${type} ${title}`, ':PROPERTIES:', ...properties, ':END:'].join('\n');
}

function baseNodes(hypothesisState: string, extra: string[] = []): ReturnType<typeof parseReasoningDocument> {
  return doc([
    node('QUESTION', 'Does disabling cross-frame attention increase WER?', [
      `:ID: ${QUESTION_ID}`,
      `:DOMAIN_ID: ${DOMAIN_ID}`,
      ':QUESTION: Does disabling cross-frame attention increase WER?',
      `:METRIC_REF: ${DEF_ID}`,
      ':STOP_CONDITION: accept support, refutation, or inconclusive',
      ':VERSION: 1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('DEF', 'Word error rate', [
      `:ID: ${DEF_ID}`,
      ':SOURCE: repo:asr-eval:docs/wer.org@audio-v1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('AXIOM', 'Fixed corpus', [
      `:ID: ${AXIOM_ID}`,
      ':SOURCE: artifact:dataset-manifest@2026-12',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('HYP', 'Removing cross-frame attention increases WER', [
      `:ID: ${HYP_ID}`,
      `:STATE: ${hypothesisState}`,
      `:QUESTION: ${QUESTION_ID}`,
      `:AUTHOR_ID: research-agent@1`,
      `:BY: ${EXP_ID}`,
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('EXP', 'Cross-frame attention ablation', [
      `:ID: ${EXP_ID}`,
      ':STATE: completed',
      `:HYP: ${HYP_ID}`,
      ':AUTHOR_ID: experiment-runner@1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('OBS', 'No WER improvement', [
      `:ID: ${OBS_ID}`,
      ':ATTR: expected',
      `:AUTHOR_ID: research-agent@1`,
      ':SOURCE: artifact:audio-ablation-run@2026-12',
      ':OBSERVED_AT: 2026-12-24T09:00:00Z',
      `:EXP: ${EXP_ID}`,
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('CONC', 'Negative result for cross-frame attention', [
      `:ID: ${CONC_ID}`,
      `:HYP: ${HYP_ID}`,
      `:FROM: ${EXP_ID}`,
      ':AUTHOR_ID: research-agent@1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('JUDGMENT', 'Independent negative judgment', [
      `:ID: ${JUDGMENT_ID}`,
      ':JUDGE_KIND: human',
      ':JUDGE_ID: owner@1',
      `:TARGET: ${HYP_ID}`,
      `:EVIDENCE: ${EXP_ID}`,
      ':VERDICT: refute',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    ...extra,
  ].join('\n\n'));
}

function event(entityId: string, state?: string, id = EVENT_ID): ReasoningEvent {
  return {
    id,
    entityId,
    revision: 1,
    event: state === undefined ? 'record_created' : 'state_transition',
    ...(state === undefined ? {} : { state }),
  };
}

function baseline(content: string): ResearchArchiveBaseline {
  return {
    root: '/worktree',
    files: [
      { category: 'domain', path: 'research/audio/domain.org', content: 'domain-v1' },
      { category: 'reasoning', path: 'research/audio/records.org', content },
      { category: 'spec', path: 'tspec/specs/audio/spec.org', content: 'spec-v1' },
      { category: 'fsm', path: 'tspec/fsms/hypothesis.mmd', content: 'fsm-v1' },
    ],
  };
}

function readinessInput(overrides: Partial<ResearchArchiveReadinessInput> = {}): ResearchArchiveReadinessInput {
  const documents = [baseNodes('refuted')];
  const archiveBaseline = baseline('records-v1');
  return {
    plan_mode: { metadata: { plan_mode: 'research' }, proposalPresent: false, research_documents: documents },
    documents,
    events: [event(EXP_ID), event(HYP_ID, 'refuted', SECOND_EVENT_ID)],
    publication_roots: [CONC_ID],
    baseline: archiveBaseline,
    expected_baseline_hash: computeResearchArchiveBaselineHash(archiveBaseline),
    lock: {
      held: true,
      owner: 'current',
      operator_confirmed_reclaim: false,
      baseline_hash: computeResearchArchiveBaselineHash(archiveBaseline),
    },
    ...overrides,
  };
}

describe('research archive readiness', () => {
  it('archives refuted and inconclusive research as successful contributions', () => {
    const refuted = checkResearchArchiveReadiness(readinessInput());
    expect(refuted).toMatchObject({
      valid: true,
      mode: 'research',
      research_applicable: true,
      publication_permitted: true,
      diagnostics: [],
    });
    expect(refuted.closure_entities).toEqual([CONC_ID, EXP_ID, HYP_ID, QUESTION_ID].sort());
    expect(refuted.passed_checks).toEqual([
      'plan_mode',
      'baseline',
      'graph',
      'research_closure',
      'lock',
    ]);

    const inconclusiveDocs = [baseNodes('inconclusive')];
    const inconclusive = checkResearchArchiveReadiness(readinessInput({
      documents: inconclusiveDocs,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: inconclusiveDocs,
      },
      events: [event(EXP_ID), event(HYP_ID, 'inconclusive', SECOND_EVENT_ID)],
    }));
    expect(inconclusive.valid).toBe(true);
    expect(inconclusive.diagnostics).toEqual([]);
  });

  it('hashes distinct baselines with ambiguous root and path newlines separately', () => {
    const domainHash = computeResearchArchiveBaselineHash({
      root: '/worktree',
      files: [{ category: 'domain', path: 'a', content: 'c' }],
    });
    const specHash = computeResearchArchiveBaselineHash({
      root: '/worktree',
      files: [{ category: 'spec', path: 'z', content: 'y' }],
    });
    const ambiguous = computeResearchArchiveBaselineHash({
      root: `/worktree\n${domainHash}\t${specHash}`,
      files: [
        { category: 'domain', path: 'a', content: 'c' },
        { category: 'spec', path: 'z', content: 'y' },
      ],
    });
    expect(ambiguous).not.toBe(computeResearchArchiveBaselineHash({
      root: '/worktree',
      files: [
        { category: 'domain', path: 'a', content: 'c' },
        { category: 'spec', path: 'z', content: 'y' },
      ],
    }));
  });

  it('traverses closure with uppercase UUID references', () => {
    const content = [
      node('QUESTION', 'Q', [
        `:ID: ${QUESTION_ID.toUpperCase()}`,
        `:DOMAIN_ID: ${DOMAIN_ID.toUpperCase()}`,
        ':QUESTION: Does disabling cross-frame attention increase WER?',
        `:METRIC_REF: ${DEF_ID.toUpperCase()}`,
        ':STOP_CONDITION: accept support, refutation, or inconclusive',
        ':VERSION: 1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('DEF', 'WER', [
        `:ID: ${DEF_ID.toUpperCase()}`,
        ':SOURCE: repo:asr-eval:docs/wer.org@audio-v1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('HYP', 'Removing cross-frame attention increases WER', [
        `:ID: ${HYP_ID.toUpperCase()}`,
        ':STATE: refuted',
        `:QUESTION: ${QUESTION_ID.toUpperCase()}`,
        ':AUTHOR_ID: research-agent@1',
        `:BY: ${EXP_ID.toUpperCase()}`,
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('EXP', 'Ablation', [
        `:ID: ${EXP_ID.toUpperCase()}`,
        ':STATE: completed',
        `:HYP: ${HYP_ID.toUpperCase()}`,
        ':AUTHOR_ID: experiment-runner@1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('CONC', 'Negative result', [
        `:ID: ${CONC_ID.toUpperCase()}`,
        `:HYP: ${HYP_ID.toUpperCase()}`,
        `:FROM: ${EXP_ID.toUpperCase()}`,
        ':AUTHOR_ID: research-agent@1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('JUDGMENT', 'Independent negative judgment', [
        `:ID: ${JUDGMENT_ID.toUpperCase()}`,
        ':JUDGE_KIND: human',
        ':JUDGE_ID: owner@1',
        `:TARGET: ${HYP_ID.toUpperCase()}`,
        `:EVIDENCE: ${EXP_ID.toUpperCase()}`,
        ':VERDICT: refute',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
    ].join('\n\n');
    const documents = [doc(content)];
    const result = checkResearchArchiveReadiness(readinessInput({
      documents,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: documents,
      },
      publication_roots: [CONC_ID.toUpperCase()],
      events: [event(EXP_ID.toUpperCase()), event(HYP_ID.toUpperCase(), 'refuted', SECOND_EVENT_ID)],
    }));
    expect(result.valid).toBe(true);
    expect(result.closure_entities).toEqual([CONC_ID, EXP_ID, HYP_ID, QUESTION_ID].sort());
  });

  it('rejects a settled hypothesis without a completed experiment and independent judgment', () => {
    const withoutExperiment = baseNodes('refuted').records
      .filter((record) => record.type !== 'EXP' && record.type !== 'JUDGMENT')
      .map((record) => {
        const properties = { ...record.properties };
        if (record.type === 'HYP') delete properties.BY;
        if (record.type === 'OBS') delete properties.EXP;
        if (record.type === 'CONC') delete properties.FROM;
        return { ...record, properties };
      });
    const noExperimentDocs = [{
      sourcePath: 'audio.org',
      domain: baseNodes('refuted').domain,
      records: withoutExperiment,
    }];
    const withoutJudgment = baseNodes('refuted').records.filter((record) => record.type !== 'JUDGMENT');
    const noJudgmentDocs = [{
      sourcePath: 'audio.org',
      domain: baseNodes('refuted').domain,
      records: withoutJudgment,
    }];

    const missingExperiment = checkResearchArchiveReadiness(readinessInput({
      documents: noExperimentDocs,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: noExperimentDocs,
      },
      events: [],
    }));
    expect(missingExperiment.valid).toBe(false);
    expect(missingExperiment.diagnostics).toContainEqual({
      code: 'research_archive_negative_invalid',
      entity_uuid: HYP_ID,
      missing: 'completed non-archived EXP',
      next: 'retain a completed non-archived experiment for the settled hypothesis',
    });

    const missingJudgment = checkResearchArchiveReadiness(readinessInput({
      documents: noJudgmentDocs,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: noJudgmentDocs,
      },
      events: [event(EXP_ID), event(HYP_ID, 'refuted', SECOND_EVENT_ID)],
    }));
    expect(missingJudgment.valid).toBe(false);
    expect(missingJudgment.diagnostics).toContainEqual({
      code: 'research_archive_negative_invalid',
      entity_uuid: HYP_ID,
      missing: 'independent refute JUDGMENT',
      next: 'bind an independent judgment with the matching verdict and evidence',
    });
  });

  it('keeps unrelated open hypotheses and pending anomaly reviews outside the closure', () => {
    const unrelated = node('HYP', 'Unrelated open hypothesis', [
      `:ID: ${UNRELATED_HYP_ID}`,
      ':STATE: open',
      `:QUESTION: ${QUESTION_ID}`,
      ':AUTHOR_ID: research-agent@2',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]);
    const anomaly = node('OBS', 'Pending anomaly', [
      `:ID: ${ANOMALY_ID}`,
      ':ATTR: anomaly',
      `:AUTHOR_ID: research-agent@1`,
      ':SOURCE: artifact:pending-anomaly@2026-12',
      ':OBSERVED_AT: 2026-12-24T10:00:00Z',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]);
    const review = node('JUDGMENT', 'Pending review', [
      `:ID: ${ANOMALY_JUDGMENT_ID}`,
      ':JUDGE_KIND: human',
      ':JUDGE_ID: owner@1',
      `:TARGET: ${ANOMALY_ID}`,
      `:REVIEW_OF: ${ANOMALY_ID}`,
      ':VERDICT: review_rejected',
      `:EVIDENCE: ${DEF_ID}`,
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]);
    const documents = [baseNodes('refuted', [unrelated, anomaly, review])];
    const result = checkResearchArchiveReadiness(readinessInput({
      documents,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: documents,
      },
      events: [event(EXP_ID), event(HYP_ID, 'refuted', SECOND_EVENT_ID)],
    }));

    expect(result.valid).toBe(true);
    expect(result.closure_entities).not.toContain(UNRELATED_HYP_ID);
    expect(result.closure_entities).not.toContain(ANOMALY_ID);
    expect(result.closure_entities).not.toContain(ANOMALY_JUDGMENT_ID);
  });

  it('requires fresh validation when the locked baseline changed or a manual edit bypassed the lock', () => {
    const current = baseline('records-v2');
    const expected = computeResearchArchiveBaselineHash(baseline('records-v1'));
    const concurrent = checkResearchArchiveReadiness(readinessInput({
      baseline: current,
      expected_baseline_hash: expected,
    }));
    expect(concurrent.valid).toBe(false);
    expect(concurrent.diagnostics).toContainEqual({
      code: 'research_archive_baseline_changed',
      missing: expected,
      next: 'rerun closure validation against the latest locked baseline',
    });

    const currentHash = computeResearchArchiveBaselineHash(current);
    const edited = checkResearchArchiveReadiness(readinessInput({
      baseline: current,
      expected_baseline_hash: currentHash,
      lock: {
        held: true,
        owner: 'exited',
        operator_confirmed_reclaim: false,
        baseline_hash: expected,
      },
    }));
    expect(edited.valid).toBe(false);
    expect(edited.diagnostics).toContainEqual({
      code: 'research_archive_lock_baseline_mismatch',
      missing: expected,
      next: 'recreate the archive attempt from the baseline read under the current lock',
    });
  });

  it('requires mixed spec closure and an unlockable released lock', () => {
    const documents = [baseNodes('refuted')];
    const mixedMissing = checkResearchArchiveReadiness(readinessInput({
      documents,
      plan_mode: {
        metadata: { plan_mode: 'mixed' },
        proposalPresent: true,
        research_documents: documents,
        spec_delta_ids: ['audio-spec'],
      },
      spec_closure: { missing: ['scenario evidence'] },
      events: [event(EXP_ID), event(HYP_ID, 'refuted', SECOND_EVENT_ID)],
    }));
    expect(mixedMissing.valid).toBe(false);
    expect(mixedMissing.diagnostics).toContainEqual({
      code: 'research_archive_spec_closure_open',
      missing: 'scenario evidence',
      next: 'close the specification delta independently before publishing the generation',
    });

    const liveLock = checkResearchArchiveReadiness(readinessInput({
      documents,
      plan_mode: {
        metadata: { plan_mode: 'mixed' },
        proposalPresent: true,
        research_documents: documents,
        spec_delta_ids: ['audio-spec'],
      },
      spec_closure: { missing: [] },
      lock: {
        held: true,
        owner: 'live',
        operator_confirmed_reclaim: false,
        baseline_hash: computeResearchArchiveBaselineHash(baseline('records-v1')),
      },
      events: [event(EXP_ID), event(HYP_ID, 'refuted', SECOND_EVENT_ID)],
    }));
    expect(liveLock.diagnostics).toContainEqual({
      code: 'research_archive_lock_owner_live',
      next: 'wait for the lock owner to exit without taking the lock',
    });
  });
});

function journal(overrides: Partial<ResearchArchiveJournal> = {}): ResearchArchiveJournal {
  return {
    attempt_id: 'attempt-1',
    baseline_hash: 'a'.repeat(64),
    change_hash: CHANGE_HASH,
    completed_steps: [
      'plan_mode',
      'graph',
      'research_closure',
      'baseline',
      'lock',
      'publish_generation',
    ],
    targets: {
      change_dir: '/worktree/tspec/changes/research-change',
      archive_dir: '/worktree/tspec/changes/archive/2026-12-26-research-change',
      generation_dir: '/worktree/tspec/generations/1',
    },
    next_step: 'move_change',
    ...overrides,
  };
}

function recoveryInput(overrides: Partial<ResearchArchiveRecoveryInput> = {}): ResearchArchiveRecoveryInput {
  const archiveBaseline = baseline('records-v1');
  const archiveJournal = journal({ baseline_hash: computeResearchArchiveBaselineHash(archiveBaseline) });
  return {
    journal: archiveJournal,
    baseline: archiveBaseline,
    lock: {
      held: true,
      owner: 'current',
      operator_confirmed_reclaim: false,
      baseline_hash: computeResearchArchiveBaselineHash(archiveBaseline),
    },
    state: {
      change_dir_exists: true,
      change_hash: archiveJournal.change_hash,
      archive_dir_exists: false,
      generation_dir_exists: true,
      generation_baseline_hash: archiveJournal.baseline_hash,
    },
    ...overrides,
  };
}

describe('research archive recovery', () => {
  it('replays only unfinished steps after an interrupted generation publish', () => {
    const result = resumeResearchArchive(recoveryInput());
    expect(result).toMatchObject({
      valid: true,
      reused_steps: [
        'plan_mode',
        'graph',
        'research_closure',
        'baseline',
        'lock',
        'publish_generation',
      ],
      remaining_steps: ['move_change', 'finalize'],
      next_step: 'move_change',
      diagnostics: [],
    });
  });

  it('completes an archive already moved but not finalized without rolling it back', () => {
    const archiveHash = journal({ baseline_hash: computeResearchArchiveBaselineHash(baseline('records-v1')) }).baseline_hash;
    const movedSteps = [...journal().completed_steps, 'move_change'] as const;
    const result = resumeResearchArchive(recoveryInput({
      journal: journal({ baseline_hash: archiveHash, completed_steps: movedSteps, next_step: 'finalize' }),
      state: {
        change_dir_exists: false,
        archive_dir_exists: true,
        archive_hash: CHANGE_HASH,
        generation_dir_exists: true,
        generation_baseline_hash: archiveHash,
      },
    }));
    expect(result.valid).toBe(true);
    expect(result.next_step).toBe('finalize');
    expect(result.remaining_steps).toEqual(['finalize']);
  });

  it('fails closed when the baseline was edited outside the lock', () => {
    const archiveBaseline = baseline('records-v1');
    const archivedJournal = journal({
      baseline_hash: computeResearchArchiveBaselineHash(archiveBaseline),
      next_step: 'finalize',
    });
    const result = resumeResearchArchive(recoveryInput({
      journal: archivedJournal,
      baseline: baseline('records-hand-edited'),
      lock: {
        held: true,
        owner: 'current',
        operator_confirmed_reclaim: false,
        baseline_hash: archivedJournal.baseline_hash,
      },
      state: {
        change_dir_exists: false,
        archive_dir_exists: true,
        archive_hash: CHANGE_HASH,
        generation_dir_exists: true,
        generation_baseline_hash: archivedJournal.baseline_hash,
      },
    }));
    expect(result.valid).toBe(false);
    expect(result.next_step).toBe('resolve_diagnostics');
    expect(result.diagnostics).toContainEqual({
      code: 'research_archive_baseline_changed',
      missing: archivedJournal.baseline_hash,
      next: 'start a new attempt after revalidating the latest baseline',
    });
  });

  it('refuses to infer a completed move from an incomplete journal', () => {
    const archiveBaseline = baseline('records-v1');
    const archiveHash = computeResearchArchiveBaselineHash(archiveBaseline);
    const result = resumeResearchArchive(recoveryInput({
      journal: journal({
        baseline_hash: archiveHash,
        completed_steps: ['plan_mode', 'graph'],
        next_step: 'research_closure',
      }),
      baseline: archiveBaseline,
      lock: {
        held: true,
        owner: 'current',
        operator_confirmed_reclaim: false,
        baseline_hash: archiveHash,
      },
      state: {
        change_dir_exists: false,
        archive_dir_exists: true,
        archive_hash: CHANGE_HASH,
        generation_dir_exists: true,
        generation_baseline_hash: archiveHash,
      },
    }));
    expect(result.valid).toBe(false);
    expect(result.diagnostics).toContainEqual({
      code: 'research_archive_recovery_journal_invalid',
      missing: 'publish_generation',
      next: 'record generation publication before advancing move_change or finalize',
    });
  });

  it('refuses to advance from completed graph state without prior archive checks', () => {
    const archiveBaseline = baseline('records-v1');
    const archiveHash = computeResearchArchiveBaselineHash(archiveBaseline);
    const result = resumeResearchArchive(recoveryInput({
      journal: journal({
        baseline_hash: archiveHash,
        completed_steps: ['graph'],
        next_step: 'research_closure',
      }),
      baseline: archiveBaseline,
      lock: {
        held: true,
        owner: 'current',
        operator_confirmed_reclaim: false,
        baseline_hash: archiveHash,
      },
      state: {
        change_dir_exists: true,
        change_hash: CHANGE_HASH,
        archive_dir_exists: false,
        generation_dir_exists: true,
        generation_baseline_hash: archiveHash,
      },
    }));
    expect(result.valid).toBe(false);
    expect(result.diagnostics).toContainEqual({
      code: 'research_archive_recovery_journal_invalid',
      missing: 'plan_mode',
      next: 'record plan_mode before advancing archive generation, move, or finalization',
    });
    expect(result.diagnostics).toContainEqual({
      code: 'research_archive_recovery_journal_invalid',
      missing: 'publish_generation',
      next: 'record generation publication before advancing move_change or finalize',
    });
  });

  it('fails closed when the lock owner is live or unknown without confirmation', () => {
    const live = resumeResearchArchive(recoveryInput({
      lock: {
        held: true,
        owner: 'live',
        operator_confirmed_reclaim: false,
        baseline_hash: journal({ baseline_hash: computeResearchArchiveBaselineHash(baseline('records-v1')) }).baseline_hash,
      },
    }));
    expect(live.valid).toBe(false);
    expect(live.diagnostics[0]?.code).toBe('research_archive_lock_owner_live');

    const unknown = resumeResearchArchive(recoveryInput({
      lock: {
        held: true,
        owner: 'unknown',
        operator_confirmed_reclaim: false,
        baseline_hash: computeResearchArchiveBaselineHash(baseline('records-v1')),
      },
    }));
    expect(unknown.valid).toBe(false);
    expect(unknown.diagnostics).toContainEqual({
      code: 'research_archive_lock_state_unknown',
      next: 'confirm the lock owner exited or obtain operator confirmation before reclaiming',
    });
  });

  it('lists exact added, removed, and modified baseline files when recovery detects an out-of-band edit', () => {
    const previous = baseline('records-v1');
    const edited: ResearchArchiveBaseline = {
      root: previous.root,
      files: [
        ...previous.files.filter((file) => file.path !== 'tspec/fsms/hypothesis.mmd').map((file) =>
          file.path === 'research/audio/records.org'
            ? { ...file, content: 'records-hand-edited' }
            : file
        ),
        { category: 'domain', path: 'research/audio/extra.org', content: 'extra-domain' },
      ],
    };
    expect(diffResearchArchiveBaselines(previous, edited)).toEqual({
      added: ['research/audio/extra.org'],
      removed: ['tspec/fsms/hypothesis.mmd'],
      modified: ['research/audio/records.org'],
    });

    const expectedHash = computeResearchArchiveBaselineHash(previous);
    const result = resumeResearchArchive(recoveryInput({
      journal: journal({ baseline_hash: expectedHash, next_step: 'move_change' }),
      expected_baseline: previous,
      baseline: edited,
      lock: {
        held: true,
        owner: 'current',
        operator_confirmed_reclaim: false,
        baseline_hash: expectedHash,
      },
    }));
    expect(result.valid).toBe(false);
    expect(result.baseline_diff).toEqual({
      added: ['research/audio/extra.org'],
      removed: ['tspec/fsms/hypothesis.mmd'],
      modified: ['research/audio/records.org'],
    });
    expect(result.diagnostics[0]?.missing).toContain('added: research/audio/extra.org');
    expect(result.diagnostics[0]?.missing).toContain('removed: tspec/fsms/hypothesis.mmd');
    expect(result.diagnostics[0]?.missing).toContain('modified: research/audio/records.org');
  });
});

describe('research archive multi-experiment and inconclusive Answer closure', () => {
  const SECOND_EXP_ID = '912f945b-5180-4cf6-a52f-970c763f6f43';
  const THIRD_EVENT_ID = 'a3333333-3333-4333-8333-333333333333';

  it('accepts a refuted HYP whose independent judgment cites the second completed experiment', () => {
    const content = [
      node('QUESTION', 'Does disabling cross-frame attention increase WER?', [
        `:ID: ${QUESTION_ID}`,
        `:DOMAIN_ID: ${DOMAIN_ID}`,
        ':QUESTION: Does disabling cross-frame attention increase WER?',
        `:METRIC_REF: ${DEF_ID}`,
        ':STOP_CONDITION: accept support, refutation, or inconclusive',
        ':VERSION: 1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('DEF', 'Word error rate', [
        `:ID: ${DEF_ID}`,
        ':SOURCE: repo:asr-eval:docs/wer.org@audio-v1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('HYP', 'Removing cross-frame attention increases WER', [
        `:ID: ${HYP_ID}`,
        ':STATE: refuted',
        `:QUESTION: ${QUESTION_ID}`,
        ':AUTHOR_ID: research-agent@1',
        `:BY: ${EXP_ID},${SECOND_EXP_ID}`,
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('EXP', 'Initial ablation', [
        `:ID: ${EXP_ID}`,
        ':STATE: completed',
        `:HYP: ${HYP_ID}`,
        ':AUTHOR_ID: experiment-runner@1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('EXP', 'Replication ablation', [
        `:ID: ${SECOND_EXP_ID}`,
        ':STATE: completed',
        `:HYP: ${HYP_ID}`,
        ':AUTHOR_ID: experiment-runner@1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('CONC', 'Negative result backed by second run', [
        `:ID: ${CONC_ID}`,
        `:HYP: ${HYP_ID}`,
        `:FROM: ${SECOND_EXP_ID}`,
        ':AUTHOR_ID: research-agent@1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('JUDGMENT', 'Independent negative judgment citing second run', [
        `:ID: ${JUDGMENT_ID}`,
        ':JUDGE_KIND: human',
        ':JUDGE_ID: owner@1',
        `:TARGET: ${HYP_ID}`,
        `:EVIDENCE: ${SECOND_EXP_ID}`,
        ':VERDICT: refute',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
    ].join('\n\n');
    const documents = [doc(content)];
    const result = checkResearchArchiveReadiness(readinessInput({
      documents,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: documents,
      },
      events: [
        event(EXP_ID, undefined, EVENT_ID),
        event(SECOND_EXP_ID, undefined, SECOND_EVENT_ID),
        event(HYP_ID, 'refuted', THIRD_EVENT_ID),
      ],
    }));
    expect(result.valid).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it('validates inconclusive Answer CONC verdict matching without rewriting to confirmed or refuted', () => {
    const answerNode = node('CONC', 'Inconclusive audio answer', [
      `:ID: ${ANSWER_ID}`,
      `:HYP: ${HYP_ID}`,
      `:FROM: ${EXP_ID}`,
      `:ANSWER_FOR: ${QUESTION_ID}`,
      ':ANSWER_KIND: inconclusive',
      ':AUTHOR_ID: research-agent@1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]);
    const matchingJudgment = node('JUDGMENT', 'Independent inconclusive answer judgment', [
      `:ID: ${ANSWER_JUDGMENT_ID}`,
      ':JUDGE_KIND: human',
      ':JUDGE_ID: owner@1',
      `:TARGET: ${ANSWER_ID}`,
      `:EVIDENCE: ${EXP_ID}`,
      ':VERDICT: inconclusive',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]);
    const okDocs = [baseNodes('inconclusive', [answerNode, matchingJudgment])];
    const ok = checkResearchArchiveReadiness(readinessInput({
      documents: okDocs,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: okDocs,
      },
      publication_roots: [ANSWER_ID],
      events: [event(EXP_ID), event(HYP_ID, 'inconclusive', SECOND_EVENT_ID)],
    }));
    expect(ok.valid).toBe(true);

    const mismatchedJudgment = node('JUDGMENT', 'Wrong verdict judgment', [
      `:ID: ${ANSWER_JUDGMENT_ID}`,
      ':JUDGE_KIND: human',
      ':JUDGE_ID: owner@1',
      `:TARGET: ${ANSWER_ID}`,
      `:EVIDENCE: ${EXP_ID}`,
      ':VERDICT: support',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]);
    const badDocs = [baseNodes('inconclusive', [answerNode, mismatchedJudgment])];
    const bad = checkResearchArchiveReadiness(readinessInput({
      documents: badDocs,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: badDocs,
      },
      publication_roots: [ANSWER_ID],
      events: [event(EXP_ID), event(HYP_ID, 'inconclusive', SECOND_EVENT_ID)],
    }));
    expect(bad.valid).toBe(false);
    expect(bad.diagnostics).toContainEqual({
      code: 'research_archive_negative_invalid',
      entity_uuid: ANSWER_ID,
      missing: 'independent inconclusive JUDGMENT',
      next: 'bind the Answer to its independent judgment verdict',
    });
  });
});

describe('validateChangeResearchArchive on disk', () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    for (const root of tempRoots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('collects domain, reasoning, spec, and fsm baseline files and detects duplicate UUID conflicts', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-archive-guard-disk-'));
    tempRoots.push(root);
    const planningRoot = path.join(root, 'tspec');
    const changeDir = path.join(planningRoot, 'changes', 'dup-study');
    fs.mkdirSync(path.join(planningRoot, 'research'), { recursive: true });
    fs.mkdirSync(path.join(planningRoot, 'specs', 'audio'), { recursive: true });
    fs.mkdirSync(path.join(planningRoot, 'fsms'), { recursive: true });
    fs.mkdirSync(path.join(changeDir, 'research'), { recursive: true });

    const domainDoc = [
      `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
      `#+DOMAIN_ID: ${DOMAIN_ID}`,
      '#+DOMAIN_VERSION: audio-v1',
      '#+DOMAIN_SCOPE: audio-attention',
      '#+DOMAIN_READERS: owner,research-agent',
      '',
      node('QUESTION', 'Global question', [
        `:ID: ${QUESTION_ID}`,
        `:DOMAIN_ID: ${DOMAIN_ID}`,
        ':QUESTION: Does disabling cross-frame attention increase WER?',
        ':METRIC_REF: wer',
        ':STOP_CONDITION: support, refutation, or inconclusive',
        ':VERSION: 1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
    ].join('\n');
    fs.writeFileSync(path.join(planningRoot, 'research', 'audio.org'), domainDoc, 'utf-8');
    fs.writeFileSync(path.join(planningRoot, 'specs', 'audio', 'spec.org'), '* Purpose\nAudio.\n', 'utf-8');
    fs.writeFileSync(path.join(planningRoot, 'fsms', 'audio.mmd'), 'stateDiagram-v2\n  [*] --> A\n', 'utf-8');
    fs.writeFileSync(path.join(changeDir, 'research', 'dup.org'), domainDoc, 'utf-8');

    const collected = collectResearchArchiveBaseline(planningRoot);
    expect(collected.files.map((file) => [file.category, file.path])).toEqual([
      ['fsm', 'fsms/audio.mmd'],
      ['domain', 'research/audio.org'],
      ['spec', 'specs/audio/spec.org'],
    ]);

    const result = validateChangeResearchArchive({
      changeDir,
      planningRoot,
      mode: 'research',
    });
    expect(result.valid).toBe(false);
    expect(result.diagnostics.some((entry) => entry.code === 'research_archive_graph_invalid')).toBe(true);
    expect(result.diagnostics.some((entry) => entry.missing?.includes('duplicate UUID'))).toBe(true);
  });
});
