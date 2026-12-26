import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runCLI } from '../helpers/run-cli.js';
import { RESEARCH_TYP_TODO_VALUE } from '../../src/core/research/org-entity-model.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const AXIOM_ID = 'afb9dd3f-8141-4b96-a24b-d59f4b1395ec';
const SECRET_AXIOM_ID = '9a000000-0000-4000-8000-000000000001';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const JUDGMENT_ID = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a7d';
const SCOPE = 'synthetic-noisy-speech@2026-12';

function record(type: string, title: string, properties: Record<string, string>): string {
  return [
    `** ${type} ${title}`,
    ':PROPERTIES:',
    ...Object.entries(properties).map(([key, value]) => `:${key}: ${value}`),
    ':END:',
  ].join('\n');
}

async function createProject(researchEnabled = true): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-research-query-'));
  await fs.mkdir(path.join(root, 'tspec', 'specs'), { recursive: true });
  await fs.mkdir(path.join(root, 'tspec', 'research'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'tspec', 'config.yaml'),
    researchEnabled
      ? 'schema: spec-driven-org\nresearch:\n  enabled: true\n'
      : 'schema: spec-driven-org\n'
  );
  await fs.writeFile(
    path.join(root, 'tspec', 'research', 'audio.org'),
    [
      `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
      `#+DOMAIN_ID: ${DOMAIN_ID}`,
      '#+DOMAIN_VERSION: audio-v1',
      '#+DOMAIN_SCOPE: audio-attention',
      '#+DOMAIN_READERS: owner,research-agent',
      '',
      record('QUESTION', 'Audio attention question', {
        ID: QUESTION_ID,
        DOMAIN_ID,
        QUESTION: 'Does disabling cross-frame attention increase WER?',
        METRIC_REF: 'wer',
        STOP_CONDITION: 'Support or refutation at the declared threshold.',
        VERSION: '1',
        SCOPE,
        READERS: 'owner,research-agent',
      }),
      record('AXIOM', 'Visible premise', {
        ID: AXIOM_ID,
        SOURCE: 'artifact:dataset-manifest@2026-12',
        SCOPE,
        READERS: 'owner,research-agent',
      }),
      record('AXIOM', 'Owner-only premise', {
        ID: SECRET_AXIOM_ID,
        SOURCE: 'artifact:secret-manifest@2026-12',
        SCOPE,
        READERS: 'owner',
      }),
      record('HYP', 'Attention increases WER', {
        ID: HYP_ID,
        STATE: 'researching',
        QUESTION: QUESTION_ID,
        AUTHOR_ID: 'research-agent@1',
        FROM: AXIOM_ID,
        SCOPE,
        READERS: 'owner,research-agent',
      }),
      record('EXP', 'Ablation experiment', {
        ID: EXP_ID,
        STATE: 'planned',
        HYP: HYP_ID,
        AUTHOR_ID: 'research-agent@1',
        SCOPE,
        READERS: 'owner,research-agent',
      }),
      record('JUDGMENT', 'Independent judgment', {
        ID: JUDGMENT_ID,
        JUDGE_KIND: 'human',
        JUDGE_ID: 'owner@1',
        TARGET: HYP_ID,
        EVIDENCE: EXP_ID,
        VERDICT: 'refute',
        SCOPE,
        READERS: 'owner,research-agent',
      }),
    ].join('\n\n'),
    'utf-8'
  );
  return root;
}

describe('research query CLI', () => {
  let root: string;

  beforeEach(async () => {
    root = await createProject(true);
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('returns minimal entity projections and expands explicit dimensions in JSON and text modes', async () => {
    const baseArgs = [
      'research',
      'query',
      '--domain',
      DOMAIN_ID,
      '--viewer',
      'research-agent',
      '--entity',
      HYP_ID,
    ];
    const minimal = await runCLI([...baseArgs, '--json'], { cwd: root });
    expect(minimal.exitCode, minimal.stderr).toBe(0);
    const minimalPayload = JSON.parse(minimal.stdout) as {
      entities: Array<Record<string, unknown>>;
      expansions: unknown[];
      diagnostics: unknown[];
    };
    expect(Object.keys(minimalPayload)).toEqual(['entities', 'expansions', 'diagnostics']);
    expect(minimalPayload.entities).toHaveLength(1);
    expect(Object.keys(minimalPayload.entities[0]!)).toEqual([
      'entity_uuid',
      'entity_type',
      'domain_id',
      'state',
      'scope',
      'validity',
    ]);
    expect(minimalPayload.entities[0]).toMatchObject({
      entity_uuid: HYP_ID,
      entity_type: 'HYP',
      domain_id: DOMAIN_ID,
      state: 'researching',
      scope: [SCOPE],
      validity: { status: 'valid', reasons: [] },
    });
    expect(minimalPayload.expansions).toEqual([]);
    expect(minimalPayload.diagnostics).toEqual([]);
    expect(minimal.stdout).not.toContain('Attention increases WER');

    const expanded = await runCLI(
      [...baseArgs, '--expand', 'basis', '--expand', 'verification', '--json'],
      { cwd: root }
    );
    expect(expanded.exitCode, expanded.stderr).toBe(0);
    const expandedPayload = JSON.parse(expanded.stdout) as {
      expansions: Array<{
        dimension: string;
        entity_uuid: string;
        relations: Array<{ relation_kind: string; target_uuid: string }>;
      }>;
    };
    expect(expandedPayload.expansions.map((item) => item.dimension)).toEqual([
      'basis',
      'verification',
    ]);
    expect(expandedPayload.expansions[0]!.relations).toEqual([
      expect.objectContaining({ relation_kind: 'QUESTION', target_uuid: QUESTION_ID }),
      expect.objectContaining({ relation_kind: 'FROM', target_uuid: AXIOM_ID }),
    ]);
    expect(
      expandedPayload.expansions[1]!.relations.map((relation) => relation.target_uuid).sort()
    ).toEqual([HYP_ID, EXP_ID].sort());

    const text = await runCLI([...baseArgs, '--expand', 'basis'], { cwd: root });
    expect(text.exitCode, text.stderr).toBe(0);
    expect(text.stdout).toContain(`entity ${HYP_ID} type=HYP domain=${DOMAIN_ID} state=researching`);
    expect(text.stdout).toContain(`expand basis entity=${HYP_ID} relations=2`);
    expect(text.stdout).not.toContain('Attention increases WER');
  });

  it('redacts unauthorized entities without leaking title or source and keeps entity_uuid on unmatched lookups', async () => {
    const result = await runCLI(
      [
        'research',
        'query',
        '--domain',
        DOMAIN_ID,
        '--viewer',
        'research-agent',
        '--entity',
        SECRET_AXIOM_ID,
        '--json',
      ],
      { cwd: root }
    );
    expect(result.exitCode, result.stderr).toBe(0);
    for (const secret of ['Owner-only premise', 'artifact:secret-manifest@2026-12']) {
      expect(result.stdout).not.toContain(secret);
    }
    const payload = JSON.parse(result.stdout) as {
      entities: unknown[];
      expansions: unknown[];
      diagnostics: Array<{ code: string; entity_uuid?: string }>;
    };
    expect(payload).toEqual({
      entities: [],
      expansions: [],
      diagnostics: [{ code: 'unknown_entity', entity_uuid: SECRET_AXIOM_ID }],
    });
  });

  it('rejects invalid domain, entity, and expand options through the structured parse-error contract', async () => {
    const cases = [
      {
        args: ['--domain', 'not-a-uuid'],
        message: '--domain must be a UUID',
      },
      {
        args: ['--domain', DOMAIN_ID, '--entity', 'not-a-uuid'],
        message: '--entity must be a UUID',
      },
      {
        args: ['--domain', DOMAIN_ID, '--expand', 'bogus'],
        message: '--expand must be one of:',
      },
    ];
    for (const testCase of cases) {
      const result = await runCLI(
        ['research', 'query', '--viewer', 'research-agent', ...testCase.args, '--json'],
        { cwd: root }
      );
      expect(result.exitCode, `${testCase.args.join(' ')}: ${result.stdout}${result.stderr}`).toBe(1);
      expect(result.stderr).toBe('');
      const payload = JSON.parse(result.stdout) as {
        status: Array<{ code: string; message: string; fix: string }>;
      };
      expect(payload.status).toHaveLength(1);
      expect(payload.status[0]).toMatchObject({
        code: 'invalid_argument',
        message: expect.stringContaining(testCase.message),
      });
    }
  });

  it('fails closed with structured research_disabled StoreError when research is not enabled', async () => {
    const disabledRoot = await createProject(false);
    try {
      const result = await runCLI(
        ['research', 'query', '--domain', DOMAIN_ID, '--viewer', 'research-agent', '--json'],
        { cwd: disabledRoot }
      );
      expect(result.exitCode).toBe(1);
      const payload = JSON.parse(result.stdout) as {
        entities: unknown[];
        expansions: unknown[];
        diagnostics: unknown[];
        status: Array<{ code: string; message: string }>;
      };
      expect(payload.entities).toEqual([]);
      expect(payload.expansions).toEqual([]);
      expect(payload.diagnostics).toEqual([]);
      expect(payload.status[0]).toMatchObject({ code: 'research_disabled' });
    } finally {
      await fs.rm(disabledRoot, { recursive: true, force: true });
    }
  });
});
