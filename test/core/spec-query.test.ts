import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { listSpecs, searchSpecs } from '../../src/core/spec-query.js';

const specA = [
  '#+TITLE: Auth Specification',
  '',
  '* Purpose',
  'Define login.',
  '',
  '* Requirements',
  '** Requirement: Login',
  'The system SHALL call =needs_authority= before granting access.',
  'On failure it returns error code =ERR_AUTH_DENIED=.',
  '*** Scenario: Missing authority',
  '- *WHEN* authority is absent',
  '- *THEN* the request is rejected',
].join('\n');

const specB = [
  '#+TITLE: Session Layout',
  '',
  '* Requirements',
  '** Requirement: Layout',
  'The layout SHALL render =needs_authority= badges.',
].join('\n');

describe('spec-query', () => {
  let specsDir: string;

  beforeEach(async () => {
    specsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-spec-query-'));
    await fs.mkdir(path.join(specsDir, 'auth'), { recursive: true });
    await fs.writeFile(path.join(specsDir, 'auth', 'spec.org'), specA);
    await fs.mkdir(path.join(specsDir, 'platform', 'session-layout'), { recursive: true });
    await fs.writeFile(path.join(specsDir, 'platform', 'session-layout', 'spec.org'), specB);
  });

  afterEach(async () => {
    await fs.rm(specsDir, { recursive: true, force: true });
  });

  it('lists capability paths with titles from #+TITLE', async () => {
    const specs = await listSpecs(specsDir);
    expect(specs.map(({ id, title }) => ({ id, title }))).toEqual([
      { id: 'auth', title: 'Auth Specification' },
      { id: 'platform/session-layout', title: 'Session Layout' },
    ]);
    for (const spec of specs) {
      expect(path.isAbsolute(spec.specFile)).toBe(true);
      expect(spec.id.includes('\\')).toBe(false);
    }
  });

  it('falls back to the capability path when no #+TITLE is declared', async () => {
    await fs.mkdir(path.join(specsDir, 'bare'));
    await fs.writeFile(path.join(specsDir, 'bare', 'spec.org'), '* Purpose\nNone.\n');
    expect((await listSpecs(specsDir)).find((spec) => spec.id === 'bare')?.title).toBe('bare');
  });

  it('returns an empty list when the specs directory does not exist', async () => {
    expect(await listSpecs(path.join(specsDir, 'missing'))).toEqual([]);
  });

  it('searches case-insensitively and reports file, line number and excerpt', async () => {
    const hits = await searchSpecs(specsDir, 'NEEDS_AUTHORITY');
    expect(hits).toEqual([
      {
        id: 'auth',
        specFile: path.join(specsDir, 'auth', 'spec.org'),
        line: 8,
        excerpt: 'The system SHALL call =needs_authority= before granting access.',
      },
      {
        id: 'platform/session-layout',
        specFile: path.join(specsDir, 'platform', 'session-layout', 'spec.org'),
        line: 5,
        excerpt: 'The layout SHALL render =needs_authority= badges.',
      },
    ]);
  });

  it('finds error codes and scenario headings', async () => {
    const ids = (await searchSpecs(specsDir, 'ERR_AUTH_DENIED')).map((hit) => [hit.id, hit.line]);
    expect(ids).toEqual([['auth', 9]]);
    expect((await searchSpecs(specsDir, 'Scenario: Missing authority')).map((hit) => hit.line)).toEqual([10]);
  });

  it('returns no hits for an unknown symbol', async () => {
    expect(await searchSpecs(specsDir, 'no_such_symbol')).toEqual([]);
  });

  it('rejects a blank query', async () => {
    await expect(searchSpecs(specsDir, '   ')).rejects.toThrow('Search query must not be empty.');
  });
});
