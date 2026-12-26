import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { runCLI } from '../helpers/run-cli.js';
import { cleanupTempPath } from '../helpers/temp-cleanup.js';
import { RESEARCH_TYP_TODO_VALUE } from '../../src/core/research/org-entity-model.js';
import { getSkillTemplates, generateSkillFiles } from '../../src/core/shared/skill-generation.js';
import { stableRelationUuid } from '../../src/core/research/query-guidance.js';

const RESEARCH_TERMS = ['QUESTION', 'HYP', 'EXP', 'Lean', 'QUESTION DEF AXIOM', 'reasoning chain'];
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const DEF_ID = '39f7a233-24dd-4d29-925f-936b3b74439f';
const AXIOM_ID = 'afb9dd3f-8141-4b96-a24b-d59f4b1395ec';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const DANGLING_ID = '00000000-0000-4000-8000-000000000000';

function researchDocument(): string {
  return [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: research-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,research-agent',
    '',
    '** QUESTION Does disabling cross-frame attention increase WER?',
    ':PROPERTIES:',
    `:ID: ${QUESTION_ID}`,
    `:DOMAIN_ID: ${DOMAIN_ID}`,
    ':QUESTION: Does disabling cross-frame attention increase WER?',
    `:METRIC_REF: ${DEF_ID}`,
    ':STOP_CONDITION: Support or refutation reaches the declared sample threshold.',
    ':VERSION: 1',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
    '',
    '** DEF Word error rate',
    ':PROPERTIES:',
    `:ID: ${DEF_ID}`,
    ':SOURCE: repo:asr-eval:docs/evaluation-spec.org@2a0f4baa',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
    '',
    '** AXIOM Fixed corpus',
    ':PROPERTIES:',
    `:ID: ${AXIOM_ID}`,
    ':SOURCE: artifact:dataset-manifest@2026-12',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
    '',
    '** HYP Removing cross-frame attention increases WER',
    ':PROPERTIES:',
    `:ID: ${HYP_ID}`,
    ':STATE: researching',
    `:QUESTION: ${QUESTION_ID}`,
    `:FROM: ${AXIOM_ID}`,
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
  ].join('\n');
}

interface Fixture {
  readonly root: string;
  readonly changeDir: string;
}

async function createFixture(options: {
  readonly researchEnabled: boolean;
  readonly researchRoot: boolean;
}): Promise<Fixture> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-org-isolation-'));
  fs.mkdirSync(path.join(root, 'tspec', 'specs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'tspec', 'changes', 'archive'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'tspec', 'config.yaml'),
    options.researchEnabled ? 'schema: spec-driven-org\nresearch:\n  enabled: true\n' : 'schema: spec-driven-org\n'
  );
  if (options.researchRoot) {
    fs.mkdirSync(path.join(root, 'tspec', 'research'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tspec', 'research', 'domain.org'), researchDocument(), 'utf-8');
  }
  const changeDir = path.join(root, 'tspec', 'changes', 'audio-project');
  fs.mkdirSync(changeDir, { recursive: true });
  fs.writeFileSync(
    path.join(changeDir, '.tspec.yaml'),
    'schema: spec-driven-org\nid: 33333333-3333-4333-8333-333333333333\nslug: audio-project\nstate: active\ncreated: 2026-12-26\n',
    'utf-8'
  );
  fs.writeFileSync(
    path.join(changeDir, 'proposal.org'),
    '#+TITLE: Proposal\n\n* Why\nAudio planning.\n\n* What Changes\nDescribe the audio change.\n',
    'utf-8'
  );
  return { root, changeDir };
}

function isolatedEnv(root: string): NodeJS.ProcessEnv {
  return {
    XDG_CONFIG_HOME: path.join(root, 'xdg-config'),
    XDG_DATA_HOME: path.join(root, 'xdg-data'),
  };
}

function expectNoResearchTerms(output: string): void {
  for (const term of RESEARCH_TERMS) {
    expect(output, `output must not contain ${term}`).not.toContain(term);
  }
}

describe('ordinary project Research isolation', () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) cleanupTempPath(root);
  });

  it('keeps status, next, and instructions free of Research text without research.enabled', async () => {
    const fixture = await createFixture({ researchEnabled: false, researchRoot: true });
    roots.push(fixture.root);
    const env = isolatedEnv(fixture.root);

    const status = await runCLI(['change', 'show', 'audio-project', '--json'], { cwd: fixture.root, env });
    expect(status.exitCode, status.stderr).toBe(0);
    expectNoResearchTerms(status.stdout);

    const instructions = await runCLI(
      ['instructions', 'proposal', '--change', 'audio-project', '--json'],
      { cwd: fixture.root, env }
    );
    expect(instructions.exitCode, instructions.stderr).toBe(0);
    expectNoResearchTerms(instructions.stdout);
    expect(instructions.stdout).not.toContain('research');

    const apply = await runCLI(['instructions', 'apply', '--change', 'audio-project', '--json'], {
      cwd: fixture.root,
      env,
    });
    expect(apply.exitCode, apply.stderr).toBe(0);
    expect(Object.keys(JSON.parse(apply.stdout)).sort()).toEqual(['description', 'key']);
    expectNoResearchTerms(apply.stdout);
    expect(apply.stdout).not.toContain('research');
  });

  it('keeps the Skill and schemas surfaces free of Research text', async () => {
    const fixture = await createFixture({ researchEnabled: false, researchRoot: false });
    roots.push(fixture.root);
    const env = isolatedEnv(fixture.root);

    const schemas = await runCLI(['schemas', '--json'], { cwd: fixture.root, env });
    expect(schemas.exitCode, schemas.stderr).toBe(0);
    expectNoResearchTerms(schemas.stdout);
    expect(schemas.stdout).not.toContain('research-org');

    for (const { template } of getSkillTemplates()) {
      expectNoResearchTerms(generateSkillFiles(template, 'TEST-BASELINE').get('SKILL.md')!);
    }
  });

  it('gates and emits Research guidance only when enabled', async () => {
    const fixture = await createFixture({ researchEnabled: true, researchRoot: true });
    roots.push(fixture.root);
    const env = isolatedEnv(fixture.root);

    const instructions = await runCLI(
      ['instructions', 'proposal', '--change', 'audio-project', '--json'],
      { cwd: fixture.root, env }
    );
    expect(instructions.exitCode, instructions.stderr).toBe(0);

    const detail = await runCLI(
      ['instructions', 'proposal', '--change', 'audio-project', '--detail', 'research', '--json'],
      { cwd: fixture.root, env }
    );
    expect(detail.exitCode, detail.stderr).toBe(0);
    expect(detail.stdout).toContain('researching');
    expect(detail.stdout).toContain('QUESTION');

    const apply = await runCLI(
      ['instructions', 'apply', '--change', 'audio-project', '--detail', 'research', '--json'],
      { cwd: fixture.root, env }
    );
    expect(apply.exitCode, apply.stderr).toBe(0);
    expect(JSON.parse(apply.stdout).detail.key).toBe('research');
  });

  it('returns research_root_missing when enabled without a declared root', async () => {
    const fixture = await createFixture({ researchEnabled: true, researchRoot: false });
    roots.push(fixture.root);
    const env = isolatedEnv(fixture.root);

    const detail = await runCLI(
      ['instructions', 'proposal', '--change', 'audio-project', '--detail', 'research', '--json'],
      { cwd: fixture.root, env }
    );
    expect(detail.exitCode, detail.stderr).toBe(0);
    expect(detail.stdout).toContain('research_root_missing');
    expect(fs.existsSync(path.join(fixture.root, 'tspec', 'research'))).toBe(false);
  });

  it('prints the actual reference code and gives no prose substitution for a dangling target', async () => {
    const fixture = await createFixture({ researchEnabled: true, researchRoot: true });
    roots.push(fixture.root);
    const env = isolatedEnv(fixture.root);
    fs.writeFileSync(
      path.join(fixture.root, 'tspec', 'research', 'domain.org'),
      researchDocument().replace(`:FROM: ${AXIOM_ID}`, `:FROM: ${DANGLING_ID}`),
      'utf-8'
    );

    const text = await runCLI(
      ['instructions', 'proposal', '--change', 'audio-project', '--detail', 'research'],
      { cwd: fixture.root, env }
    );
    expect(text.exitCode, text.stderr).toBe(0);
    expect(text.stdout).toContain('dangling_reference');
    expect(text.stdout).toContain(`"relation_uuid": "${stableRelationUuid(HYP_ID.toLowerCase(), 'FROM', DANGLING_ID)}"`);
    expect(text.stdout).toContain(`"target_uuid": "${DANGLING_ID}"`);
    expect(text.stdout).toContain('do not add prose as a substitute');
    expect(text.stdout).toContain(`replace the target UUID ${DANGLING_ID}`);
  });

  it('fails closed when an enabled Research root contains a malformed document', async () => {
    const fixture = await createFixture({ researchEnabled: true, researchRoot: true });
    roots.push(fixture.root);
    const env = isolatedEnv(fixture.root);
    fs.writeFileSync(path.join(fixture.root, 'tspec', 'research', 'broken.org'), '** HYP missing declaration\n', 'utf-8');

    const detail = await runCLI(
      ['instructions', 'proposal', '--change', 'audio-project', '--detail', 'research', '--json'],
      { cwd: fixture.root, env }
    );
    expect(detail.exitCode, `${detail.stdout}\n${detail.stderr}`).not.toBe(0);
    expect(`${detail.stdout}\n${detail.stderr}`).toContain('must declare #+TYP_TODO:');
  });

  it('emits complete entity definitions and reaches researching and planning stages from instructions', async () => {
    const fixture = await createFixture({ researchEnabled: true, researchRoot: true });
    roots.push(fixture.root);
    const env = isolatedEnv(fixture.root);

    const detail = await runCLI(
      ['instructions', 'proposal', '--change', 'audio-project', '--detail', 'research', '--json'],
      { cwd: fixture.root, env }
    );
    expect(detail.exitCode, detail.stderr).toBe(0);
    const payload = JSON.parse(detail.stdout) as {
      detail: {
        value: {
          stage: string;
          next: string;
          entityDefinitions: Array<{ type: string; role: string; requiredProperties: string[] }>;
        };
      };
    };
    expect(payload.detail.value.stage).toBe('researching');
    expect(payload.detail.value.next).toContain('existing reasoning entities');
    expect(payload.detail.value.next).not.toContain('OBS');
    expect(payload.detail.value.entityDefinitions.map((entry) => entry.type)).toEqual([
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

    const domainPath = path.join(fixture.root, 'tspec', 'research', 'domain.org');
    fs.writeFileSync(
      domainPath,
      researchDocument().replace(':STATE: researching', ':STATE: open'),
      'utf-8'
    );
    const planningDetail = await runCLI(
      ['instructions', 'proposal', '--change', 'audio-project', '--detail', 'research', '--json'],
      { cwd: fixture.root, env }
    );
    expect(planningDetail.exitCode, planningDetail.stderr).toBe(0);
    const planningPayload = JSON.parse(planningDetail.stdout) as {
      detail: { value: { stage: string; next: string } };
    };
    expect(planningPayload.detail.value.stage).toBe('planning');
    expect(planningPayload.detail.value.next).toContain('QUESTION');
  });

  it('prioritizes pending decisions over research reverification blockers and clears after reverification', async () => {
    const fixture = await createFixture({ researchEnabled: true, researchRoot: true });
    roots.push(fixture.root);
    const env = isolatedEnv(fixture.root);
    const expId = '902f945b-5180-4cf6-a52f-970c763f6f42';
    const concId = '4e946e50-068a-4f76-a34a-a2a89c09e5e9';
    const anomalyId = '6b946e50-068a-4f76-a34a-a2a89c09e5e0';
    const reviewId = '7b946e50-068a-4f76-a34a-a2a89c09e5e1';

    const validGraph = [
      researchDocument().replace(':STATE: researching', `:STATE: confirmed\n:AUTHOR_ID: researcher@1\n:BY: ${expId}`),
      [
        '** EXP Ablation experiment',
        ':PROPERTIES:',
        `:ID: ${expId}`,
        ':STATE: completed',
        `:HYP: ${HYP_ID}`,
        ':AUTHOR_ID: researcher@1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
        ':END:',
      ].join('\n'),
      [
        '** CONC Declared answer',
        ':PROPERTIES:',
        `:ID: ${concId}`,
        `:HYP: ${HYP_ID}`,
        `:FROM: ${expId}`,
        `:ANSWER_FOR: ${QUESTION_ID}`,
        ':ANSWER_KIND: accepted',
        ':AUTHOR_ID: researcher@1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
        ':END:',
      ].join('\n'),
    ].join('\n\n');
    const refutedGraph = [
      validGraph,
      [
        '** OBS Refuting anomaly',
        ':PROPERTIES:',
        `:ID: ${anomalyId}`,
        ':ATTR: anomaly',
        ':OBSERVED_AT: 2026-12-24T00:00:00Z',
        ':SOURCE: artifact:rerun@2026-12',
        ':AUTHOR_ID: auditor@1',
        `:REFUTES: ${HYP_ID}`,
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
        ':END:',
      ].join('\n'),
      [
        '** JUDGMENT Anomaly review',
        ':PROPERTIES:',
        `:ID: ${reviewId}`,
        ':JUDGE_KIND: human',
        ':JUDGE_ID: owner@1',
        `:TARGET: ${anomalyId}`,
        `:REVIEW_OF: ${anomalyId}`,
        `:EVIDENCE: ${anomalyId}`,
        ':VERDICT: review_confirmed',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
        ':END:',
      ].join('\n'),
    ].join('\n\n');

    const researchFile = path.join(fixture.root, 'tspec', 'research', 'domain.org');
    fs.writeFileSync(researchFile, refutedGraph, 'utf-8');

    const expectedHint = `tspec research diagnostics --viewer "<viewer>" --closure-root ${concId} --json`;
    let emittedNext = '';
    for (const args of [
      ['status', '--change', 'audio-project', '--json'],
      ['change', 'list', '--json'],
      ['instructions', 'apply', '--change', 'audio-project', '--json'],
      ['instructions', 'specs', '--change', 'audio-project', '--json'],
    ]) {
      const res = await runCLI(args, { cwd: fixture.root, env });
      expect(res.exitCode, `${args.join(' ')}: ${res.stderr}`).toBe(0);
      const parsed = JSON.parse(res.stdout) as {
        next?: string;
        nextSteps?: string[];
        blocked?: boolean;
        researchBlocker?: { roots: string[]; reasons: string[] };
        detailPath?: string;
      };
      expect(parsed.next, args.join(' ')).toContain(expectedHint);
      if (args[0] === 'instructions' && args[1] === 'specs') {
        expect(parsed.blocked).toBe(true);
        expect(parsed.researchBlocker?.roots).toEqual([concId]);
        expect(parsed.nextSteps).toEqual([parsed.next]);
        expect(parsed.detailPath).toBeUndefined();
        emittedNext = parsed.next!;
      }
    }

    const specsText = await runCLI(['instructions', 'specs', '--change', 'audio-project'], {
      cwd: fixture.root,
      env,
    });
    expect(specsText.exitCode, specsText.stderr).toBe(0);
    expect(specsText.stdout).toContain('<warning>');
    expect(specsText.stdout).toContain(`Next: Research support chain requires reverification for ${concId}`);

    for (const detailArgs of [
      ['instructions', 'specs', '--change', 'audio-project', '--detail', 'instruction', '--json'],
      ['instructions', 'specs', '--change', 'audio-project', '--detail', 'instruction'],
    ]) {
      const blockedDetail = await runCLI(detailArgs, { cwd: fixture.root, env });
      expect(blockedDetail.exitCode, `${detailArgs.join(' ')}: ${blockedDetail.stderr}`).toBe(0);
      if (detailArgs.includes('--json')) {
        const parsedDetail = JSON.parse(blockedDetail.stdout) as {
          blocked?: boolean;
          next?: string;
          detail?: unknown;
        };
        expect(parsedDetail.blocked).toBe(true);
        expect(parsedDetail.next).toContain(expectedHint);
        expect(parsedDetail.detail).toBeUndefined();
      } else {
        expect(blockedDetail.stdout).toContain('<warning>');
        expect(blockedDetail.stdout).toContain(expectedHint);
      }
      expect(blockedDetail.stdout).not.toContain('Org syntax only');
    }

    const commandMatch = /Run (tspec research diagnostics --viewer "<viewer>" --closure-root [0-9a-f-]+ --json)/u.exec(
      emittedNext
    );
    expect(commandMatch, emittedNext).not.toBeNull();
    const probeArgs = commandMatch![1]
      .replace(/^tspec\s+/u, '')
      .replace('"<viewer>"', 'research-agent')
      .split(' ');
    const probe = await runCLI(probeArgs, { cwd: fixture.root, env });
    expect(probe.exitCode, `${probe.stdout}\n${probe.stderr}`).toBe(0);
    const probePayload = JSON.parse(probe.stdout) as {
      closure: { closed: boolean; roots: Array<{ root_uuid: string; closed: boolean }> };
      diagnostics: Array<{ code: string }>;
    };
    expect(probePayload.closure.closed).toBe(false);
    expect(probePayload.closure.roots).toEqual(
      expect.arrayContaining([expect.objectContaining({ root_uuid: concId, closed: false })])
    );
    expect(probePayload.diagnostics.some((entry) => entry.code === 'unknown_entity')).toBe(false);

    const statusText = await runCLI(['status', '--change', 'audio-project'], { cwd: fixture.root, env });
    expect(statusText.exitCode, statusText.stderr).toBe(0);
    expect(statusText.stdout).toContain(`Next: Research support chain requires reverification for ${concId}`);

    const decisionsPath = path.join(fixture.changeDir, 'decisions.yaml');
    fs.writeFileSync(
      decisionsPath,
      [
        'format_version: 2',
        'pending:',
        '  id: 11111111-1111-4111-8111-111111111111',
        '  question: Pause for owner scope decision?',
        '  reason: Scope ambiguity',
        '  resume_state: Planning',
        '  decider: planner_or_coordinator',
        '  decider_status: auto_resolution_pending',
        '  options:',
        '    - slug: continue-scope',
        '      summary: Keep current scope',
        '  created_at: 2026-12-24T00:00:00Z',
        'history: []',
        '',
      ].join('\n'),
      'utf-8'
    );
    const pendingStatus = await runCLI(['status', '--change', 'audio-project', '--json'], { cwd: fixture.root, env });
    expect(pendingStatus.exitCode, pendingStatus.stderr).toBe(0);
    const pendingParsed = JSON.parse(pendingStatus.stdout) as { next?: string };
    expect(pendingParsed.next).toContain('tspec decide continue-scope');
    expect(pendingParsed.next).not.toContain('research diagnostics');

    fs.rmSync(decisionsPath);
    fs.writeFileSync(researchFile, validGraph, 'utf-8');
    const clearedStatus = await runCLI(['status', '--change', 'audio-project', '--json'], { cwd: fixture.root, env });
    expect(clearedStatus.exitCode, clearedStatus.stderr).toBe(0);
    const clearedParsed = JSON.parse(clearedStatus.stdout) as { next?: string };
    expect(clearedParsed.next).toContain('tspec instructions specs --change "audio-project" --json');
    expect(clearedParsed.next).not.toContain('reverification');
  });

  it('keeps body Org links read-only and non-gating while excluding legacy bridge fields from schema and Skill', async () => {
    const fixture = await createFixture({ researchEnabled: true, researchRoot: true });
    roots.push(fixture.root);
    const env = isolatedEnv(fixture.root);

    const specDir = path.join(fixture.changeDir, 'specs', 'audio');
    fs.mkdirSync(specDir, { recursive: true });
    fs.writeFileSync(
      path.join(specDir, 'spec.org'),
      '* ADDED Requirements\n** Requirement: AudioLink\n:PROPERTIES:\n:READERS: owner,research-agent\n:END:\nObservable contract.\n',
      'utf-8'
    );
    const tasksPath = path.join(fixture.changeDir, 'tasks.org');
    fs.writeFileSync(
      tasksPath,
      [
        '#+TITLE: Tasks',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '* TODO Review open hypothesis link',
        ':PROPERTIES:',
        ':ID: 22222222-2222-4222-8222-222222222222',
        ':END:',
        `Checks [[research:${DOMAIN_ID}:${HYP_ID}][open hypothesis]] and [[spec:audio-project:audio:AudioLink][spec link]].`,
        '',
      ].join('\n'),
      'utf-8'
    );
    const domainPath = path.join(fixture.root, 'tspec', 'research', 'domain.org');
    const beforeDomain = fs.readFileSync(domainPath, 'utf-8');
    const beforeTasks = fs.readFileSync(tasksPath, 'utf-8');

    const status = await runCLI(['status', '--change', 'audio-project', '--json'], { cwd: fixture.root, env });
    expect(status.exitCode, status.stderr).toBe(0);
    expect(JSON.parse(status.stdout).next).toContain('tspec instructions apply --change "audio-project" --json');

    const query = await runCLI(
      ['research', 'query', '--domain', DOMAIN_ID, '--viewer', 'research-agent', '--entity', HYP_ID, '--expand', 'linked', '--json'],
      { cwd: fixture.root, env }
    );
    expect(query.exitCode, query.stderr).toBe(0);
    expect(fs.readFileSync(domainPath, 'utf-8')).toBe(beforeDomain);
    expect(fs.readFileSync(tasksPath, 'utf-8')).toBe(beforeTasks);

    const schemaText = fs.readFileSync(path.join(process.cwd(), 'schemas', 'spec-driven-org', 'schema.yaml'), 'utf-8');
    const skillText = fs.readFileSync(path.join(process.cwd(), 'skills', 'tspec', 'SKILL.md'), 'utf-8');
    for (const legacyKey of ['SPEC_SCENARIOS', 'ACCEPTANCE_DEPENDS_ON', 'REASONING_REFS']) {
      expect(schemaText).not.toContain(legacyKey);
      expect(skillText).not.toContain(legacyKey);
    }
    expect(schemaText).toContain('read-only projections');
    expect(skillText).toContain('read-only projections');
    expect(skillText).toContain('Blocking states');
  });
});
