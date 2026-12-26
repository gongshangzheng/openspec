import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  formatResearchEntityDefinitions,
  formatReferenceDiagnostic,
  formatTransitionRejection,
  rejectResearchTransition,
  RESEARCH_ENTITY_DEFINITIONS,
  RESEARCH_STAGES,
  researchEnablementDiagnostic,
  researchReferenceReport,
  researchStageGuidance,
  resolveResearchEnablement,
  resolveResearchReverificationBlocker,
  scanResearchDocuments,
} from '../../../src/core/research/research-guidance.js';
import {
  AUDIO_ATTENTION_EXAMPLE,
  RESEARCH_DOMAIN_TEMPLATE,
  getResearchTemplates,
} from '../../../src/core/research/research-templates.js';
import {
  parseResearchOrgDocument,
  ResearchOrgParseError,
  RESEARCH_TYP_TODO_VALUE,
  type ResearchOrgDocument,
} from '../../../src/core/research/org-entity-model.js';
import {
  ENTITY_FIELD_SPECS,
  validateReasoningGraph,
} from '../../../src/core/research/reasoning-records.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const DEF_ID = '39f7a233-24dd-4d29-925f-936b3b74439f';
const AXIOM_ID = 'afb9dd3f-8141-4b96-a24b-d59f4b1395ec';
const OBS_ID = '55bda36f-9988-4992-a1c8-48e6f0473ee3';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';

function docHeader(): string {
  return [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: research-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,research-agent',
    '',
  ].join('\n');
}

function node(type: string, title: string, properties: string[]): string {
  return [`** ${type} ${title}`, ':PROPERTIES:', ...properties, ':END:'].join('\n');
}

function illegalAssumesDocument(): ResearchOrgDocument {
  return parseResearchOrgDocument(
    [
      docHeader(),
      node('OBS', 'Observed baseline', [
        `:ID: ${OBS_ID}`,
        ':ATTR: expected',
        ':SOURCE: artifact:acceptance-plan@2026-12',
        ':OBSERVED_AT: 2026-12-23T00:00:00Z',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('AXIOM', 'Fixed corpus', [
        `:ID: ${AXIOM_ID}`,
        ':SOURCE: artifact:dataset-manifest@2026-12',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('DEF', 'Word error rate', [
        `:ID: ${DEF_ID}`,
        ':SOURCE: repo:asr-eval:docs/evaluation-spec.org@2a0f4baa',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('LEMMA', 'Ablation isolates the cross-frame effect', [
        `:ID: ${HYP_ID}`,
        `:FROM: ${AXIOM_ID}`,
        `:ASSUMES: ${OBS_ID}`,
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('QUESTION', 'Audio attention question', [
        `:ID: ${DOMAIN_ID}`,
        `:DOMAIN_ID: ${DOMAIN_ID}`,
        ':QUESTION: Does disabling cross-frame attention increase WER?',
        `:METRIC_REF: ${DEF_ID}`,
        ':STOP_CONDITION: Support or refutation reaches the declared sample threshold.',
        ':VERSION: 1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('EXP', 'Audio attention ablation', [
        `:ID: ${EXP_ID}`,
        ':STATE: planned',
        `:HYP: ${HYP_ID}`,
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
    ].join('\n\n'),
    'audio.org'
  );
}

describe('research enablement', () => {
  it('stays disabled when research.enabled is absent and does not infer it from the research directory', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'tspec-research-gate-'));
    try {
      mkdirSync(path.join(root, 'tspec', 'research'), { recursive: true });
      writeFileSync(
        path.join(root, 'tspec', 'research', 'domain.org'),
        `${docHeader()}${node('DEF', 'Definition', [`ID: ${DEF_ID}`, ':SCOPE: x', ':READERS: owner', ':END:'].slice(0, 3))}`,
        'utf-8'
      );
      const enablement = resolveResearchEnablement({ projectRoot: root, projectConfig: { schema: 'spec-driven-org' } });
      expect(enablement.enabled).toBe(false);
      expect(enablement.rootPresent).toBe(true);
      expect(researchEnablementDiagnostic(enablement)).toMatchObject({ code: 'research_disabled' });
      expect(scanResearchDocuments(enablement)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails closed with research_root_missing when enabled without a declared root', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'tspec-research-gate-'));
    try {
      mkdirSync(path.join(root, 'tspec'), { recursive: true });
      const enablement = resolveResearchEnablement({
        projectRoot: root,
        projectConfig: { schema: 'spec-driven-org', research: { enabled: true } },
      });
      expect(enablement.enabled).toBe(true);
      expect(enablement.rootPresent).toBe(false);
      expect(researchEnablementDiagnostic(enablement)).toMatchObject({ code: 'research_root_missing' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('enables only through config.yaml and reads the declared root', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'tspec-research-gate-'));
    try {
      mkdirSync(path.join(root, 'tspec', 'research'), { recursive: true });
      writeFileSync(
        path.join(root, 'tspec', 'research', 'domain.org'),
        [
          docHeader(),
          node('DEF', 'Word error rate', [
            `:ID: ${DEF_ID}`,
            ':SOURCE: repo:asr-eval:docs/evaluation-spec.org@2a0f4baa',
            ':SCOPE: synthetic-noisy-speech@2026-12',
            ':READERS: owner,research-agent',
          ]),
        ].join('\n\n'),
        'utf-8'
      );
      const enablement = resolveResearchEnablement({
        projectRoot: root,
        projectConfig: { schema: 'spec-driven-org', research: { enabled: true } },
      });
      expect(researchEnablementDiagnostic(enablement)).toBeUndefined();
      expect(scanResearchDocuments(enablement)).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails closed when an enabled root contains a malformed document', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'tspec-research-malformed-'));
    try {
      mkdirSync(path.join(root, 'tspec', 'research'), { recursive: true });
      writeFileSync(path.join(root, 'tspec', 'research', 'broken.org'), '** HYP missing declaration\n', 'utf-8');
      const enablement = resolveResearchEnablement({
        projectRoot: root,
        projectConfig: { schema: 'spec-driven-org', research: { enabled: true } },
      });
      expect(() => scanResearchDocuments(enablement)).toThrow(ResearchOrgParseError);
      expect(() => scanResearchDocuments(enablement)).toThrow('must declare #+TYP_TODO:');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('research templates', () => {
  it('returns no template bundle for an ordinary project', () => {
    expect(getResearchTemplates({ enabled: false, stage: 'planning' })).toBeUndefined();
  });

  it('keeps EXP planned and the JUDGMENT verdict absent in the audio example', () => {
    expect(RESEARCH_DOMAIN_TEMPLATE).toContain(':STATE: planned');
    expect(RESEARCH_DOMAIN_TEMPLATE).not.toMatch(/^:VERDICT:/mu);
    expect(RESEARCH_DOMAIN_TEMPLATE).toContain('Pending:');
    expect(AUDIO_ATTENTION_EXAMPLE).toContain('Pending:');
    expect(AUDIO_ATTENTION_EXAMPLE).not.toMatch(/^:VERDICT:/mu);
    expect(AUDIO_ATTENTION_EXAMPLE).not.toMatch(/\b\d+(\.\d+)?\s*%\s*(WER|improvement)/u);
  });

  it('keeps both complete nine-entity examples structurally valid', () => {
    for (const content of [RESEARCH_DOMAIN_TEMPLATE, AUDIO_ATTENTION_EXAMPLE]) {
      const document = parseResearchOrgDocument(content, 'example.org');
      const expectedOrder = content === RESEARCH_DOMAIN_TEMPLATE
        ? ['QUESTION', 'DEF', 'AXIOM', 'HYP', 'EXP', 'OBS', 'LEMMA', 'CONC', 'JUDGMENT']
        : ['QUESTION', 'DEF', 'AXIOM', 'HYP', 'EXP', 'LEMMA', 'OBS', 'CONC', 'JUDGMENT'];
      expect(document.records.map((record) => record.type)).toEqual(expectedOrder);
      expect(validateReasoningGraph([document]).diagnostics).toEqual([]);
    }
  });

  it('returns the stage guidance and next files only when enabled', () => {
    const templates = getResearchTemplates({ enabled: true, stage: 'executing' });
    expect(templates?.next).toContain('an EXP result does not edit a HYP');
    expect(templates?.files.map((file) => file.path)).toEqual([
      'tspec/research/domain.org',
      'tspec/research/audio-attention.org',
    ]);
  });
});

describe('research reference diagnostics', () => {
  it('reports an ASSUMES-to-OBS relation with the relation UUID, source/target type and legal targets', () => {
    const report = researchReferenceReport([illegalAssumesDocument()]);
    expect(report.diagnostics).toHaveLength(1);
    const [diagnostic] = report.diagnostics;
    expect(diagnostic).toMatchObject({
      code: 'invalid_relation_target',
      entity_uuid: HYP_ID,
      source_type: 'LEMMA',
      relation_kind: 'ASSUMES',
      target_uuid: OBS_ID,
      target_type: 'OBS',
      allowed_target_types: ['AXIOM', 'DEF'],
    });
    expect(diagnostic?.relation_uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
    expect(diagnostic?.next).toContain('replace');
    expect(diagnostic?.next).not.toContain('free text');
    expect(formatReferenceDiagnostic(diagnostic!)).toContain('invalid_relation_target');
    expect(formatReferenceDiagnostic(diagnostic!)).toContain(`target_uuid=${OBS_ID}`);
  });

  it('reports a dangling reference without proposing a prose substitute', () => {
    const missingTarget = '00000000-0000-4000-8000-000000000000';
    const document = parseResearchOrgDocument(
      [
        docHeader(),
        node('HYP', 'Hypothesis with dangling basis', [
          `:ID: ${HYP_ID}`,
          ':STATE: researching',
          `:QUESTION: ${DOMAIN_ID}`,
          `:FROM: ${missingTarget}`,
          ':SCOPE: synthetic-noisy-speech@2026-12',
          ':READERS: owner,research-agent',
        ]),
      ].join('\n'),
      'dangling.org'
    );
    const report = researchReferenceReport([document]);
    expect(report.diagnostics).toHaveLength(1);
    expect(report.diagnostics[0]).toMatchObject({
      code: 'dangling_reference',
      entity_uuid: HYP_ID,
      source_type: 'HYP',
      relation_kind: 'FROM',
      target_uuid: missingTarget,
    });
    expect(report.diagnostics[0]?.next).toContain(`replace the target UUID ${missingTarget}`);
    expect(formatReferenceDiagnostic(report.diagnostics[0]!)).toContain('dangling_reference');
  });
});

describe('research transition rejection', () => {
  it('returns one authorization rejection with the action, old state and target state', () => {
    const report = rejectResearchTransition({
      code: 'authorization_missing',
      entity_uuid: HYP_ID,
      action: 'confirm_hypothesis',
      from_state: 'testing',
      target_state: 'confirmed',
      missing: 'support JUDGMENT',
      required_permission: 'research.confirm',
      adjudicator: 'audio-owner',
    });
    expect(report.diagnostics.map((entry) => entry.code)).toEqual(['authorization_missing']);
    for (const entry of report.diagnostics) {
      expect(entry).toMatchObject({
        entity_uuid: HYP_ID,
        action: 'confirm_hypothesis',
        missing: 'support JUDGMENT',
        required_permission: 'research.confirm',
        adjudicator: 'audio-owner',
        from_state: 'testing',
        target_state: 'confirmed',
      });
      expect(formatTransitionRejection(entry)).toContain('action=confirm_hypothesis');
      expect(formatTransitionRejection(entry)).toContain('from_state=testing');
      expect(formatTransitionRejection(entry)).toContain('target_state=confirmed');
      expect(entry.next.toLowerCase()).not.toContain('edit state directly');
      expect(entry.next).toContain('retry the same confirm_hypothesis event');
    }
  });

  it('keeps a guard failure distinct from a missing authorization', () => {
    const report = rejectResearchTransition({
      code: 'fsm_guard_failed',
      entity_uuid: HYP_ID,
      action: 'confirm_hypothesis',
      from_state: 'testing',
      target_state: 'confirmed',
      missing: 'support JUDGMENT',
      required_permission: 'research.confirm',
      adjudicator: 'audio-owner',
    });
    expect(report.diagnostics.map((entry) => entry.code)).toEqual(['fsm_guard_failed']);
    expect(report.diagnostics[0]?.next).toContain('bind support JUDGMENT');
  });
});

describe('entity definitions and researching stage guidance layering', () => {
  it('defines all nine entity types with exact schema fields and allowed relations', () => {
    const types = RESEARCH_ENTITY_DEFINITIONS.map((entry) => entry.type);
    expect(types).toEqual([
      'QUESTION',
      'DEF',
      'AXIOM',
      'HYP',
      'EXP',
      'OBS',
      'LEMMA',
      'CONC',
      'JUDGMENT',
    ]);
    for (const def of RESEARCH_ENTITY_DEFINITIONS) {
      expect(def.role.trim().length).toBeGreaterThan(10);
      expect(def.requiredProperties).toEqual(ENTITY_FIELD_SPECS[def.type].required);
      expect(def.optionalProperties).toEqual(ENTITY_FIELD_SPECS[def.type].optional);
    }
    const formatted = formatResearchEntityDefinitions();
    for (const type of ['DEF', 'AXIOM', 'LEMMA', 'OBS', 'HYP', 'EXP', 'CONC']) {
      expect(formatted).toContain(`${type}:`);
    }
    expect(formatted).toContain('FROM->any');
    expect(formatted).toContain('ASSUMES->AXIOM|DEF');
    expect(formatted).toContain('BY->EXP');
    expect(formatted).toContain('REFUTES->AXIOM|HYP');
  });

  it('keeps the researching stage prompt to a single behavioral sentence without per-type mapping', () => {
    expect(RESEARCH_STAGES).toContain('researching');
    const guidance = researchStageGuidance('researching');
    expect(guidance.stage).toBe('researching');
    expect(guidance.next).toContain('existing reasoning entities');
    expect(guidance.next).toContain('source and basis requirements');
    expect(guidance.next).toContain('free text or empty basis');
    expect(guidance.next).toContain('audit metadata');
    expect(guidance.next.match(/\./gu)).toHaveLength(1);
    for (const entityType of ['DEF', 'AXIOM', 'LEMMA', 'OBS', 'HYP', 'EXP', 'CONC', 'QUESTION', 'JUDGMENT']) {
      expect(guidance.next).not.toContain(entityType);
    }
  });
});

describe('research reverification blocker resolution', () => {
  const concId = '4e946e50-068a-4f76-a34a-a2a89c09e5e9';
  const anomalyId = '6b946e50-068a-4f76-a34a-a2a89c09e5e0';
  const reviewId = '7b946e50-068a-4f76-a34a-a2a89c09e5e1';
  const openHypId = '8b946e50-068a-4f76-a34a-a2a89c09e5e2';

  function baseNodes(): string[] {
    return [
      docHeader(),
      node('QUESTION', 'Audio question', [
        `:ID: ${DOMAIN_ID}`,
        `:DOMAIN_ID: ${DOMAIN_ID}`,
        ':QUESTION: Does disabling cross-frame attention increase WER?',
        `:METRIC_REF: ${DEF_ID}`,
        ':STOP_CONDITION: Reaches sample threshold.',
        ':VERSION: 1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('DEF', 'WER', [
        `:ID: ${DEF_ID}`,
        ':SOURCE: repo:asr-eval:docs/eval.org@2a0f4baa',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('AXIOM', 'Fixed corpus', [
        `:ID: ${AXIOM_ID}`,
        ':SOURCE: artifact:dataset@2026-12',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
    ];
  }

  it('ignores open hypotheses not referenced by any declared CONC closure root', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'tspec-research-blocker-open-'));
    try {
      mkdirSync(path.join(root, 'tspec', 'research'), { recursive: true });
      writeFileSync(
        path.join(root, 'tspec', 'research', 'domain.org'),
        [
          ...baseNodes(),
          node('HYP', 'Unreferenced open hypothesis', [
            `:ID: ${openHypId}`,
            ':STATE: researching',
            `:QUESTION: ${DOMAIN_ID}`,
            `:FROM: ${AXIOM_ID}`,
            ':SCOPE: synthetic-noisy-speech@2026-12',
            ':READERS: owner,research-agent',
          ]),
        ].join('\n\n'),
        'utf-8'
      );
      const blocker = resolveResearchReverificationBlocker({
        projectRoot: root,
        projectConfig: { schema: 'spec-driven-org', research: { enabled: true } },
      });
      expect(blocker).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('blocks on a refuted declared CONC support chain and clears once the closure is valid', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'tspec-research-blocker-refute-'));
    try {
      const researchDir = path.join(root, 'tspec', 'research');
      mkdirSync(researchDir, { recursive: true });
      const validDoc = [
        ...baseNodes(),
        node('HYP', 'Confirmed hypothesis', [
          `:ID: ${HYP_ID}`,
          ':STATE: confirmed',
          `:QUESTION: ${DOMAIN_ID}`,
          ':AUTHOR_ID: researcher@1',
          `:FROM: ${AXIOM_ID}`,
          `:BY: ${EXP_ID}`,
          ':SCOPE: synthetic-noisy-speech@2026-12',
          ':READERS: owner,research-agent',
        ]),
        node('EXP', 'Completed experiment', [
          `:ID: ${EXP_ID}`,
          ':STATE: completed',
          `:HYP: ${HYP_ID}`,
          ':AUTHOR_ID: researcher@1',
          ':SCOPE: synthetic-noisy-speech@2026-12',
          ':READERS: owner,research-agent',
        ]),
        node('CONC', 'Declared conclusion', [
          `:ID: ${concId}`,
          `:HYP: ${HYP_ID}`,
          `:FROM: ${EXP_ID}`,
          ':ANSWER_FOR: ' + DOMAIN_ID,
          ':ANSWER_KIND: accepted',
          ':AUTHOR_ID: researcher@1',
          ':SCOPE: synthetic-noisy-speech@2026-12',
          ':READERS: owner,research-agent',
        ]),
      ];
      const refutedDoc = [
        ...validDoc,
        node('OBS', 'Refuting anomaly', [
          `:ID: ${anomalyId}`,
          ':ATTR: anomaly',
          ':OBSERVED_AT: 2026-12-24T00:00:00Z',
          ':SOURCE: artifact:rerun@2026-12',
          ':AUTHOR_ID: auditor@1',
          `:REFUTES: ${HYP_ID}`,
          ':SCOPE: synthetic-noisy-speech@2026-12',
          ':READERS: owner,research-agent',
        ]),
        node('JUDGMENT', 'Independent anomaly review', [
          `:ID: ${reviewId}`,
          ':JUDGE_KIND: human',
          ':JUDGE_ID: owner@1',
          `:TARGET: ${anomalyId}`,
          `:REVIEW_OF: ${anomalyId}`,
          `:EVIDENCE: ${anomalyId}`,
          ':VERDICT: review_confirmed',
          ':SCOPE: synthetic-noisy-speech@2026-12',
          ':READERS: owner,research-agent',
        ]),
      ];

      writeFileSync(path.join(researchDir, 'domain.org'), refutedDoc.join('\n\n'), 'utf-8');
      const blocker = resolveResearchReverificationBlocker({
        projectRoot: root,
        projectConfig: { schema: 'spec-driven-org', research: { enabled: true } },
      });
      expect(blocker).toMatchObject({
        roots: [concId],
      });
      expect(blocker?.reasons).toContain('derived_needs_reverification');
      expect(blocker?.reasons).toContain('refuted_dependency');

      writeFileSync(path.join(researchDir, 'domain.org'), validDoc.join('\n\n'), 'utf-8');
      const cleared = resolveResearchReverificationBlocker({
        projectRoot: root,
        projectConfig: { schema: 'spec-driven-org', research: { enabled: true } },
      });
      expect(cleared).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
