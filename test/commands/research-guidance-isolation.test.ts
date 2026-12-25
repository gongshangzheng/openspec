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
  fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf-8');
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
    expect(JSON.parse(apply.stdout).details).not.toContain('research');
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
    expect(detail.stdout).toContain('planning');
    expect(detail.stdout).toContain('QUESTION');

    const apply = await runCLI(['instructions', 'apply', '--change', 'audio-project', '--json'], {
      cwd: fixture.root,
      env,
    });
    expect(apply.exitCode, apply.stderr).toBe(0);
    expect(JSON.parse(apply.stdout).details, `${apply.stdout}\n${apply.stderr}`).toContain('research');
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
});
