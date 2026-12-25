import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RESEARCH_TYP_TODO_VALUE } from '../../../src/core/research/org-entity-model.js';
import {
  parseReasoningDocument,
  validateReasoningGraph,
} from '../../../src/core/research/reasoning-records.js';
import {
  acquirePublicationLock,
  buildMergedResearchView,
  captureResearchBaseline,
  declaredResearchClosureRoots,
  discardUncommittedGeneration,
  evaluateResearchClosure,
  hashPublicationBaseline,
  PublicationError,
  publishResearchArchive,
  publishResearchGeneration,
  readActivePublication,
  readActivePublicationFile,
  recoverPublication,
  revalidateResearchArchive,
  listActiveResearchFiles,
  type PublicationArchiveMove,
  type PublicationErrorCode,
} from '../../../src/core/research/research-publication.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const DEF_ID = '39f7a233-24dd-4d29-925f-936b3b74439f';
const AXIOM_ID = 'afb9dd3f-8141-4b96-a24b-d59f4b1395ec';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const OBS_ID = '55bda36f-9988-4992-a1c8-48e6f0473ee3';
const CONC_ID = '4e946e50-068a-4f76-a34a-a2a89c09e5e9';
const JUDGMENT_ID = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a7d';
const GLOBAL_ENTITY_ID = 'a0a0a0a0-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LOCAL_ENTITY_ID = 'b0b0b0b0-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const HYP_FIXTURE_IDS = [
  HYP_ID,
  '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c96',
  '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c97',
] as const;
const EXP_FIXTURE_IDS = [
  EXP_ID,
  '902f945b-5180-4cf6-a52f-970c763f6f43',
  '902f945b-5180-4cf6-a52f-970c763f6f44',
] as const;
const CONC_FIXTURE_IDS = [
  CONC_ID,
  '4e946e50-068a-4f76-a34a-a2a89c09e5ea',
  '4e946e50-068a-4f76-a34a-a2a89c09e5eb',
] as const;

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'tspec-publication-'));
  tempDirs.push(root);
  return root;
}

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

function node(type: string, title: string, props: Record<string, string>): string {
  return [
    `** ${type} ${title}`,
    ':PROPERTIES:',
    ...Object.entries(props).map(([key, value]) => `:${key}: ${value}`),
    ':END:',
  ].join('\n');
}

interface ChainOptions {
  readonly hypothesisState: 'confirmed' | 'open' | 'researching';
  readonly experimentState: 'completed' | 'planned' | 'archived';
  readonly declareAnswer?: boolean;
  readonly includeUnrelatedOpenHypothesis?: boolean;
}

function chainDocument(options: ChainOptions, sourcePath: string): ReturnType<typeof parseReasoningDocument> {
  const declareAnswer = options.declareAnswer ?? true;
  const records = [
    node('QUESTION', 'Audio attention question', {
      ID: QUESTION_ID,
      DOMAIN_ID,
      QUESTION: 'Does disabling cross-frame attention increase WER?',
      METRIC_REF: DEF_ID,
      STOP_CONDITION: 'sample threshold reached',
      VERSION: '1',
      SCOPE: 'synthetic-noisy-speech@2026-12',
      READERS: 'owner,research-agent',
    }),
    node('DEF', 'Word error rate', {
      ID: DEF_ID,
      SOURCE: 'repo:asr-eval:docs/evaluation-spec.org@2a0f4baa7dd64ce916f0ba4bc85f0317810a7bd2',
      SCOPE: 'synthetic-noisy-speech@2026-12',
      READERS: 'owner,research-agent',
    }),
    node('AXIOM', 'Fixed corpus', {
      ID: AXIOM_ID,
      SOURCE: 'artifact:dataset-manifest@2026-12',
      SCOPE: 'synthetic-noisy-speech@2026-12',
      READERS: 'owner,research-agent',
    }),
    node('HYP', 'Attention increases WER', {
      ID: HYP_ID,
      STATE: options.hypothesisState,
      QUESTION: QUESTION_ID,
      AUTHOR_ID: 'research-agent@1',
      FROM: AXIOM_ID,
      BY: EXP_ID,
      ASSUMES: DEF_ID,
      SCOPE: 'synthetic-noisy-speech@2026-12',
      READERS: 'owner,research-agent',
    }),
    node('EXP', 'Ablation experiment', {
      ID: EXP_ID,
      STATE: options.experimentState,
      HYP: HYP_ID,
      AUTHOR_ID: 'research-agent@1',
      SCOPE: 'synthetic-noisy-speech@2026-12',
      READERS: 'owner,research-agent',
    }),
    node('CONC', 'Audio conclusion', {
      ID: CONC_ID,
      HYP: HYP_ID,
      FROM: EXP_ID,
      AUTHOR_ID: 'research-agent@1',
      ...(declareAnswer ? { ANSWER_KIND: 'accepted' } : {}),
      SCOPE: 'synthetic-noisy-speech@2026-12',
      READERS: 'owner,research-agent',
    }),
  ];
  if (options.includeUnrelatedOpenHypothesis === true) {
    records.push(
      node('HYP', 'Unrelated open hypothesis', {
        ID: HYP_FIXTURE_IDS[1],
        STATE: 'open',
        QUESTION: QUESTION_ID,
        AUTHOR_ID: 'research-agent@1',
        FROM: AXIOM_ID,
        SCOPE: 'synthetic-noisy-speech@2026-12',
        READERS: 'owner,research-agent',
      })
    );
  }
  return parseReasoningDocument([docHeader(), ...records].join('\n\n'), sourcePath);
}

function globalDocument(hypothesisId = HYP_ID): ReturnType<typeof parseReasoningDocument> {
  return parseReasoningDocument(
    [
      docHeader(),
      node('QUESTION', 'Global audio question', {
        ID: QUESTION_ID,
        DOMAIN_ID,
        QUESTION: 'Does disabling cross-frame attention increase WER?',
        METRIC_REF: DEF_ID,
        STOP_CONDITION: 'sample threshold reached',
        VERSION: '1',
        SCOPE: 'synthetic-noisy-speech@2026-12',
        READERS: 'owner,research-agent',
      }),
      node('AXIOM', 'Global fixed corpus', {
        ID: GLOBAL_ENTITY_ID,
        SOURCE: 'artifact:dataset-manifest@2026-12',
        SCOPE: 'synthetic-noisy-speech@2026-12',
        READERS: 'owner,research-agent',
      }),
      node('HYP', 'Global hypothesis', {
        ID: hypothesisId,
        STATE: 'confirmed',
        QUESTION: QUESTION_ID,
        AUTHOR_ID: 'research-agent@1',
        SCOPE: 'synthetic-noisy-speech@2026-12',
        READERS: 'owner,research-agent',
      }),
    ].join('\n\n'),
    'global.org'
  );
}

function localIncrement(): ReturnType<typeof parseReasoningDocument> {
  return parseReasoningDocument(
    [
      docHeader(),
      node('CONC', 'Local conclusion', {
        ID: LOCAL_ENTITY_ID,
        FROM: GLOBAL_ENTITY_ID,
        ANSWER_KIND: 'partial',
        SCOPE: 'synthetic-noisy-speech@2026-12',
        READERS: 'owner,research-agent',
      }),
    ].join('\n\n'),
    'local.org'
  );
}

function questionDocument(): ReturnType<typeof parseReasoningDocument> {
  return parseReasoningDocument(
    [
      docHeader(),
      node('QUESTION', 'Audio attention question', {
        ID: QUESTION_ID,
        DOMAIN_ID,
        QUESTION: 'Does disabling cross-frame attention increase WER?',
        METRIC_REF: DEF_ID,
        STOP_CONDITION: 'sample threshold reached',
        VERSION: '1',
        SCOPE: 'synthetic-noisy-speech@2026-12',
        READERS: 'owner,research-agent',
      }),
    ].join('\n\n'),
    'question.org'
  );
}

function refutationDocument(): ReturnType<typeof parseReasoningDocument> {
  return parseReasoningDocument(
    [
      docHeader(),
      node('QUESTION', 'Audio attention question', {
        ID: QUESTION_ID,
        DOMAIN_ID,
        QUESTION: 'Does disabling cross-frame attention increase WER?',
        METRIC_REF: DEF_ID,
        STOP_CONDITION: 'sample threshold reached',
        VERSION: '1',
        SCOPE: 'synthetic-noisy-speech@2026-12',
        READERS: 'owner,research-agent',
      }),
      node('DEF', 'Word error rate', {
        ID: DEF_ID,
        SOURCE: 'repo:asr-eval:docs/evaluation-spec.org@2a0f4baa7dd64ce916f0ba4bc85f0317810a7bd2',
        SCOPE: 'synthetic-noisy-speech@2026-12',
        READERS: 'owner,research-agent',
      }),
      node('HYP', 'Attention increases WER', {
        ID: HYP_ID,
        STATE: 'confirmed',
        QUESTION: QUESTION_ID,
        AUTHOR_ID: 'research-agent@1',
        SCOPE: 'synthetic-noisy-speech@2026-12',
        READERS: 'owner,research-agent',
      }),
      node('OBS', 'Unexpected clean result', {
        ID: OBS_ID,
        ATTR: 'anomaly',
        AUTHOR_ID: 'research-agent@1',
        SOURCE: 'artifact:rerun@2026-12',
        OBSERVED_AT: '2026-12-20T00:00:00Z',
        REFUTES: HYP_ID,
        SCOPE: 'synthetic-noisy-speech@2026-12',
        READERS: 'owner,research-agent',
      }),
      node('JUDGMENT', 'Independent anomaly review', {
        ID: JUDGMENT_ID,
        JUDGE_KIND: 'human',
        JUDGE_ID: 'owner',
        TARGET: OBS_ID,
        REVIEW_OF: OBS_ID,
        VERDICT: 'review_confirmed',
        EVIDENCE: DEF_ID,
        SCOPE: 'synthetic-noisy-speech@2026-12',
        READERS: 'owner,research-agent',
      }),
      node('CONC', 'Downstream conclusion', {
        ID: CONC_ID,
        HYP: HYP_ID,
        ANSWER_KIND: 'accepted',
        SCOPE: 'synthetic-noisy-speech@2026-12',
        READERS: 'owner,research-agent',
      }),
    ].join('\n\n'),
    'refuted.org'
  );
}

function writeResearchFixture(root: string, content: string): void {
  mkdirSync(join(root, 'research', 'audio'), { recursive: true });
  writeFileSync(join(root, 'research', 'audio', 'audio.org'), content, 'utf8');
}

function stagedFiles(): Array<{ path: string; content: string }> {
  return [
    { path: 'research/audio/audio.org', content: 'domain research placeholder v1' },
    { path: 'specs/audio/spec.org', content: 'audio spec v1' },
    { path: 'fsms/audio.mmd', content: 'stateDiagram-v2\n[*] --> open' },
  ];
}

function archiveMoveFixtures(root: string): PublicationArchiveMove[] {
  const source = join(root, 'changes', 'change-a');
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, 'tasks.org'), '* TODO pending\n', 'utf8');
  return [{ change: 'change-a', from: 'changes/change-a', to: 'changes/archive/change-a' }];
}

async function publishUnderLock(
  input: Omit<Parameters<typeof publishResearchGeneration>[0], 'lock_handle'>
): ReturnType<typeof publishResearchGeneration> {
  const lock = await acquirePublicationLock({ root: input.root });
  try {
    return await publishResearchGeneration({ ...input, lock_handle: lock });
  } finally {
    await lock.release();
  }
}

function expectPublicationError(fn: () => Promise<unknown>, code: PublicationErrorCode): Promise<void> {
  return fn().then(
    () => {
      expect.unreachable(`expected PublicationError(${code})`);
    },
    (error: unknown) => {
      expect(error).toBeInstanceOf(PublicationError);
      expect((error as PublicationError).code).toBe(code);
    }
  );
}

describe('cross-change merged view and archive revalidation', () => {
  it('hashes the baseline from path and content only, independent of discovery order', () => {
    const ordered = hashPublicationBaseline([
      { path: 'research/a/one.org', content: 'one' },
      { path: 'specs/a/spec.org', content: 'two' },
    ]);
    const reordered = hashPublicationBaseline([
      { path: 'specs/a/spec.org', content: 'two' },
      { path: 'research/a/one.org', content: 'one' },
    ]);
    const changed = hashPublicationBaseline([
      { path: 'research/a/one.org', content: 'one' },
      { path: 'specs/a/spec.org', content: 'three' },
    ]);
    expect(reordered).toBe(ordered);
    expect(changed).not.toBe(ordered);
  });

  it('resolves a local increment that references a global entity and rejects duplicate local UUIDs', () => {
    const merged = buildMergedResearchView({
      global_documents: [globalDocument()],
      local_documents: [localIncrement()],
    });

    expect(merged.valid).toBe(true);
    expect(merged.conflicts).toEqual([]);
    expect(merged.graph.entities.get(LOCAL_ENTITY_ID)?.properties.FROM).toBe(GLOBAL_ENTITY_ID);
    expect(merged.graph.relations).toContainEqual({ from: LOCAL_ENTITY_ID, to: GLOBAL_ENTITY_ID, kind: 'FROM' });

    const duplicatedLocal = parseReasoningDocument(
      [
        docHeader(),
        node('AXIOM', 'Duplicate global entity in local increment', {
          ID: GLOBAL_ENTITY_ID,
          SOURCE: 'artifact:dataset-manifest@2026-12',
          SCOPE: 'synthetic-noisy-speech@2026-12',
          READERS: 'owner,research-agent',
        }),
      ].join('\n\n'),
      'duplicate-local.org'
    );
    const conflict = buildMergedResearchView({
      global_documents: [globalDocument()],
      local_documents: [duplicatedLocal],
    });
    expect(conflict.valid).toBe(false);
    expect(conflict.conflicts).toEqual([{
      entity_uuid: GLOBAL_ENTITY_ID,
      global_path: 'global.org',
      local_path: 'duplicate-local.org',
    }]);
  });

  it('reports the locked baseline changing between two publishers and refuses the stale archive', async () => {
    const root = makeRoot();
    writeResearchFixture(root, 'baseline v1');
    const firstBaseline = await captureResearchBaseline(root);
    await publishUnderLock({
      root,
      generation: 'gen-one',
      files: stagedFiles(),
      now: new Date('2026-12-26T00:00:00Z'),
    });
    const changed = await captureResearchBaseline(root);
    expect(changed.hash).not.toBe(firstBaseline.hash);
    const merged = buildMergedResearchView({
      global_documents: [globalDocument()],
      local_documents: [chainDocument({ hypothesisState: 'confirmed', experimentState: 'completed' }, 'local.org')],
    });
    const stale = revalidateResearchArchive({
      lock_baseline_hash: firstBaseline.hash,
      current_baseline_hash: changed.hash,
      merged_view: merged,
      spec_fsm: { valid: true },
    });
    expect(stale.ok).toBe(false);
    expect(stale.diagnostics[0]?.code).toBe('baseline_changed');
    await expectPublicationError(
      () => publishResearchArchive({
        root,
        generation: 'gen-two',
        expected_baseline_hash: firstBaseline.hash,
        global_documents: [globalDocument()],
        local_documents: [chainDocument({ hypothesisState: 'confirmed', experimentState: 'completed' }, 'local.org')],
        spec_fsm: { valid: true },
        files: stagedFiles(),
      }),
      'baseline_changed'
    );
  });

  it('detects an out-of-band edit by recomputing the baseline hash before commit', async () => {
    const root = makeRoot();
    writeResearchFixture(root, 'baseline original');
    const baseline = await captureResearchBaseline(root);
    writeFileSync(join(root, 'research', 'audio', 'audio.org'), 'baseline edited outside the lock', 'utf8');
    await expectPublicationError(
      () => publishResearchArchive({
        root,
        generation: 'gen-edit',
        expected_baseline_hash: baseline.hash,
        global_documents: [questionDocument()],
        local_documents: [],
        spec_fsm: { valid: true },
        files: stagedFiles(),
      }),
      'baseline_changed'
    );
    expect(await readActivePublication(root)).toBeUndefined();
  });

  it('keeps conclusions in an untouched scope valid when a new observation supersedes only its own scope', () => {
    const scoped = parseReasoningDocument(
      [
        docHeader(),
        node('OBS', 'Lab A 8x H100', {
          ID: OBS_ID,
          ATTR: 'expected',
          SOURCE: 'repo:infra:inventory-a.yaml@rev1',
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          SCOPE: 'lab-a/h100-count',
          READERS: 'owner,research-agent',
        }),
        node('OBS', 'Lab B 8x H100', {
          ID: '55bda36f-9988-4992-a1c8-48e6f0473ee4',
          ATTR: 'expected',
          SOURCE: 'repo:infra:inventory-b.yaml@rev1',
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          SCOPE: 'lab-b/h100-count',
          READERS: 'owner,research-agent',
        }),
        node('OBS', 'Lab A 4x H100', {
          ID: '55bda36f-9988-4992-a1c8-48e6f0473ee5',
          ATTR: 'expected',
          SOURCE: 'repo:infra:inventory-a.yaml@rev2',
          OBSERVED_AT: '2026-12-05T09:00:00Z',
          SCOPE: 'lab-a/h100-count',
          READERS: 'owner,research-agent',
        }),
        node('CONC', 'Lab A capacity', {
          ID: CONC_FIXTURE_IDS[1]!,
          FROM: OBS_ID,
          SCOPE: 'lab-a/h100-count',
          READERS: 'owner,research-agent',
        }),
        node('CONC', 'Lab B capacity', {
          ID: CONC_FIXTURE_IDS[2]!,
          FROM: '55bda36f-9988-4992-a1c8-48e6f0473ee4',
          SCOPE: 'lab-b/h100-count',
          READERS: 'owner,research-agent',
        }),
      ].join('\n\n'),
      'scoped.org'
    );
    const merged = buildMergedResearchView({ global_documents: [scoped], local_documents: [] });
    expect(merged.graph.valid).toBe(true);
    expect(merged.graph.derivedStatuses.get(CONC_FIXTURE_IDS[1]!)?.status).toBe('needs_reverification');
    expect(merged.graph.derivedStatuses.get(CONC_FIXTURE_IDS[2]!)?.status).toBe('valid');
    expect(merged.refutation_impact.size).toBe(0);
  });
});

describe('research closure for declared conclusions', () => {
  it('closes a settled conclusion chain and ignores an unrelated open hypothesis', () => {
    const graph = validateReasoningGraph([
      chainDocument(
        { hypothesisState: 'confirmed', experimentState: 'completed', includeUnrelatedOpenHypothesis: true },
        'closed.org'
      ),
    ]);
    const rootIds = declaredResearchClosureRoots(graph);
    expect(rootIds).toEqual([CONC_ID]);
    const closure = evaluateResearchClosure({ graph, root_uuids: rootIds });
    expect(closure.closed).toBe(true);
    expect(closure.roots[0]?.visited).toEqual(
      expect.arrayContaining([CONC_ID, HYP_ID, EXP_ID, DEF_ID, AXIOM_ID])
    );
  });

  it('reports unsettled hypotheses and archived experiments as open closure reasons', () => {
    const openGraph = validateReasoningGraph([
      chainDocument({ hypothesisState: 'open', experimentState: 'planned' }, 'open.org'),
    ]);
    const openClosure = evaluateResearchClosure({
      graph: openGraph,
      root_uuids: declaredResearchClosureRoots(openGraph),
    });
    expect(openClosure.closed).toBe(false);
    expect(openClosure.reasons.map((reason) => reason.code).sort()).toEqual([
      'experiment_not_completed',
      'hypothesis_unsettled',
    ]);

    const archivedGraph = validateReasoningGraph([
      chainDocument({ hypothesisState: 'confirmed', experimentState: 'archived' }, 'archived.org'),
    ]);
    const archivedClosure = evaluateResearchClosure({
      graph: archivedGraph,
      root_uuids: declaredResearchClosureRoots(archivedGraph),
    });
    expect(archivedClosure.closed).toBe(false);
    expect(archivedClosure.reasons.map((reason) => reason.code)).toContain('experiment_archived');
  });

  it('propagates a confirmed refutation to dependent records without rewriting them', () => {
    const doc = refutationDocument();
    const merged = buildMergedResearchView({
      global_documents: [doc],
      local_documents: [],
    });
    expect(merged.graph.valid).toBe(true);
    expect(merged.refutation_impact.get(HYP_ID)).toMatchObject({ status: 'needs_reverification' });
    expect(merged.refutation_impact.get(CONC_ID)).toMatchObject({ status: 'needs_reverification' });
    const closure = evaluateResearchClosure({
      graph: merged.graph,
      root_uuids: declaredResearchClosureRoots(merged.graph),
    });
    expect(closure.closed).toBe(false);
    expect(closure.reasons.some((reason) => reason.code === 'refuted_dependency')).toBe(true);
    expect(doc.records.find((record) => record.uuid === HYP_ID)?.properties.STATE).toBe('confirmed');
  });
});

describe('atomic generation publication and recovery', () => {
  it('keeps readers on the old manifest while uncommitted staging is invisible and cleanable', async () => {
    const root = makeRoot();
    writeResearchFixture(root, 'baseline v1');
    const first = await publishUnderLock({
      root,
      generation: 'gen-one',
      files: stagedFiles(),
      now: new Date('2026-12-26T00:00:00Z'),
    });
    expect(first.move_failures).toEqual([]);
    expect(await readActivePublicationFile(root, 'specs/audio/spec.org')).toMatchObject({
      entry: { path: 'specs/audio/spec.org' },
      content: 'audio spec v1',
    });

    const stagingDir = join(root, 'publication', 'generations', 'gen-uncommitted');
    mkdirSync(join(stagingDir, 'specs', 'audio'), { recursive: true });
    writeFileSync(join(stagingDir, 'specs', 'audio', 'spec.org'), 'uncommitted spec', 'utf8');
    const stillOld = await readActivePublication(root);
    expect(stillOld?.manifest.generation).toBe('gen-one');
    expect(stillOld?.manifest.files.some((entry) => entry.path.includes('uncommitted'))).toBe(false);
    expect(await discardUncommittedGeneration(root, 'gen-uncommitted')).toBe(true);
    expect(await discardUncommittedGeneration(root, 'gen-one')).toBe(false);
    expect(await readActivePublicationFile(root, 'specs/audio/spec.org')).toMatchObject({
      content: 'audio spec v1',
    });

    const stagedRoot = makeRoot();
    writeResearchFixture(stagedRoot, 'baseline v1');
    const stagedDir = join(stagedRoot, 'publication', 'generations', 'gen-staged');
    mkdirSync(join(stagedDir, 'specs', 'audio'), { recursive: true });
    writeFileSync(join(stagedDir, 'specs', 'audio', 'spec.org'), 'staged spec', 'utf8');
    mkdirSync(join(stagedRoot, 'publication', 'journal'), { recursive: true });
    writeFileSync(
      join(stagedRoot, 'publication', 'journal', 'gen-staged.yaml'),
      [
        'version: research-publication-journal-v1',
        'generation: gen-staged',
        'status: staged',
        `manifest_sha256: ${'abcdef01'.repeat(8)}`,
        'created_at: 2026-12-26T00:00:00Z',
        'files: []',
        'moves: []',
        '',
      ].join('\n'),
      'utf8'
    );
    expect(await discardUncommittedGeneration(stagedRoot, 'gen-staged')).toBe(true);
    expect(await readActivePublication(stagedRoot)).toBeUndefined();
  });

  it('commits the new manifest before archive moves and completes pending moves by journal', async () => {
    const root = makeRoot();
    writeResearchFixture(root, 'baseline v1');
    await publishUnderLock({
      root,
      generation: 'gen-one',
      files: stagedFiles(),
    });
    mkdirSync(join(root, 'specs', 'audio'), { recursive: true });
    writeFileSync(join(root, 'specs', 'audio', 'edit.org'), 'edited outside the staging area', 'utf8');
    const moves = archiveMoveFixtures(root);
    mkdirSync(join(root, 'changes', 'archive', 'change-a'), { recursive: true });
    const second = await publishUnderLock({
      root,
      generation: 'gen-two',
      files: [
        { path: 'research/audio/audio.org', content: 'domain research placeholder v2' },
        ...stagedFiles().filter((file) => !file.path.startsWith('research/')),
      ],
      moves,
      now: new Date('2026-12-26T00:10:00Z'),
    });
    expect(second.move_failures.map((failure) => failure.change)).toEqual(['change-a']);

    const active = await readActivePublication(root);
    expect(active?.manifest.generation).toBe('gen-two');
    expect(await discardUncommittedGeneration(root, 'gen-two')).toBe(false);
    expect(await discardUncommittedGeneration(root, 'gen-one')).toBe(false);

    rmSync(join(root, 'changes', 'archive', 'change-a'), { recursive: true, force: true });
    const recovered = await recoverPublication(root);
    expect(recovered.status).toBe('moves_completed');
    expect(recovered.completed_moves).toEqual(['change-a']);
    expect(readFileSync(join(root, 'changes', 'archive', 'change-a', 'tasks.org'), 'utf8')).toBe('* TODO pending\n');
    const again = await recoverPublication(root);
    expect(again.status).toBe('moves_completed');
    expect(again.completed_moves).toEqual([]);
  });

  it('repairs a staged journal whose manifest is already the active generation', async () => {
    const root = makeRoot();
    writeResearchFixture(root, 'baseline v1');
    await publishUnderLock({
      root,
      generation: 'gen-repair',
      files: stagedFiles(),
      now: new Date('2026-12-26T00:20:00Z'),
    });
    const journalPath = join(root, 'publication', 'journal', 'gen-repair.yaml');
    const journalText = readFileSync(journalPath, 'utf8').replace('status: committed', 'status: staged');
    writeFileSync(journalPath, journalText, 'utf8');
    const manifestText = readFileSync(join(root, 'publication', 'current.yaml'), 'utf8');
    expect(manifestText).toContain('gen-repair');

    const recovered = await recoverPublication(root);
    expect(recovered.status).toBe('moves_completed');
    expect(recovered.completed_moves).toEqual([]);
    expect(readFileSync(journalPath, 'utf8')).toContain('status: committed');
  });

  it('reports journal and generation evidence problems without retrying blindly', async () => {
    const root = makeRoot();
    writeResearchFixture(root, 'baseline v1');
    await publishUnderLock({ root, generation: 'gen-two', files: stagedFiles() });
    const manifestPath = join(root, 'publication', 'current.yaml');
    const journalOne = join(root, 'publication', 'journal', 'gen-two.yaml');
    const relocatedJournal = join(root, 'publication', 'journal', 'gen-two-relocated.yaml');
    const relocatedJournalText = readFileSync(journalOne, 'utf8').replace(
      'generation: gen-two',
      'generation: gen-two-relocated'
    );
    writeFileSync(relocatedJournal, relocatedJournalText, 'utf8');
    expect(relocatedJournalText).toContain('gen-two-relocated');
    writeFileSync(
      manifestPath,
      readFileSync(manifestPath, 'utf8').replace(
        'journal: publication/journal/gen-two.yaml',
        'journal: publication/journal/gen-two-relocated.yaml'
      ),
      'utf8'
    );
    expect((await recoverPublication(root)).status).toBe('journal_generation_mismatch');

    const tamperedJournal = join(root, 'publication', 'journal', 'gen-two-tampered.yaml');
    writeFileSync(
      tamperedJournal,
      readFileSync(journalOne, 'utf8').replace(
        /manifest_sha256: [0-9a-f]{64}/u,
        `manifest_sha256: ${'abcdef01'.repeat(8)}`
      ),
      'utf8'
    );
    await publishUnderLock({ root, generation: 'gen-three', files: stagedFiles() });
    writeFileSync(
      manifestPath,
      readFileSync(manifestPath, 'utf8').replace(
        'journal: publication/journal/gen-three.yaml',
        'journal: publication/journal/gen-two-tampered.yaml'
      ).replace('generation: gen-three', 'generation: gen-two'),
      'utf8'
    );
    expect((await recoverPublication(root)).status).toBe('journal_manifest_mismatch');
  });

  it('reports a generation whose published file cannot be verified', async () => {
    const root = makeRoot();
    writeResearchFixture(root, 'baseline v1');
    await publishUnderLock({ root, generation: 'gen-one', files: stagedFiles() });
    rmSync(join(root, 'publication', 'generations', 'gen-one', 'research', 'audio', 'audio.org'));
    const recovered = await recoverPublication(root);
    expect(recovered.status).toBe('generation_incomplete');
    expect(recovered.failures[0]?.error).toContain('generation file research/audio/audio.org is missing');
  });

  it('rejects tampered generation files and unknown paths', async () => {
    const root = makeRoot();
    writeResearchFixture(root, 'baseline v1');
    await publishUnderLock({ root, generation: 'gen-one', files: stagedFiles() });
    writeFileSync(join(root, 'publication', 'generations', 'gen-one', 'specs', 'audio', 'spec.org'), 'tampered', 'utf8');
    await expectPublicationError(() => readActivePublicationFile(root, 'specs/audio/spec.org'), 'file_hash_mismatch');
    await expectPublicationError(() => readActivePublicationFile(root, 'specs/audio/missing.org'), 'file_not_in_generation');
  });

  it('rejects a second publication of an existing generation id', async () => {
    const root = makeRoot();
    writeResearchFixture(root, 'baseline v1');
    await publishUnderLock({ root, generation: 'gen-one', files: stagedFiles() });
    await expectPublicationError(
      () => publishResearchGeneration({ root, generation: 'gen-one', files: stagedFiles() }),
      'lock_not_held'
    );
    const lock = await acquirePublicationLock({ root });
    try {
      await expectPublicationError(
        () => publishResearchGeneration({
          root,
          generation: 'gen-one',
          files: stagedFiles(),
          lock_handle: lock,
        }),
        'generation_exists'
      );
    } finally {
      await lock.release();
    }
  });

  it('serves research records only from the active generation snapshot', async () => {
    const root = makeRoot();
    writeResearchFixture(root, 'unpublished working copy');
    const published = chainDocument(
      { hypothesisState: 'confirmed', experimentState: 'completed' },
      'research/audio/audio.org'
    );
    const result = await publishResearchArchive({
      root,
      generation: 'gen-research',
      expected_baseline_hash: (await captureResearchBaseline(root)).hash,
      global_documents: [published],
      local_documents: [],
      spec_fsm: { valid: true },
      files: [
        {
          path: 'research/audio/audio.org',
          content: [
            docHeader(),
            node('QUESTION', 'Audio attention question', {
              ID: QUESTION_ID,
              DOMAIN_ID,
              QUESTION: 'Does disabling cross-frame attention increase WER?',
              METRIC_REF: DEF_ID,
              STOP_CONDITION: 'sample threshold reached',
              VERSION: '1',
              SCOPE: 'synthetic-noisy-speech@2026-12',
              READERS: 'owner,research-agent',
            }),
          ].join('\n\n'),
        },
      ],
    });
    expect(result.committed).toBe(true);
    const records = await listActiveResearchFiles(root);
    expect(records).toHaveLength(1);
    expect(records[0]?.entry.path).toBe('research/audio/audio.org');
    expect(records[0]?.content).not.toContain('unpublished working copy');
  });
});

describe('publication lock evidence and stale recovery', () => {
  it('reports a busy lock when another holder owns it', async () => {
    const root = makeRoot();
    const lock = await acquirePublicationLock({ root });
    try {
      await expectPublicationError(
        () => acquirePublicationLock({ root, timeout_ms: 1 }),
        'lock_busy'
      );
    } finally {
      await lock.release();
    }
  });

  it('reclaims a lock only after evidence that the holder exited', async () => {
    const root = makeRoot();
    const lockPath = join(root, 'publication', '.lock');
    mkdirSync(join(root, 'publication'), { recursive: true });
    writeFileSync(
      lockPath,
      JSON.stringify({
        token: 'dead-owner-token',
        pid: 999999,
        hostname: hostname(),
        createdAt: '2026-12-26T00:00:00Z',
      }),
      'utf8'
    );
    const lock = await acquirePublicationLock({ root, timeout_ms: 1, is_process_alive: () => false });
    expect(await readActivePublication(root)).toBeUndefined();
    await lock.release();
    expect(() => readFileSync(lockPath)).toThrow();
  });

  it('fails closed when the holder is on another host unless the operator confirms the token', async () => {
    const root = makeRoot();
    const lockPath = join(root, 'publication', '.lock');
    mkdirSync(join(root, 'publication'), { recursive: true });
    writeFileSync(
      lockPath,
      JSON.stringify({
        token: 'remote-owner-token',
        pid: 4242,
        hostname: 'remote-builder',
        createdAt: '2026-12-26T00:00:00Z',
      }),
      'utf8'
    );
    await expectPublicationError(
      () => acquirePublicationLock({ root, timeout_ms: 1 }),
      'lock_owner_unverifiable'
    );
    const lock = await acquirePublicationLock({
      root,
      timeout_ms: 1,
      operator_confirmed_stale_token: 'remote-owner-token',
    });
    await lock.release();
    expect(() => readFileSync(lockPath)).toThrow();
  });
});
