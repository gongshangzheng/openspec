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

    const axiomText = await runCLI(
      [
        'research',
        'query',
        '--domain',
        DOMAIN_ID,
        '--viewer',
        'research-agent',
        '--entity',
        AXIOM_ID,
      ],
      { cwd: root }
    );
    expect(axiomText.exitCode, axiomText.stderr).toBe(0);
    expect(axiomText.stdout).toContain('source=artifact:dataset-manifest@2026-12');
  });

  it('expands linked and tasks with anti-leakage redaction and full text parity', async () => {
    const linkedDomainFile = path.join(root, 'tspec', 'research', 'audio.org');
    const existing = await fs.readFile(linkedDomainFile, 'utf-8');
    await fs.writeFile(
      linkedDomainFile,
      existing +
        '\n\n' +
        record('CONC', 'Linked conclusion', {
          ID: '4e946e50-068a-4f76-a34a-a2a89c09e5e9',
          HYP: HYP_ID,
          AUTHOR_ID: 'research-agent@1',
          SCOPE,
          READERS: 'owner,research-agent',
        }) +
        `\nLinked to [[research:${DOMAIN_ID}:${AXIOM_ID}][visible premise]] and [[spec:demo:audio:VisibleReq][visible spec]] and [[research:${DOMAIN_ID}:${SECRET_AXIOM_ID}][hidden premise]].\n`,
      'utf-8'
    );
    const specDir = path.join(root, 'tspec', 'changes', 'demo', 'specs', 'audio');
    await fs.mkdir(specDir, { recursive: true });
    await fs.writeFile(
      path.join(specDir, 'spec.org'),
      [
        '* ADDED Requirements',
        '** Requirement: VisibleReq',
        ':PROPERTIES:',
        ':READERS: owner,research-agent',
        ':END:',
        'Visible spec requirement.',
        '',
      ].join('\n'),
      'utf-8'
    );
    await fs.writeFile(
      path.join(root, 'tspec', 'changes', 'demo', 'tasks.org'),
      [
        '#+TITLE: Tasks',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '* TODO Verify visible conclusion',
        ':PROPERTIES:',
        ':ID: task-visible',
        ':END:',
        `Checks [[research:${DOMAIN_ID}:4e946e50-068a-4f76-a34a-a2a89c09e5e9][conclusion]].`,
        '* TODO Secret task',
        ':PROPERTIES:',
        ':ID: task-secret',
        ':END:',
        `Checks [[research:${DOMAIN_ID}:${SECRET_AXIOM_ID}][hidden premise]].`,
        '',
      ].join('\n'),
      'utf-8'
    );

    const args = [
      'research',
      'query',
      '--domain',
      DOMAIN_ID,
      '--viewer',
      'research-agent',
      '--entity',
      '4e946e50-068a-4f76-a34a-a2a89c09e5e9',
      '--expand',
      'linked',
      '--expand',
      'tasks',
    ];
    const json = await runCLI([...args, '--json'], { cwd: root });
    expect(json.exitCode, json.stderr).toBe(0);
    expect(json.stdout).not.toContain(SECRET_AXIOM_ID);
    expect(json.stdout).not.toContain('task-secret');
    expect(json.stdout).not.toContain('hidden premise');
    const payload = JSON.parse(json.stdout) as {
      expansions: Array<{
        dimension: string;
        linked: Array<{ source_uuid: string; target: string; target_kind: string; target_uuid?: string; target_type?: string; valid: boolean }>;
        tasks: Array<{ task_id: string; entity_uuid: string; state: string }>;
      }>;
      diagnostics: Array<{ code: string; entity_uuid?: string }>;
    };
    expect(payload.expansions[0]!.linked).toEqual([
      {
        source_uuid: '4e946e50-068a-4f76-a34a-a2a89c09e5e9',
        target: `research:${DOMAIN_ID}:${AXIOM_ID}`,
        target_kind: 'research',
        target_uuid: AXIOM_ID,
        target_type: 'AXIOM',
        valid: true,
      },
      {
        source_uuid: '4e946e50-068a-4f76-a34a-a2a89c09e5e9',
        target: 'spec:demo:audio:VisibleReq',
        target_kind: 'spec',
        valid: true,
      },
    ]);
    expect(payload.expansions[1]!.tasks).toEqual([
      {
        task_id: 'task-visible',
        entity_uuid: '4e946e50-068a-4f76-a34a-a2a89c09e5e9',
        state: 'TODO',
      },
    ]);
    expect(payload.diagnostics).toEqual([
      { code: 'unknown_entity', entity_uuid: '4e946e50-068a-4f76-a34a-a2a89c09e5e9' },
    ]);

    const text = await runCLI(args, { cwd: root });
    expect(text.exitCode, text.stderr).toBe(0);
    expect(text.stdout).toContain(
      `linked research source_uuid=4e946e50-068a-4f76-a34a-a2a89c09e5e9 target=research:${DOMAIN_ID}:${AXIOM_ID} target_uuid=${AXIOM_ID} target_type=AXIOM valid=true`
    );
    expect(text.stdout).toContain(
      'linked spec source_uuid=4e946e50-068a-4f76-a34a-a2a89c09e5e9 target=spec:demo:audio:VisibleReq valid=true'
    );
    expect(text.stdout).toContain(
      'task task-visible entity_uuid=4e946e50-068a-4f76-a34a-a2a89c09e5e9 state=TODO'
    );
    expect(text.stdout).not.toContain(SECRET_AXIOM_ID);
    expect(text.stdout).not.toContain('task-secret');
  });

  it('resolves 4-segment spec links with scenario slugs and rejects missing scenario slugs', async () => {
    const concId = '6e946e50-068a-4f76-a34a-a2a89c09e5ec';
    const domainFile = path.join(root, 'tspec', 'research', 'audio.org');
    const existing = await fs.readFile(domainFile, 'utf-8');
    await fs.writeFile(
      domainFile,
      existing +
        '\n\n' +
        record('CONC', 'Scenario-linked conclusion', {
          ID: concId,
          HYP: HYP_ID,
          AUTHOR_ID: 'research-agent@1',
          SCOPE,
          READERS: 'owner,research-agent',
        }) +
        '\nLinks [[spec:demo:audio:VisibleReq:ValidScenario][valid scenario]] and [[spec:demo:audio:VisibleReq:MissingScenario][missing scenario]].\n',
      'utf-8'
    );
    const specDir = path.join(root, 'tspec', 'changes', 'demo', 'specs', 'audio');
    await fs.mkdir(specDir, { recursive: true });
    await fs.writeFile(
      path.join(specDir, 'spec.org'),
      [
        '* ADDED Requirements',
        '** Requirement: VisibleReq',
        ':PROPERTIES:',
        ':READERS: owner,research-agent',
        ':END:',
        'Visible spec requirement.',
        '*** Scenario: ValidScenario',
        '- *THEN* visible scenario resolves.',
        '',
      ].join('\n'),
      'utf-8'
    );

    const res = await runCLI(
      [
        'research',
        'query',
        '--domain',
        DOMAIN_ID,
        '--viewer',
        'research-agent',
        '--entity',
        concId,
        '--expand',
        'linked',
        '--json',
      ],
      { cwd: root }
    );
    expect(res.exitCode, res.stderr).toBe(0);
    const payload = JSON.parse(res.stdout) as {
      expansions: Array<{ linked: Array<{ target: string; target_kind: string; valid: boolean }> }>;
      diagnostics: Array<{ code: string; missing?: string }>;
    };
    expect(payload.expansions[0]!.linked).toEqual([
      {
        source_uuid: concId,
        target: 'spec:demo:audio:VisibleReq:ValidScenario',
        target_kind: 'spec',
        valid: true,
      },
    ]);
    expect(payload.diagnostics).toEqual([
      {
        code: 'linked_target_unresolved',
        entity_uuid: concId,
        missing: 'spec:demo:audio:VisibleReq:MissingScenario',
      },
    ]);
  });

  it('excludes child subtask links and mismatched domain UUIDs from task projections', async () => {
    const otherDomainId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    await fs.mkdir(path.join(root, 'tspec', 'changes', 'task-scope'), { recursive: true });
    await fs.writeFile(
      path.join(root, 'tspec', 'changes', 'task-scope', 'tasks.org'),
      [
        '#+TITLE: Tasks',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '* TODO Parent task',
        ':PROPERTIES:',
        ':ID: task-parent',
        ':END:',
        `Checks wrong domain [[research:${otherDomainId}:${HYP_ID}][other domain hyp]].`,
        '** TODO Child task',
        ':PROPERTIES:',
        ':ID: task-child',
        ':END:',
        `Checks [[research:${DOMAIN_ID}:${HYP_ID}][hyp]].`,
        '',
      ].join('\n'),
      'utf-8'
    );

    const res = await runCLI(
      [
        'research',
        'query',
        '--domain',
        DOMAIN_ID,
        '--viewer',
        'research-agent',
        '--entity',
        HYP_ID,
        '--expand',
        'tasks',
        '--json',
      ],
      { cwd: root }
    );
    expect(res.exitCode, res.stderr).toBe(0);
    const payload = JSON.parse(res.stdout) as {
      expansions: Array<{
        tasks: Array<{ task_id: string; entity_uuid: string; state: string }>;
      }>;
    };
    expect(payload.expansions[0]!.tasks).toEqual([
      {
        task_id: 'task-child',
        entity_uuid: HYP_ID,
        state: 'TODO',
      },
    ]);
  });

  it('enforces changes/ and specs/ containment separately when resolving spec links', async () => {
    const concChangesId = '4e946e50-068a-4f76-a34a-a2a89c09e5e9';
    const concSpecsId = '5e946e50-068a-4f76-a34a-a2a89c09e5ea';
    const domainFile = path.join(root, 'tspec', 'research', 'audio.org');
    const existing = await fs.readFile(domainFile, 'utf-8');
    await fs.writeFile(
      domainFile,
      existing +
        '\n\n' +
        record('CONC', 'Escape changes conclusion', {
          ID: concChangesId,
          HYP: HYP_ID,
          AUTHOR_ID: 'research-agent@1',
          SCOPE,
          READERS: 'owner,research-agent',
        }) +
        '\nLinks [[spec:../other/fake:audio:LeakReq][escape changes]].\n\n' +
        record('CONC', 'Escape specs conclusion', {
          ID: concSpecsId,
          HYP: HYP_ID,
          AUTHOR_ID: 'research-agent@1',
          SCOPE,
          READERS: 'owner,research-agent',
        }) +
        '\nLinks [[spec:demo:../changes/demo/specs/audio:VisibleReq][escape specs]].\n',
      'utf-8'
    );
    const outsideChangesSpec = path.join(root, 'tspec', 'other', 'fake', 'specs', 'audio');
    await fs.mkdir(outsideChangesSpec, { recursive: true });
    await fs.writeFile(
      path.join(outsideChangesSpec, 'spec.org'),
      [
        '* ADDED Requirements',
        '** Requirement: LeakReq',
        ':PROPERTIES:',
        ':READERS: owner,research-agent',
        ':END:',
        'Should not be reachable via changes traversal.',
        '',
      ].join('\n'),
      'utf-8'
    );
    const demoSpecDir = path.join(root, 'tspec', 'changes', 'demo', 'specs', 'audio');
    await fs.mkdir(demoSpecDir, { recursive: true });
    await fs.writeFile(
      path.join(demoSpecDir, 'spec.org'),
      [
        '* ADDED Requirements',
        '** Requirement: VisibleReq',
        ':PROPERTIES:',
        ':READERS: owner,research-agent',
        ':END:',
        'Should not be reachable via specs traversal.',
        '',
      ].join('\n'),
      'utf-8'
    );

    const escapeChanges = await runCLI(
      [
        'research',
        'query',
        '--domain',
        DOMAIN_ID,
        '--viewer',
        'research-agent',
        '--entity',
        concChangesId,
        '--expand',
        'linked',
        '--json',
      ],
      { cwd: root }
    );
    expect(escapeChanges.exitCode, escapeChanges.stderr).toBe(0);
    const changesPayload = JSON.parse(escapeChanges.stdout) as {
      expansions: Array<{ linked: unknown[] }>;
      diagnostics: Array<{ code: string; missing?: string }>;
    };
    expect(changesPayload.expansions[0]!.linked).toEqual([]);
    expect(changesPayload.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'linked_target_unresolved',
          missing: 'spec:../other/fake:audio:LeakReq',
        }),
      ])
    );

    const escapeSpecs = await runCLI(
      [
        'research',
        'query',
        '--domain',
        DOMAIN_ID,
        '--viewer',
        'research-agent',
        '--entity',
        concSpecsId,
        '--expand',
        'linked',
        '--json',
      ],
      { cwd: root }
    );
    expect(escapeSpecs.exitCode, escapeSpecs.stderr).toBe(0);
    const specsPayload = JSON.parse(escapeSpecs.stdout) as {
      expansions: Array<{ linked: unknown[] }>;
      diagnostics: Array<{ code: string; missing?: string }>;
    };
    expect(specsPayload.expansions[0]!.linked).toEqual([]);
    expect(specsPayload.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'linked_target_unresolved',
          missing: 'spec:demo:../changes/demo/specs/audio:VisibleReq',
        }),
      ])
    );
  });

  it('closes the domain-existence oracle with identical unknown_entity shape', async () => {
    const missingDomain = '22222222-2222-4222-8222-222222222222';
    const missingEntity = '33333333-3333-4333-8333-333333333333';
    const unknownDomainRes = await runCLI(
      ['research', 'query', '--domain', missingDomain, '--viewer', 'research-agent', '--entity', missingEntity, '--json'],
      { cwd: root }
    );
    const knownDomainRes = await runCLI(
      ['research', 'query', '--domain', DOMAIN_ID, '--viewer', 'research-agent', '--entity', missingEntity, '--json'],
      { cwd: root }
    );
    expect(unknownDomainRes.exitCode, unknownDomainRes.stderr).toBe(0);
    expect(knownDomainRes.exitCode, knownDomainRes.stderr).toBe(0);
    expect(JSON.parse(unknownDomainRes.stdout)).toEqual(JSON.parse(knownDomainRes.stdout));
    expect(JSON.parse(unknownDomainRes.stdout)).toEqual({
      entities: [],
      expansions: [],
      diagnostics: [{ code: 'unknown_entity', entity_uuid: missingEntity }],
    });
  });

  it('redacts parse failures from mixed-visibility files and reports research_root_missing', async () => {
    await fs.writeFile(
      path.join(root, 'tspec', 'research', 'mixed.org'),
      [
        `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
        `#+DOMAIN_ID: ${DOMAIN_ID}`,
        '#+DOMAIN_VERSION: audio-v1',
        '#+DOMAIN_SCOPE: audio-attention',
        '#+DOMAIN_READERS: owner,research-agent',
        record('AXIOM', 'Secret broken premise', {
          ID: '9b000000-0000-4000-8000-000000000001',
          SOURCE: 'artifact:secret@1',
          SCOPE,
          READERS: 'owner',
          BAD_KEY: 'leak-sentinel',
        }),
      ].join('\n'),
      'utf-8'
    );
    const parseFailure = await runCLI(
      ['research', 'query', '--domain', DOMAIN_ID, '--viewer', 'research-agent', '--json'],
      { cwd: root }
    );
    expect(parseFailure.exitCode).toBe(1);
    expect(parseFailure.stdout).not.toContain('mixed.org');
    expect(parseFailure.stdout).not.toContain('leak-sentinel');
    expect(parseFailure.stdout).not.toContain('Secret broken premise');
    const parsePayload = JSON.parse(parseFailure.stdout) as {
      status: Array<{ code: string; message: string }>;
    };
    expect(parsePayload.status[0]).toMatchObject({
      code: 'research_read_error',
      message: 'Research data is unreadable for the requested viewer.',
    });

    await fs.rm(path.join(root, 'tspec', 'research'), { recursive: true, force: true });
    const missingRoot = await runCLI(
      ['research', 'query', '--domain', DOMAIN_ID, '--viewer', 'research-agent', '--json'],
      { cwd: root }
    );
    expect(missingRoot.exitCode).toBe(1);
    const missingPayload = JSON.parse(missingRoot.stdout) as {
      status: Array<{ code: string }>;
    };
    expect(missingPayload.status[0]?.code).toBe('research_root_missing');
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
