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

  it('supports type, event, relation, derived, and scope queries without using mtime or writing files', async () => {
    const obsOldId = 'd1000000-0000-4000-8000-000000000001';
    const obsNewId = 'd1000000-0000-4000-8000-000000000002';
    const obsOutId = 'd1000000-0000-4000-8000-000000000003';
    const lemmaId = 'd1000000-0000-4000-8000-000000000004';
    const obsCreateEvent = 'd2000000-0000-4000-8000-000000000001';
    const obsUpdateEvent = 'd2000000-0000-4000-8000-000000000002';
    const lemmaEvent = 'd2000000-0000-4000-8000-000000000003';
    const openHypId = 'd1000000-0000-4000-8000-000000000005';
    const openConcId = 'd1000000-0000-4000-8000-000000000006';
    const otherScope = 'lab-b/env/exp-4029';

    const domainFile = path.join(root, 'tspec', 'research', 'domain.org');
    const eventsFile = path.join(root, 'tspec', 'research', 'domain.events.org');
    const currentDomain = await fs.readFile(domainFile, 'utf-8');
    const currentEvents = await fs.readFile(eventsFile, 'utf-8');

    await fs.writeFile(
      domainFile,
      [
        currentDomain,
        '',
        record('OBS', 'Old scope observation', {
          ID: obsOldId,
          ATTR: 'expected',
          SOURCE: 'artifact:env@v1',
          OBSERVED_AT: '2026-12-01T00:00:00Z',
          SCOPE,
          READERS: 'owner,research-agent',
        }),
        record('OBS', 'New scope observation', {
          ID: obsNewId,
          ATTR: 'expected',
          SOURCE: 'artifact:env@v2',
          OBSERVED_AT: '2026-12-05T00:00:00Z',
          VERSION: 'cuda-12.6-driver-560',
          SCOPE,
          READERS: 'owner,research-agent',
        }),
        record('OBS', 'Other scope observation', {
          ID: obsOutId,
          ATTR: 'expected',
          SOURCE: 'artifact:env-b@v1',
          OBSERVED_AT: '2026-12-10T00:00:00Z',
          SCOPE: otherScope,
          READERS: 'owner,research-agent',
        }),
        record('LEMMA', 'Stale dependent lemma', {
          ID: lemmaId,
          FROM: obsOldId,
          SCOPE,
          READERS: 'owner,research-agent',
        }),
        record('HYP', 'Unsettled hypothesis', {
          ID: openHypId,
          STATE: 'researching',
          QUESTION: HYP_ID,
          AUTHOR_ID: 'research-agent@1',
          FROM: AXIOM_ID,
          SCOPE,
          READERS: 'owner,research-agent',
        }),
        record('CONC', 'Unclosed conclusion', {
          ID: openConcId,
          HYP: openHypId,
          FROM: AXIOM_ID,
          ANSWER_FOR: HYP_ID,
          ANSWER_KIND: 'accepted',
          AUTHOR_ID: 'research-agent@1',
          SCOPE,
          READERS: 'owner,research-agent',
        }),
      ].join('\n\n'),
      'utf-8'
    );
    await fs.writeFile(
      eventsFile,
      [
        currentEvents,
        '',
        [
          '* Create new obs',
          ':PROPERTIES:',
          `:ID: ${obsCreateEvent}`,
          `:ENTITY: ${obsNewId}`,
          ':REVISION: 1',
          ':EVENT: record_created',
          ':END:',
        ].join('\n'),
        [
          '* Annotate new obs',
          ':PROPERTIES:',
          `:ID: ${obsUpdateEvent}`,
          `:ENTITY: ${obsNewId}`,
          ':REVISION: 2',
          ':EVENT: record_updated',
          ':END:',
        ].join('\n'),
        [
          '* Create lemma',
          ':PROPERTIES:',
          `:ID: ${lemmaEvent}`,
          `:ENTITY: ${lemmaId}`,
          ':REVISION: 1',
          ':EVENT: record_created',
          ':END:',
        ].join('\n'),
      ].join('\n\n'),
      'utf-8'
    );

    const oldMtime = new Date('2020-01-01T00:00:00.000Z');
    await fs.utimes(domainFile, oldMtime, oldMtime);

    const researchDir = path.join(root, 'tspec', 'research');
    const snapshot = async (): Promise<Record<string, { content: string; mtimeMs: number }>> => {
      const entries = (await fs.readdir(researchDir)).sort();
      const map: Record<string, { content: string; mtimeMs: number }> = {};
      for (const name of entries) {
        const full = path.join(researchDir, name);
        const stat = await fs.stat(full);
        map[name] = { content: await fs.readFile(full, 'utf-8'), mtimeMs: stat.mtimeMs };
      }
      return map;
    };
    const before = await snapshot();

    const byType = await runCLI(
      ['research', 'diagnostics', '--viewer', 'research-agent', '--type', 'OBS', '--json'],
      { cwd: root }
    );
    expect(byType.exitCode, byType.stderr).toBe(0);
    const typePayload = JSON.parse(byType.stdout) as {
      structure: { valid: boolean };
      closure: { closed: boolean; reasons: Array<{ code: string; entity_uuid?: string }> };
      entities: Array<{
        entity_uuid: string;
        observed_at?: string;
        version?: string;
        source?: string;
        scope: string[];
        created_event_uuid?: string;
        latest_event_uuid?: string;
        latest_revision?: number;
      }>;
    };
    expect(typePayload.structure.valid).toBe(true);
    expect(typePayload.closure.closed).toBe(false);
    expect(typePayload.closure.reasons).toContainEqual(
      expect.objectContaining({ code: 'hypothesis_unsettled', entity_uuid: openHypId })
    );
    expect(typePayload.entities.find((entry) => entry.entity_uuid === obsNewId)).toMatchObject({
      observed_at: '2026-12-05T00:00:00Z',
      version: 'cuda-12.6-driver-560',
      source: 'artifact:env@v2',
      scope: [SCOPE],
      created_event_uuid: obsCreateEvent,
      latest_event_uuid: obsUpdateEvent,
      latest_revision: 2,
    });
    expect(typePayload.entities.find((entry) => entry.entity_uuid === obsOldId)).not.toHaveProperty('version');

    const byEvent = await runCLI(
      ['research', 'diagnostics', '--viewer', 'research-agent', '--event', obsUpdateEvent],
      { cwd: root }
    );
    expect(byEvent.exitCode, byEvent.stderr).toBe(0);
    expect(byEvent.stdout).toContain(`entity ${obsNewId}`);
    expect(byEvent.stdout).toContain(`created=${obsCreateEvent}`);
    expect(byEvent.stdout).toContain(`latest=${obsUpdateEvent}`);
    expect(byEvent.stdout).toContain('revision=2');
    expect(byEvent.stdout).toContain('observed_at=2026-12-05T00:00:00Z');
    expect(byEvent.stdout).toContain('version=cuda-12.6-driver-560');
    expect(byEvent.stdout).toContain('source=artifact:env@v2');

    const byDerived = await runCLI(
      ['research', 'diagnostics', '--viewer', 'research-agent', '--derived', 'needs_reverification', '--relation', 'FROM'],
      { cwd: root }
    );
    expect(byDerived.exitCode, byDerived.stderr).toBe(0);
    expect(byDerived.stdout).toContain(`entity ${lemmaId}`);
    expect(byDerived.stdout).toContain('derived=needs_reverification');
    expect(byDerived.stdout).toContain(`reasons=superseded_obs_in_scope:${SCOPE}`);
    expect(byDerived.stdout).toContain(`related=${obsOldId}`);
    expect(byDerived.stdout).toContain(`relation FROM ${lemmaId} -> ${obsOldId}`);

    const byScope = await runCLI(
      ['research', 'diagnostics', '--viewer', 'research-agent', '--scope', SCOPE, '--json'],
      { cwd: root }
    );
    expect(byScope.exitCode, byScope.stderr).toBe(0);
    const scopePayload = JSON.parse(byScope.stdout) as {
      scopes: Array<{
        scope: string;
        current_obs_uuid: string;
        observed_at: string;
        version?: string;
        source?: string;
        superseded_obs_uuids: string[];
        reverify_entity_uuids: string[];
      }>;
    };
    expect(scopePayload.scopes).toEqual([
      {
        scope: SCOPE,
        current_obs_uuid: obsNewId,
        observed_at: '2026-12-05T00:00:00Z',
        version: 'cuda-12.6-driver-560',
        source: 'artifact:env@v2',
        superseded_obs_uuids: [obsOldId],
        reverify_entity_uuids: [lemmaId],
      },
    ]);

    const missingEntity = await runCLI(
      ['research', 'diagnostics', '--viewer', 'research-agent', '--entity', MISSING_ID],
      { cwd: root }
    );
    expect(missingEntity.exitCode, missingEntity.stderr).toBe(0);
    expect(missingEntity.stdout).toContain('query unknown_entity');

    const missingEvent = await runCLI(
      ['research', 'diagnostics', '--viewer', 'research-agent', '--event', 'd9999999-0000-4000-8000-000000000000'],
      { cwd: root }
    );
    expect(missingEvent.exitCode, missingEvent.stderr).toBe(0);
    expect(missingEvent.stdout).toContain('query unknown_event');

    expect(await snapshot()).toEqual(before);
  });

  it('reports cycle diagnostics and paths in JSON and text modes', async () => {
    const lemmaA = 'd3000000-0000-4000-8000-000000000001';
    const lemmaB = 'd3000000-0000-4000-8000-000000000002';
    const domainFile = path.join(root, 'tspec', 'research', 'domain.org');
    const current = await fs.readFile(domainFile, 'utf-8');
    await fs.writeFile(
      domainFile,
      [
        current,
        '',
        record('LEMMA', 'Cycle A', { ID: lemmaA, FROM: lemmaB, SCOPE, READERS: 'owner,research-agent' }),
        record('LEMMA', 'Cycle B', { ID: lemmaB, FROM: lemmaA, SCOPE, READERS: 'owner,research-agent' }),
      ].join('\n\n'),
      'utf-8'
    );

    const args = [
      'research', 'diagnostics', '--viewer', 'research-agent',
      '--entity', lemmaA, '--closure-root', lemmaA,
    ];
    const json = await runCLI([...args, '--json'], { cwd: root });
    expect(json.exitCode, json.stderr).toBe(0);
    const payload = JSON.parse(json.stdout) as {
      structure: { valid: boolean; diagnostics: Array<{ code: string; path: string[] }> };
      closure: { closed: boolean; reasons: Array<{ code: string; path: string[] }> };
      entities: Array<{ entity_uuid: string; derived_status: string; reasons: string[] }>;
    };
    expect(payload.structure.valid).toBe(false);
    expect(payload.structure.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'cycle_detected', path: [lemmaA, lemmaB, lemmaA] })
    );
    expect(payload.closure.closed).toBe(false);
    expect(payload.closure.reasons).toContainEqual(
      expect.objectContaining({ code: 'cycle', path: [lemmaA, lemmaB, lemmaA] })
    );
    expect(payload.entities[0]).toMatchObject({
      entity_uuid: lemmaA,
      derived_status: 'invalid',
      reasons: ['structural_cycle_detected'],
    });

    const text = await runCLI(args, { cwd: root });
    expect(text.exitCode, text.stderr).toBe(0);
    expect(text.stdout).toContain('structure valid=false');
    expect(text.stdout).toContain('closure closed=false');
    expect(text.stdout).toContain(`path=${lemmaA}->${lemmaB}->${lemmaA}`);
    expect(text.stdout).toContain(`entity ${lemmaA}`);
    expect(text.stdout).toContain('derived=invalid');
  });

  it('parses graphs containing BY and REFUTES relations and fails closed without --viewer', async () => {
    const hypId = 'e1000000-0000-4000-8000-000000000001';
    const expId = 'e1000000-0000-4000-8000-000000000002';
    const anomalyId = 'e1000000-0000-4000-8000-000000000003';
    const reviewId = 'e1000000-0000-4000-8000-000000000004';
    const concId = 'e1000000-0000-4000-8000-000000000005';
    const domainFile = path.join(root, 'tspec', 'research', 'domain.org');
    const current = await fs.readFile(domainFile, 'utf-8');
    await fs.writeFile(
      domainFile,
      [
        current,
        record('HYP', 'Confirmed hypothesis', {
          ID: hypId,
          STATE: 'confirmed',
          QUESTION: HYP_ID,
          AUTHOR_ID: 'researcher@1',
          FROM: AXIOM_ID,
          BY: expId,
          SCOPE,
          READERS: 'owner,research-agent',
        }),
        record('EXP', 'Completed experiment', {
          ID: expId,
          STATE: 'completed',
          HYP: hypId,
          AUTHOR_ID: 'researcher@1',
          SCOPE,
          READERS: 'owner,research-agent',
        }),
        record('CONC', 'Declared answer', {
          ID: concId,
          HYP: hypId,
          FROM: expId,
          ANSWER_FOR: HYP_ID,
          ANSWER_KIND: 'accepted',
          AUTHOR_ID: 'researcher@1',
          SCOPE,
          READERS: 'owner,research-agent',
        }),
        record('OBS', 'Refuting anomaly', {
          ID: anomalyId,
          ATTR: 'anomaly',
          OBSERVED_AT: '2026-12-24T00:00:00Z',
          SOURCE: 'artifact:rerun@2026-12',
          AUTHOR_ID: 'auditor@1',
          REFUTES: hypId,
          SCOPE,
          READERS: 'owner,research-agent',
        }),
        record('JUDGMENT', 'Independent anomaly review', {
          ID: reviewId,
          JUDGE_KIND: 'human',
          JUDGE_ID: 'owner@1',
          TARGET: anomalyId,
          REVIEW_OF: anomalyId,
          EVIDENCE: anomalyId,
          VERDICT: 'review_confirmed',
          SCOPE,
          READERS: 'owner,research-agent',
        }),
      ].join('\n\n'),
      'utf-8'
    );

    const authorized = await runCLI(
      ['research', 'diagnostics', '--viewer', 'research-agent', '--closure-root', concId, '--json'],
      { cwd: root }
    );
    expect(authorized.exitCode, `${authorized.stdout}\n${authorized.stderr}`).toBe(0);
    const payload = JSON.parse(authorized.stdout) as {
      closure: { closed: boolean; roots: Array<{ root_uuid: string; closed: boolean }> };
      diagnostics: Array<{ code: string }>;
    };
    expect(payload.closure.closed).toBe(false);
    expect(payload.closure.roots).toEqual(
      expect.arrayContaining([expect.objectContaining({ root_uuid: concId, closed: false })])
    );
    expect(payload.diagnostics).toEqual([]);

    const missingViewer = await runCLI(
      ['research', 'diagnostics', '--closure-root', concId, '--json'],
      { cwd: root }
    );
    expect(missingViewer.exitCode, missingViewer.stderr).toBe(0);
    const missingPayload = JSON.parse(missingViewer.stdout) as {
      diagnostics: Array<{ code: string }>;
    };
    expect(missingPayload.diagnostics).toEqual([{ code: 'unknown_entity' }]);
  });
});
