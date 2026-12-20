import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import path from 'path';
import { runCLI } from '../helpers/run-cli.js';

describe('top-level validate command', () => {
  const projectRoot = process.cwd();
  const testDir = path.join(projectRoot, 'test-validate-command-tmp');
  const changesDir = path.join(testDir, 'openspec', 'changes');
  const specsDir = path.join(testDir, 'openspec', 'specs');

  beforeEach(async () => {
    await fs.mkdir(changesDir, { recursive: true });
    await fs.mkdir(specsDir, { recursive: true });
    await fs.writeFile(path.join(testDir, 'openspec', 'config.yaml'), 'schema: spec-driven\n');

    // Create a valid spec
    const specContent = [
      '## Purpose',
      'This spec ensures the validation harness exercises a deterministic alpha module for automated tests.',
      '',
      '## Requirements',
      '',
      '### Requirement: Alpha module SHALL produce deterministic output',
      'The alpha module SHALL produce a deterministic response for validation.',
      '',
      '#### Scenario: Deterministic alpha run',
      '- **GIVEN** a configured alpha module',
      '- **WHEN** the module runs the default flow',
      '- **THEN** the output matches the expected fixture result',
    ].join('\n');
    await fs.mkdir(path.join(specsDir, 'alpha'), { recursive: true });
    await fs.writeFile(path.join(specsDir, 'alpha', 'spec.md'), specContent, 'utf-8');

    // Create a simple change with bullets (parser supports this)
    const changeContent = `# Test Change\n\n## Why\nBecause reasons that are sufficiently long for validation.\n\n## What Changes\n- **alpha:** Add something`;
    await fs.mkdir(path.join(changesDir, 'c1'), { recursive: true });
    await fs.writeFile(path.join(changesDir, 'c1', 'proposal.md'), changeContent, 'utf-8');
    const deltaContent = [
      '## ADDED Requirements',
      '### Requirement: Validator SHALL support alpha change deltas',
      'The validator SHALL accept deltas provided by the test harness.',
      '',
      '#### Scenario: Apply alpha delta',
      '- **GIVEN** the test change delta',
      '- **WHEN** openspec validate runs',
      '- **THEN** the validator reports the change as valid',
    ].join('\n');
    const c1DeltaDir = path.join(changesDir, 'c1', 'specs', 'alpha');
    await fs.mkdir(c1DeltaDir, { recursive: true });
    await fs.writeFile(path.join(c1DeltaDir, 'spec.md'), deltaContent, 'utf-8');

    // Duplicate name for ambiguity test
    await fs.mkdir(path.join(changesDir, 'dup'), { recursive: true });
    await fs.writeFile(path.join(changesDir, 'dup', 'proposal.md'), changeContent, 'utf-8');
    const dupDeltaDir = path.join(changesDir, 'dup', 'specs', 'dup');
    await fs.mkdir(dupDeltaDir, { recursive: true });
    await fs.writeFile(path.join(dupDeltaDir, 'spec.md'), deltaContent, 'utf-8');
    await fs.mkdir(path.join(specsDir, 'dup'), { recursive: true });
    await fs.writeFile(path.join(specsDir, 'dup', 'spec.md'), specContent, 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(testDir, { recursive: true, force: true });
  });

  it('prints a helpful hint when no args in non-interactive mode', async () => {
    const result = await runCLI(['validate'], { cwd: testDir });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Nothing to validate. Try one of:');
  });

  it('shows marker-specific next steps on a skip_specs conflict, not delta-authoring guidance', async () => {
    const chDir = path.join(changesDir, 'marked-conflict');
    const strayDir = path.join(chDir, 'specs', 'notes');
    await fs.mkdir(strayDir, { recursive: true });
    await fs.writeFile(path.join(strayDir, 'spec.md'), '# headerless notes\n', 'utf-8');
    await fs.writeFile(
      path.join(chDir, '.openspec.yaml'),
      'schema: spec-driven\nskip_specs: true\n',
      'utf-8'
    );

    const result = await runCLI(['validate', 'marked-conflict', '--type', 'change'], { cwd: testDir });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('delete the files under specs/');
    expect(result.stderr).not.toContain('Ensure change has deltas in specs/');
  });

  it('leads with the metadata fix when the marker is unhonorable and no spec files exist', async () => {
    const chDir = path.join(changesDir, 'marked-invalid');
    await fs.mkdir(chDir, { recursive: true });
    // skip_specs without the required schema field, and nothing under specs/:
    // "delete the files" would describe files that don't exist.
    await fs.writeFile(path.join(chDir, '.openspec.yaml'), 'skip_specs: true\n', 'utf-8');

    const result = await runCLI(['validate', 'marked-invalid', '--type', 'change'], { cwd: testDir });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Fix .openspec.yaml so the skip_specs marker can be honored');
    expect(result.stderr).not.toContain('delete the files under specs/');
  });

  it('keeps delta-authoring next steps for a plain zero-delta change', async () => {
    // The generic no-deltas guidance itself mentions skip_specs; that string
    // must not flip the footer into marker mode.
    const chDir = path.join(changesDir, 'plain-empty');
    await fs.mkdir(chDir, { recursive: true });

    const result = await runCLI(['validate', 'plain-empty', '--type', 'change'], { cwd: testDir });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Ensure change has deltas in specs/');
    expect(result.stderr).not.toContain('delete the files under specs/');
  });

  it('validates all with --all and outputs JSON summary', async () => {
    const result = await runCLI(['validate', '--all', '--json'], { cwd: testDir });
    expect(result.exitCode).toBe(0);
    const output = result.stdout.trim();
    expect(output).not.toBe('');
    const json = JSON.parse(output);
    expect(Array.isArray(json.items)).toBe(true);
    expect(json.summary?.totals?.items).toBeDefined();
    expect(json.version).toBe('1.0');
  });

  it('validates only specs with --specs and respects --concurrency', async () => {
    const result = await runCLI(['validate', '--specs', '--json', '--concurrency', '1'], { cwd: testDir });
    expect(result.exitCode).toBe(0);
    const output = result.stdout.trim();
    expect(output).not.toBe('');
    const json = JSON.parse(output);
    expect(json.items.every((i: any) => i.type === 'spec')).toBe(true);
  });

  it('errors on ambiguous item names and suggests type override', async () => {
    const result = await runCLI(['validate', 'dup'], { cwd: testDir });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Ambiguous item');
  });

  it('accepts change proposals saved with CRLF line endings', async () => {
    const changeId = 'crlf-change';
    const toCrlf = (segments: string[]) => segments.join('\n').replace(/\n/g, '\r\n');

    const crlfContent = toCrlf([
      '# CRLF Proposal',
      '',
      '## Why',
      'This change verifies validation works with Windows line endings.',
      '',
      '## What Changes',
      '- **alpha:** Ensure validation passes on CRLF files',
    ]);

    await fs.mkdir(path.join(changesDir, changeId), { recursive: true });
    await fs.writeFile(path.join(changesDir, changeId, 'proposal.md'), crlfContent, 'utf-8');

    const deltaContent = toCrlf([
      '## ADDED Requirements',
      '### Requirement: Parser SHALL accept CRLF change proposals',
      'The parser SHALL accept CRLF change proposals without manual edits.',
      '',
      '#### Scenario: Validate CRLF change',
      '- **GIVEN** a change proposal saved with CRLF line endings',
      '- **WHEN** a developer runs openspec validate on the proposal',
      '- **THEN** validation succeeds without section errors',
    ]);

    const deltaDir = path.join(changesDir, changeId, 'specs', 'alpha');
    await fs.mkdir(deltaDir, { recursive: true });
    await fs.writeFile(path.join(deltaDir, 'spec.md'), deltaContent, 'utf-8');

    const result = await runCLI(['validate', changeId], { cwd: testDir });
    expect(result.exitCode).toBe(0);
  });

  // #1182 — validate resolves a change by directory existence (matching
  // status/instructions), not by requiring proposal.md.
  const validDelta = [
    '## ADDED Requirements',
    '### Requirement: Scaffolded change SHALL validate without a proposal',
    'The change SHALL validate by directory existence without a proposal file.',
    '',
    '#### Scenario: Validate scaffolded change',
    '- **GIVEN** a change directory with no proposal.md',
    '- **WHEN** openspec validate runs',
    '- **THEN** the change resolves and its deltas are validated',
  ].join('\n');
  const validDeltaOrg = [
    '* ADDED Requirements',
    '** Requirement: Org change SHALL validate with tasks',
    'The change SHALL validate its Org delta and task declarations.',
    '*** Scenario: Validate the Org change',
    '- *WHEN* validate runs',
    '- *THEN* the change remains valid',
  ].join('\n');

  it('resolves and validates a scaffolded change without proposal.md (#1182)', async () => {
    const changeDir = path.join(changesDir, 'scaffolded');
    const deltaDir = path.join(changeDir, 'specs', 'alpha');
    await fs.mkdir(deltaDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven\n', 'utf-8');
    await fs.writeFile(path.join(deltaDir, 'spec.md'), validDelta, 'utf-8');

    const result = await runCLI(['validate', 'scaffolded'], { cwd: testDir });
    expect(result.stderr).not.toContain('Unknown item');
    expect(result.exitCode).toBe(0);
  });

  it('a resolved-but-invalid proposal-less change exits non-zero, not "Unknown item" (#1182)', async () => {
    // Resolves by directory existence, then fails validation (no deltas).
    const changeDir = path.join(changesDir, 'scaffolded-empty');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven\n', 'utf-8');

    const result = await runCLI(['validate', 'scaffolded-empty'], { cwd: testDir });
    expect(result.stderr).not.toContain('Unknown item');
    expect(result.exitCode).toBe(1);
  });

  it('includes a sole proposal-less change in --all (not "No items found") (#1182)', async () => {
    const isoRoot = path.join(projectRoot, 'test-validate-iso-tmp');
    const isoChanges = path.join(isoRoot, 'openspec', 'changes');
    const deltaDir = path.join(isoChanges, 'only', 'specs', 'alpha');
    await fs.mkdir(deltaDir, { recursive: true });
    try {
      await fs.writeFile(path.join(isoChanges, 'only', '.openspec.yaml'), 'schema: spec-driven\n', 'utf-8');
      await fs.writeFile(path.join(deltaDir, 'spec.md'), validDelta, 'utf-8');

      const result = await runCLI(['validate', '--all'], { cwd: isoRoot });
      expect(result.stdout + result.stderr).not.toContain('No items found to validate');
      expect(result.exitCode).toBe(0);
    } finally {
      await fs.rm(isoRoot, { recursive: true, force: true });
    }
  });

  it('respects --no-interactive flag passed via CLI', async () => {
    // This test ensures Commander.js --no-interactive flag is correctly parsed
    // and passed to the validate command. The flag sets options.interactive = false
    // (not options.noInteractive = true) due to Commander.js convention.
    const result = await runCLI(['validate', '--specs', '--no-interactive'], {
      cwd: testDir,
      // Don't set OPEN_SPEC_INTERACTIVE to ensure we're testing the flag itself
      env: { ...process.env, OPEN_SPEC_INTERACTIVE: undefined },
    });
    expect(result.exitCode).toBe(0);
    // Should complete without hanging and without prompts
    expect(result.stderr).not.toContain('What would you like to validate?');
  });

  it('warns about an unknown Org driver without failing the change', async () => {
    const changeId = 'unknown-driver';
    const changeDir = path.join(changesDir, changeId);
    const deltaDir = path.join(changeDir, 'specs', 'alpha');
    await fs.mkdir(deltaDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf-8');
    await fs.writeFile(path.join(deltaDir, 'spec.org'), validDeltaOrg, 'utf-8');
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
        '* TODO Ship the change',
        ':PROPERTIES:',
        ':ID: ship-change',
        ':DRIVER: ocra',
        ':END:',
        'Implement the change.',
        '*** Acceptance Criteria',
        'The change is validated.',
      ].join('\n'),
      'utf-8'
    );

    const result = await runCLI(['validate', changeId, '--type', 'change', '--json'], { cwd: testDir });
    expect(result.exitCode).toBe(0);
    const json = JSON.parse(result.stdout);
    const item = json.items[0];
    expect(item.valid).toBe(true);
    expect(item.issues).toEqual([
      expect.objectContaining({
        level: 'WARNING',
        path: 'tasks.org',
        line: 3,
        message: expect.stringContaining("Unknown :DRIVER: value 'ocra' on task ship-change at '1' (tasks.org:3)"),
      }),
    ]);
    expect(item.issues[0].message).toContain('defined by the orchestrator');
    expect(item.issues[0].message).toContain('does not maintain a driver registry');
  });

  it.each(['orca', 'herdr', 'plain'])('does not warn about the known Org driver %s', async (driver) => {
    const changeId = `known-driver-${driver}`;
    const changeDir = path.join(changesDir, changeId);
    const deltaDir = path.join(changeDir, 'specs', 'alpha');
    await fs.mkdir(deltaDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf-8');
    await fs.writeFile(path.join(deltaDir, 'spec.org'), validDeltaOrg, 'utf-8');
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
        '* TODO Ship the change',
        ':PROPERTIES:',
        ':ID: ship-change',
        `:DRIVER: ${driver}`,
        ':END:',
        'Implement the change.',
        '*** Acceptance Criteria',
        'The change is validated.',
      ].join('\n'),
      'utf-8'
    );

    const result = await runCLI(['validate', changeId, '--type', 'change', '--json'], { cwd: testDir });
    expect(result.exitCode).toBe(0);
    const json = JSON.parse(result.stdout);
    expect(json.items[0].valid).toBe(true);
    expect(json.items[0].issues).toEqual([]);
  });
});

/**
 * `changedIssues` / `baselineWarnings` are advisory triage fields appended to
 * the unchanged `items`/`summary`/`version`/`root` report: main-spec warnings
 * are the standing baseline, everything else (every ERROR, plus warnings
 * located outside the main specs) is what this work introduced. Grouping never
 * decides the exit code.
 */
describe('validate --json issue scope', () => {
  const projectRoot = process.cwd();
  const scopeRoot = path.join(projectRoot, 'test-validate-scope-tmp');
  const scopeSpecsDir = path.join(scopeRoot, 'openspec', 'specs');
  const scopeChangesDir = path.join(scopeRoot, 'openspec', 'changes');

  // A main specification whose single requirement omits SHALL/MUST: exactly one
  // WARNING, so the item stays valid in non-strict mode.
  const warnedSpec = [
    '## Purpose',
    'The beta module exists to keep the validation fixtures deterministic and short.',
    '',
    '## Requirements',
    '',
    '### Requirement: Beta module emits deterministic output',
    'The beta module emits deterministic output.',
    '',
    '#### Scenario: Beta run',
    '- **GIVEN** a configured beta module',
    '- **WHEN** it runs once',
    '- **THEN** the output is stable',
  ].join('\n');

  const warnedChangeDelta = [
    '* ADDED Requirements',
    '** Requirement: Beta delta SHALL validate',
    'The delta SHALL validate as part of the scope fixture.',
    '*** Scenario: Validate the delta',
    '- *WHEN* validate runs',
    '- *THEN* the delta stays valid',
  ].join('\n');

  const tasksWithDriver = (driver: string) =>
    [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
      '* TODO Ship the scope fixture',
      ':PROPERTIES:',
      ':ID: ship-scope-fixture',
      `:DRIVER: ${driver}`,
      ':END:',
      'Implement the scope fixture.',
      '*** Acceptance Criteria',
      'The fixture is validated.',
    ].join('\n');

  const writeFileIn = async (file: string, content: string) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, 'utf-8');
  };

  beforeEach(async () => {
    await writeFileIn(path.join(scopeRoot, 'openspec', 'config.yaml'), 'schema: spec-driven\n');
    await writeFileIn(path.join(scopeSpecsDir, 'beta', 'spec.md'), warnedSpec);
    // A valid Org change carrying a WARNING (unknown :DRIVER:, relative path).
    await writeFileIn(path.join(scopeChangesDir, 'warned', '.openspec.yaml'), 'schema: spec-driven-org\n');
    await writeFileIn(path.join(scopeChangesDir, 'warned', 'specs', 'beta', 'spec.org'), warnedChangeDelta);
    await writeFileIn(path.join(scopeChangesDir, 'warned', 'tasks.org'), tasksWithDriver('ocra'));
    // A change with no deltas: an ERROR owned by the change itself.
    await writeFileIn(path.join(scopeChangesDir, 'broken', '.openspec.yaml'), 'schema: spec-driven\n');
  });

  afterEach(async () => {
    await fs.rm(scopeRoot, { recursive: true, force: true });
  });

  it('reports the repository main-spec warnings as baselineWarnings with changedIssues empty', async () => {
    const result = await runCLI(['validate', '--specs', '--strict', '--json'], { cwd: projectRoot });
    // Strict still fails on the baseline warnings; grouping did not touch that.
    expect(result.exitCode).toBe(1);

    const json = JSON.parse(result.stdout);
    expect(Object.keys(json)).toEqual([
      'items',
      'summary',
      'version',
      'root',
      'changedIssues',
      'baselineWarnings',
    ]);
    expect(json.changedIssues).toEqual([]);
    expect(json.baselineWarnings.length).toBeGreaterThan(0);

    const itemsById = new Map<string, any>(json.items.map((item: any) => [item.id, item]));
    for (const entry of json.baselineWarnings) {
      expect(entry.itemType).toBe('spec');
      expect(entry.issue.level).toBe('WARNING');
      // The bucket entry is the very issue the item still reports.
      expect(itemsById.get(entry.itemId).issues).toContainEqual(entry.issue);
    }
    const specWarnings = json.items
      .filter((item: any) => item.type === 'spec')
      .flatMap((item: any) => item.issues.filter((issue: any) => issue.level === 'WARNING'));
    expect(json.baselineWarnings).toHaveLength(specWarnings.length);
  });

  it('keeps the same baselineWarnings and exits 0 without --strict', async () => {
    const strict = await runCLI(['validate', '--specs', '--strict', '--json'], { cwd: projectRoot });
    const lax = await runCLI(['validate', '--specs', '--json'], { cwd: projectRoot });

    expect(strict.exitCode).toBe(1);
    expect(lax.exitCode).toBe(0);

    const strictJson = JSON.parse(strict.stdout);
    const laxJson = JSON.parse(lax.stdout);
    expect(laxJson.baselineWarnings).toEqual(strictJson.baselineWarnings);
    expect(laxJson.changedIssues).toEqual([]);
    expect(laxJson.summary.totals.failed).toBe(0);
    expect(strictJson.summary.totals.failed).toBeGreaterThan(0);
  });

  it('puts change-owned issues in changedIssues for --changes and keeps each issues array', async () => {
    const result = await runCLI(['validate', '--changes', '--json'], { cwd: scopeRoot });
    // The ERROR-bearing change still fails the run exactly as before.
    expect(result.exitCode).toBe(1);

    const json = JSON.parse(result.stdout);
    expect(json.baselineWarnings).toEqual([]);
    expect(json.changedIssues.map((entry: any) => `${entry.itemType}/${entry.itemId}/${entry.issue.level}`)).toEqual([
      'change/broken/ERROR',
      'change/warned/WARNING',
    ]);

    const itemsById = new Map<string, any>(json.items.map((item: any) => [item.id, item]));
    for (const entry of json.changedIssues) {
      expect(itemsById.get(entry.itemId).issues).toContainEqual(entry.issue);
    }
    expect(itemsById.get('broken').issues).toHaveLength(1);
    expect(itemsById.get('warned').issues).toHaveLength(1);
  });

  it('fills both buckets for --all while every item keeps its full issues array', async () => {
    const result = await runCLI(['validate', '--all', '--json'], { cwd: scopeRoot });
    expect(result.exitCode).toBe(1);

    const json = JSON.parse(result.stdout);
    expect(json.baselineWarnings).toHaveLength(1);
    expect(json.baselineWarnings[0]).toMatchObject({
      itemType: 'spec',
      itemId: 'beta',
      issue: { level: 'WARNING' },
    });
    expect(json.changedIssues.map((entry: any) => `${entry.itemId}/${entry.issue.level}`)).toEqual([
      'broken/ERROR',
      'warned/WARNING',
    ]);

    // The buckets are a view of `items`, never a replacement for them.
    const totalIssues = json.items.reduce((count: number, item: any) => count + item.issues.length, 0);
    expect(json.changedIssues.length + json.baselineWarnings.length).toBe(totalIssues);
    expect(json.summary.totals.items).toBe(3);
  });

  it('keeps the strict warnings-as-errors rule for change-owned warnings', async () => {
    await fs.rm(path.join(scopeChangesDir, 'broken'), { recursive: true, force: true });

    const lax = await runCLI(['validate', '--changes', '--json'], { cwd: scopeRoot });
    const strict = await runCLI(['validate', '--changes', '--strict', '--json'], { cwd: scopeRoot });

    expect(lax.exitCode).toBe(0);
    expect(strict.exitCode).toBe(1);
    expect(JSON.parse(strict.stdout).changedIssues).toHaveLength(1);
    expect(JSON.parse(lax.stdout).changedIssues).toHaveLength(1);
  });

  it('treats a directly validated change as the increment', async () => {
    const result = await runCLI(['validate', 'warned', '--type', 'change', '--json'], { cwd: scopeRoot });
    expect(result.exitCode).toBe(0);

    const json = JSON.parse(result.stdout);
    expect(json.baselineWarnings).toEqual([]);
    expect(json.changedIssues).toHaveLength(1);
    expect(json.changedIssues[0]).toMatchObject({
      itemType: 'change',
      itemId: 'warned',
      issue: { level: 'WARNING', path: 'tasks.org' },
    });
  });

  it('treats a directly validated spec as the increment, not as the baseline', async () => {
    const result = await runCLI(['validate', 'beta', '--type', 'spec', '--json'], { cwd: scopeRoot });
    expect(result.exitCode).toBe(0);

    const json = JSON.parse(result.stdout);
    expect(json.baselineWarnings).toEqual([]);
    expect(json.changedIssues).toHaveLength(1);
    expect(json.changedIssues[0]).toMatchObject({
      itemType: 'spec',
      itemId: 'beta',
      issue: { level: 'WARNING' },
    });
  });
});
