import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runCLI } from '../helpers/run-cli.js';
import { RESEARCH_TYP_TODO_VALUE } from '../../src/core/research/org-entity-model.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const AXIOM_ID = 'afb9dd3f-8141-4b96-a24b-d59f4b1395ec';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const DANGLING_HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c95';
const SECRET_AXIOM_ID = '9a000000-0000-4000-8000-000000000001';
const AXIOM_EVENT_ID = 'b0000001-0000-4000-8000-000000000000';
const SECRET_EVENT_ID = 'b0000002-0000-4000-8000-000000000000';
const SCOPE = 'lab-a/env/exp-4028';
const MISSING_ID = 'afb9dd3f-8141-4b96-a24b-d59f4b1395ed';

function record(type: string, title: string, properties: Record<string, string>): string {
  return [
    `** ${type} ${title}`,
    ':PROPERTIES:',
    ...Object.entries(properties).map(([key, value]) => `:${key}: ${value}`),
    ':END:',
  ].join('\n');
}

async function createProject(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-research-diagnostics-'));
  await fs.mkdir(path.join(root, 'tspec', 'specs'), { recursive: true });
  await fs.mkdir(path.join(root, 'tspec', 'research'), { recursive: true });
  await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\nresearch:\n  enabled: true\n');
  await fs.writeFile(
    path.join(root, 'tspec', 'research', 'domain.org'),
    [
      `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
      `#+DOMAIN_ID: ${DOMAIN_ID}`,
      '#+DOMAIN_VERSION: research-v1',
      `#+DOMAIN_SCOPE: ${SCOPE}`,
      '#+DOMAIN_READERS: owner,research-agent',
      '',
      record('AXIOM', 'Visible premise', {
        ID: AXIOM_ID,
        SOURCE: 'artifact:dataset-manifest@2026-12',
        SCOPE,
        READERS: 'owner,research-agent',
      }),
      record('QUESTION', 'Visible research question', {
        ID: HYP_ID,
        DOMAIN_ID,
        QUESTION: 'Does the premise hold in the declared scope?',
        METRIC_REF: AXIOM_ID,
        STOP_CONDITION: 'Support or refutation reaches the declared threshold.',
        VERSION: '1',
        SCOPE,
        READERS: 'owner,research-agent',
      }),
      record('AXIOM', 'Owner-only premise', {
        ID: SECRET_AXIOM_ID,
        SOURCE: 'artifact:secret-manifest@2026-12',
        SCOPE,
        READERS: 'owner',
      }),
    ].join('\n\n'),
    'utf-8'
  );
  await fs.writeFile(
    path.join(root, 'tspec', 'research', 'domain.events.org'),
    [
      '* Create visible axiom',
      ':PROPERTIES:',
      `:ID: ${AXIOM_EVENT_ID}`,
      `:ENTITY: ${AXIOM_ID}`,
      ':REVISION: 1',
      ':EVENT: record_created',
      ':END:',
      '* Create hidden axiom',
      ':PROPERTIES:',
      `:ID: ${SECRET_EVENT_ID}`,
      `:ENTITY: ${SECRET_AXIOM_ID}`,
      ':REVISION: 1',
      ':EVENT: record_created',
      ':END:',
    ].join('\n\n'),
    'utf-8'
  );
  return root;
}

describe('research diagnostics CLI', () => {
  let root: string;

  beforeEach(async () => {
    root = await createProject();
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('queries a visible closure and event identity in human and JSON modes', async () => {
    const args = ['research', 'diagnostics', '--viewer', 'research-agent', '--entity', AXIOM_ID, '--closure-root', AXIOM_ID];
    const json = await runCLI([...args, '--json'], { cwd: root });
    expect(json.exitCode, json.stderr).toBe(0);
    const payload = JSON.parse(json.stdout) as {
      structure: { valid: boolean };
      closure: { closed: boolean; roots: Array<{ root_uuid: string }> };
      entities: Array<{
        entity_uuid: string;
        created_event_uuid?: string;
        latest_event_uuid?: string;
        latest_revision?: number;
      }>;
      diagnostics: unknown[];
    };
    expect(Object.keys(payload)).toEqual(['structure', 'closure', 'invalidation', 'entities', 'scopes', 'diagnostics']);
    expect(payload.structure.valid).toBe(true);
    expect(payload.closure.closed).toBe(true);
    expect(payload.entities).toHaveLength(1);
    expect(payload.entities[0]).toMatchObject({
      entity_uuid: AXIOM_ID,
      created_event_uuid: AXIOM_EVENT_ID,
      latest_event_uuid: AXIOM_EVENT_ID,
      latest_revision: 1,
    });
    expect(payload.diagnostics).toEqual([]);

    const text = await runCLI(args, { cwd: root });
    expect(text.exitCode, text.stderr).toBe(0);
    expect(text.stdout).toContain(`entity ${AXIOM_ID}`);
    expect(text.stdout).toContain(`created=${AXIOM_EVENT_ID}`);
    expect(text.stdout).toContain('closure closed=true');
  });

  it('keeps hidden entities, events, and closure roots out of JSON and human output', async () => {
    const json = await runCLI(
      [
        'research', 'diagnostics', '--viewer', 'research-agent', '--entity', SECRET_AXIOM_ID,
        '--closure-root', SECRET_AXIOM_ID, '--event', SECRET_EVENT_ID, '--json',
      ],
      { cwd: root }
    );
    expect(json.exitCode, json.stderr).toBe(0);
    const output = json.stdout;
    for (const secret of [SECRET_AXIOM_ID, SECRET_EVENT_ID, 'Owner-only premise', 'artifact:secret-manifest@2026-12']) {
      expect(output).not.toContain(secret);
    }
    const payload = JSON.parse(output) as {
      closure: { roots: unknown[]; closed: boolean };
      entities: unknown[];
      diagnostics: Array<{ code: string; event_uuid?: string }>;
    };
    expect(payload.closure.closed).toBe(false);
    expect(payload.closure.roots).toEqual([]);
    expect(payload.entities).toEqual([]);
    expect(payload.diagnostics).toEqual([{ code: 'unknown_entity' }]);

    const hiddenEvent = await runCLI(
      ['research', 'diagnostics', '--viewer', 'research-agent', '--event', SECRET_EVENT_ID, '--json'],
      { cwd: root }
    );
    expect(hiddenEvent.exitCode, hiddenEvent.stderr).toBe(0);
    expect(hiddenEvent.stdout).not.toContain(SECRET_EVENT_ID);
    expect(JSON.parse(hiddenEvent.stdout).diagnostics).toEqual([{ code: 'unknown_event' }]);

    const text = await runCLI(
      ['research', 'diagnostics', '--viewer', 'research-agent', '--closure-root', SECRET_AXIOM_ID],
      { cwd: root }
    );
    expect(text.exitCode, text.stderr).toBe(0);
    expect(text.stdout).not.toContain(SECRET_AXIOM_ID);
    expect(text.stdout).toContain('closure closed=false');
  });

  it('rejects invalid UUID operands through the structured parse-error contract', async () => {
    const cases = [
      { args: ['--entity', 'not-a-uuid'], raw: 'not-a-uuid' },
      { args: ['--event', 'NOT-A-UUID'], raw: 'NOT-A-UUID' },
      { args: ['--closure-root', 'not-a-uuid'], raw: 'not-a-uuid' },
    ] as const;
    for (const { args, raw } of cases) {
      const result = await runCLI(
        ['research', 'diagnostics', '--viewer', 'research-agent', ...args, '--json'],
        { cwd: root }
      );
      expect(result.exitCode, `${args[0]}: ${result.stdout}${result.stderr}`).toBe(1);
      expect(result.stderr, args.join(' ')).toBe('');
      const payload = JSON.parse(result.stdout) as { status: Array<{ code: string; message: string; fix: string }> };
      expect(payload.status).toHaveLength(1);
      expect(payload.status[0]).toMatchObject({
        code: 'invalid_argument',
        message: expect.stringContaining(`--${args[0]!.slice(2)} must be a UUID`),
        fix: 'Run `tspec <command> --help` and use a valid option value.',
      });
      expect(result.stdout).not.toContain(AXIOM_EVENT_ID);
    }
  });

  it('reports a dangling visible reference without treating the entity as valid', async () => {
    const domainFile = path.join(root, 'tspec', 'research', 'domain.org');
    const current = await fs.readFile(domainFile, 'utf-8');
    await fs.writeFile(domainFile, [
      current,
      '',
      record('HYP', 'Dangling hypothesis', {
        ID: DANGLING_HYP_ID,
        STATE: 'researching',
        QUESTION: HYP_ID,
        FROM: MISSING_ID,
        SCOPE,
        READERS: 'owner,research-agent',
      }),
    ].join('\n'));
    const json = await runCLI(
      ['research', 'diagnostics', '--viewer', 'research-agent', '--entity', DANGLING_HYP_ID, '--json'],
      { cwd: root }
    );
    expect(json.exitCode, json.stderr).toBe(0);
    const payload = JSON.parse(json.stdout) as {
      structure: { valid: boolean };
      entities: Array<{ derived_status: string; diagnostics: Array<{ code: string; entity_uuid: string }> }>;
      invalidation: unknown[];
    };
    expect(payload.structure.valid).toBe(false);
    expect(payload.entities).toHaveLength(1);
    expect(payload.entities[0]).toMatchObject({
      entity_uuid: DANGLING_HYP_ID,
      derived_status: 'invalid',
    });
    expect(payload.entities[0]?.diagnostics).toEqual([
      { code: 'dangling_reference', entity_uuid: DANGLING_HYP_ID, path: [] },
    ]);
    expect(payload.invalidation).toEqual([]);
  });

  it('fails closed in an ordinary project before reading Research', async () => {
    await fs.rm(path.join(root, 'tspec', 'config.yaml'));
    await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
    const json = await runCLI(['research', 'diagnostics', '--viewer', 'research-agent', '--json'], { cwd: root });
    expect(json.exitCode).toBe(1);
    expect(json.stderr).toBe('');
    const payload = JSON.parse(json.stdout) as {
      structure: { valid: boolean };
      closure: { closed: boolean };
      status: Array<{ code: string; message: string; fix: string }>;
    };
    expect(payload.structure).toEqual({ valid: false, diagnostics: [] });
    expect(payload.closure).toEqual({ closed: false, roots: [], reasons: [] });
    expect(payload.status[0]).toMatchObject({
      code: 'research_disabled',
      message: 'enable Research by setting research.enabled: true in tspec/config.yaml',
      fix: 'enable Research by setting research.enabled: true in tspec/config.yaml',
    });
  });

  it('reports a declared but absent Research root with its structured fix', async () => {
    await fs.rm(path.join(root, 'tspec', 'research'), { recursive: true, force: true });
    const json = await runCLI(['research', 'diagnostics', '--viewer', 'research-agent', '--json'], { cwd: root });
    expect(json.exitCode).toBe(1);
    expect(json.stderr).toBe('');
    const payload = JSON.parse(json.stdout) as { status: Array<{ code: string; fix: string }> };
    expect(payload.status[0]?.code).toBe('research_root_missing');
    expect(payload.status[0]?.fix).toContain('create the declared Research root at');
  });

  it('does not expose parse diagnostics from hidden entity or event files', async () => {
    const viewer = 'research-agent';
    const hiddenEntityFile = path.join(root, 'tspec', 'research', 'hidden-domain.org');
    await fs.writeFile(hiddenEntityFile, [
      `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
      `#+DOMAIN_ID: 2e0a6d51-6f31-4d78-942f-068cf9ad08f1`,
      '#+DOMAIN_VERSION: hidden-v1',
      '#+DOMAIN_SCOPE: hidden-domain',
      '#+DOMAIN_READERS: owner',
      '',
      record('AXIOM', 'Malformed hidden record', { ID: 'not-a-uuid' }),
    ].join('\n'));
    const entityFailure = await runCLI(
      ['research', 'diagnostics', '--viewer', viewer, '--json'],
      { cwd: root }
    );
    expect(entityFailure.exitCode).toBe(1);
    expect(entityFailure.stderr).toBe('');
    const entityPayload = JSON.parse(entityFailure.stdout) as { status: Array<{ code: string; message: string; fix: string }> };
    expect(entityPayload.status[0]).toMatchObject({
      code: 'research_read_error',
      message: 'Research data is unreadable for the requested viewer.',
      fix: 'Use a viewer authorized for the affected Research domain or repair the Research records.',
    });
    expect(entityFailure.stdout).not.toContain('hidden-domain.org');
    expect(entityFailure.stdout).not.toContain('Malformed hidden record');
    expect(entityFailure.stdout).not.toContain('not-a-uuid');

    await fs.rm(hiddenEntityFile);
    await fs.writeFile(path.join(root, 'tspec', 'research', 'hidden.events.org'), [
      '* Malformed hidden event',
      ':PROPERTIES:',
      `:ID: b0000003-0000-4000-8000-000000000000`,
      `:ENTITY: ${SECRET_AXIOM_ID}`,
      ':REVISION: zero',
      ':EVENT: record_created',
      ':END:',
    ].join('\n'));
    const eventFailure = await runCLI(
      ['research', 'diagnostics', '--viewer', viewer, '--json'],
      { cwd: root }
    );
    expect(eventFailure.exitCode).toBe(1);
    expect(eventFailure.stderr).toBe('');
    const eventPayload = JSON.parse(eventFailure.stdout) as { status: Array<{ code: string; message: string }> };
    expect(eventPayload.status[0]).toMatchObject({ code: 'research_read_error' });
    expect(eventFailure.stdout).not.toContain('hidden.events.org');
    expect(eventFailure.stdout).not.toContain(SECRET_AXIOM_ID);
    expect(eventFailure.stdout).not.toContain('Malformed hidden event');
  });

  it('redacts parse failures from files with both visible and unauthorized records', async () => {
    const domainFile = path.join(root, 'tspec', 'research', 'domain.org');
    const current = await fs.readFile(domainFile, 'utf-8');
    await fs.writeFile(domainFile, [
      current,
      '',
      record('AXIOM', 'Malformed owner-only record', { ID: 'not-a-uuid' }),
    ].join('\n'));
    const entityFailure = await runCLI(
      ['research', 'diagnostics', '--viewer', 'research-agent', '--json'],
      { cwd: root }
    );
    expect(entityFailure.exitCode).toBe(1);
    expect(entityFailure.stderr).toBe('');
    const entityPayload = JSON.parse(entityFailure.stdout) as { status: Array<{ code: string; message: string }> };
    expect(entityPayload.status[0]).toMatchObject({
      code: 'research_read_error',
      message: 'Research data is unreadable for the requested viewer.',
    });
    expect(entityFailure.stdout).not.toContain('Malformed owner-only record');
    expect(entityFailure.stdout).not.toContain('not-a-uuid');

    await fs.writeFile(domainFile, current);
    await fs.writeFile(path.join(root, 'tspec', 'research', 'mixed.events.org'), [
      '* Create visible axiom',
      ':PROPERTIES:',
      `:ID: b0000004-0000-4000-8000-000000000000`,
      `:ENTITY: ${AXIOM_ID}`,
      ':REVISION: 1',
      ':EVENT: record_created',
      ':END:',
      '* Malformed unauthorized event',
      ':PROPERTIES:',
      `:ID: b0000005-0000-4000-8000-000000000000`,
      `:ENTITY: ${SECRET_AXIOM_ID}`,
      ':REVISION: zero',
      ':EVENT: record_created',
      ':END:',
    ].join('\n\n'));
    const eventFailure = await runCLI(
      ['research', 'diagnostics', '--viewer', 'research-agent', '--json'],
      { cwd: root }
    );
    expect(eventFailure.exitCode).toBe(1);
    expect(eventFailure.stderr).toBe('');
    const eventPayload = JSON.parse(eventFailure.stdout) as { status: Array<{ code: string; message: string }> };
    expect(eventPayload.status[0]).toMatchObject({
      code: 'research_read_error',
      message: 'Research data is unreadable for the requested viewer.',
    });
    expect(eventFailure.stdout).not.toContain('mixed.events.org');
    expect(eventFailure.stdout).not.toContain('Malformed unauthorized event');
    expect(eventFailure.stdout).not.toContain(SECRET_AXIOM_ID);
  });
});
