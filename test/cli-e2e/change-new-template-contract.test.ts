import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readChangeLifecycleMetadata } from '../../src/core/change-metadata/lifecycle.js';
import { getGlobalDataDir } from '../../src/core/index.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import {
  generateSkillFiles,
  getSkillTemplates,
} from '../../src/core/shared/skill-generation.js';
import { transformToSharedSkillReferences } from '../../src/utils/command-references.js';
// @ts-expect-error - plain ESM helper shared with scripts/generate-skillssh.mjs
import { stripVolatileFrontmatter } from '../../scripts/skillssh-shared.mjs';
import { cliProjectRoot, runCLI } from '../helpers/run-cli.js';
import { registerStore } from '../helpers/store-registration.js';

vi.setConfig({ testTimeout: 60_000 });

interface JsonErrorStatus {
  severity: string;
  code: string;
  message: string;
}

interface JsonFailurePayload {
  change?: unknown;
  status: JsonErrorStatus[];
}

interface ClarificationPayload {
  status: string;
  prompt: string;
  instructions: string;
  create: string;
  shape: {
    schema: string;
    artifacts: string[];
  };
}

interface CreatedChangePayload {
  change: {
    id: string;
    path: string;
    metadataPath: string;
    schema: string;
  };
  next: string;
  root: {
    path: string;
    source: string;
  };
}

interface ValidationPayload {
  items: Array<{
    valid: boolean;
    issues: Array<{ path: string; line?: number; message: string }>;
  }>;
}

function parseSingleJson<T>(result: { exitCode: number; stdout: string; stderr: string }): T {
  expect(result.stderr, result.stdout).toBe('');
  const trimmed = result.stdout.trim();
  expect(trimmed.length).toBeGreaterThan(0);
  return JSON.parse(trimmed) as T;
}

describe('tspec change new template contract e2e', () => {
  let rootDir: string;
  let projectDir: string;
  let changesDir: string;
  let env: Record<string, string>;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-change-new-e2e-'));
    projectDir = path.join(rootDir, 'project');
    changesDir = path.join(projectDir, 'tspec', 'changes');
    await fs.mkdir(changesDir, { recursive: true });
    await fs.writeFile(path.join(projectDir, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
    env = {
      HOME: path.join(rootDir, 'home'),
      USERPROFILE: path.join(rootDir, 'home'),
      XDG_CONFIG_HOME: path.join(rootDir, 'config'),
      XDG_DATA_HOME: path.join(rootDir, 'data'),
      NO_COLOR: '1',
      OPEN_SPEC_INTERACTIVE: '0',
    };
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it('runs the full zero-write clarify, -C/--store create, multiline <org> fields, and strict validate lifecycle', async () => {
    const storeRoot = path.join(rootDir, 'team-store');
    const storeChangesDir = path.join(storeRoot, 'tspec', 'changes');
    await fs.mkdir(storeChangesDir, { recursive: true });
    await fs.writeFile(path.join(storeRoot, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
    await registerStore({
      id: 'demo-store',
      localPath: storeRoot,
      globalDataDir: getGlobalDataDir({ env }),
    });

    const scratchDir = path.join(rootDir, 'unrelated-cwd');
    await fs.mkdir(scratchDir, { recursive: true });

    const multilineGoal = '- Keep template parity\n- See [[https://example.org/spec][spec link]]';
    const multilineDescription = '- First item\n- Second [[file:design.org][design]]';

    const clarify = await runCLI(
      [
        'change', 'new', 'lifecycle-store-demo',
        '--schema', 'spec-driven-org',
        '--artifacts', 'proposal,specs,design,tasks',
        '--goal', multilineGoal,
        '--description', multilineDescription,
        '--store', 'demo-store',
        '-C', projectDir,
        '--json',
      ],
      { cwd: scratchDir, env }
    );
    expect(clarify.exitCode, clarify.stdout + clarify.stderr).toBe(0);
    const clarifyPayload = parseSingleJson<ClarificationPayload>(clarify);
    expect(clarifyPayload.status).toBe('clarification_required');
    expect(clarifyPayload.instructions).toBe('tspec instructions clarify');
    expect(clarifyPayload.shape).toEqual({
      schema: 'spec-driven-org',
      artifacts: ['proposal', 'specs', 'design', 'tasks'],
    });
    expect(clarifyPayload.create).toContain('tspec change new lifecycle-store-demo --clarified');
    expect(clarifyPayload.create).toContain('--store demo-store');
    expect(await fs.readdir(storeChangesDir)).toEqual([]);
    expect(await fs.readdir(changesDir)).toEqual([]);

    const created = await runCLI(
      [
        'change', 'new', 'lifecycle-store-demo',
        '--clarified',
        '--schema', 'spec-driven-org',
        '--artifacts', 'proposal,specs,design,tasks',
        '--goal', multilineGoal,
        '--description', multilineDescription,
        '--store', 'demo-store',
        '-C', projectDir,
        '--json',
      ],
      { cwd: scratchDir, env }
    );
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const createdPayload = parseSingleJson<CreatedChangePayload>(created);
    expect(createdPayload.change.id).toBe('lifecycle-store-demo');
    expect(createdPayload.change.schema).toBe('spec-driven-org');
    expect(createdPayload.next).toBe('tspec change validate lifecycle-store-demo --strict --store demo-store');
    expect(createdPayload.root.path).toBe(await fs.realpath(storeRoot));
    expect(await fs.readdir(changesDir)).toEqual([]);

    const changeDir = path.join(storeChangesDir, 'lifecycle-store-demo');
    expect(await fs.readdir(storeChangesDir)).not.toContain('.create.lock');

    const lifecycle = readChangeLifecycleMetadata(changeDir);
    expect(lifecycle.kind).toBe('valid');
    if (lifecycle.kind !== 'valid') throw new Error('expected valid metadata');
    expect(lifecycle.metadata.slug).toBe('lifecycle-store-demo');
    expect(lifecycle.metadata.state).toBe('planning');
    expect(lifecycle.metadata.schema).toBe('spec-driven-org');
    expect(lifecycle.metadata.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    expect(lifecycle.metadata.goal).toBe(multilineGoal);

    const readme = await fs.readFile(path.join(changeDir, 'README.md'), 'utf-8');
    expect(readme).toContain(multilineDescription);

    const templateDir = path.join(cliProjectRoot, 'schemas', 'spec-driven-org', 'templates');
    expect(await fs.readFile(path.join(changeDir, 'proposal.org'), 'utf-8')).toBe(
      await fs.readFile(path.join(templateDir, 'proposal.org'), 'utf-8')
    );
    expect(await fs.readFile(path.join(changeDir, 'specs', 'lifecycle-store-demo', 'spec.org'), 'utf-8')).toBe(
      await fs.readFile(path.join(templateDir, 'spec.org'), 'utf-8')
    );
    expect(await fs.readFile(path.join(changeDir, 'design.org'), 'utf-8')).toBe(
      await fs.readFile(path.join(templateDir, 'design.org'), 'utf-8')
    );
    const tasksContent = await fs.readFile(path.join(changeDir, 'tasks.org'), 'utf-8');
    expect(tasksContent).toBe(await fs.readFile(path.join(templateDir, 'tasks.org'), 'utf-8'));
    expect(tasksContent).toContain('tspec/changes/<change>/tasks.org');
    expect(tasksContent).not.toContain('openspec/');
    expect(tasksContent).not.toMatch(/^\*\*+ Evidences$/m);
    const parsedTasks = parseOrgTasksDocument(tasksContent, 'tasks.org');
    expect(parsedTasks.tasks.length).toBeGreaterThan(0);
    expect(parsedTasks.tasks.every((entry) => entry.task.state === 'TODO')).toBe(true);

    const validRun = await runCLI(
      ['change', 'validate', 'lifecycle-store-demo', '--strict', '--no-cache', '--no-interactive', '--store', 'demo-store', '--json'],
      { cwd: scratchDir, env }
    );
    expect(validRun.exitCode, validRun.stdout + validRun.stderr).toBe(0);
    expect(parseSingleJson<ValidationPayload>(validRun).items[0].valid).toBe(true);

    const specPath = path.join(changeDir, 'specs', 'lifecycle-store-demo', 'spec.org');
    await fs.writeFile(
      specPath,
      ['#+TITLE: Broken', '', '* ADDED Requirements', '** Requirement: Missing scenario', 'System SHALL fail.', ''].join('\n'),
      'utf-8'
    );
    const invalidRun = await runCLI(
      ['change', 'validate', 'lifecycle-store-demo', '--strict', '--no-cache', '--no-interactive', '--store', 'demo-store', '--json'],
      { cwd: scratchDir, env }
    );
    expect(invalidRun.exitCode).not.toBe(0);
    const invalidPayload = parseSingleJson<ValidationPayload>(invalidRun);
    expect(invalidPayload.items[0].valid).toBe(false);
    expect(invalidPayload.items[0].issues[0].path).toBe('lifecycle-store-demo/spec.org');
    expect(invalidPayload.items[0].issues[0].line).toBeGreaterThan(0);

    const afterInvalid = readChangeLifecycleMetadata(changeDir);
    expect(afterInvalid.kind).toBe('valid');
    if (afterInvalid.kind === 'valid') {
      expect(afterInvalid.metadata.state).toBe('planning');
      expect(afterInvalid.metadata.id).toBe(lifecycle.metadata.id);
    }

    const mdCreated = await runCLI(
      [
        'change', 'new', 'md-lifecycle-demo',
        '--clarified',
        '--schema', 'spec-driven',
        '--artifacts', 'proposal,specs,design,tasks',
      ],
      { cwd: projectDir, env }
    );
    expect(mdCreated.exitCode, mdCreated.stdout + mdCreated.stderr).toBe(0);
    const mdDir = path.join(changesDir, 'md-lifecycle-demo');
    const mdTemplateDir = path.join(cliProjectRoot, 'schemas', 'spec-driven', 'templates');
    for (const [relativeOut, templateName] of [
      ['proposal.md', 'proposal.md'],
      [path.join('specs', 'md-lifecycle-demo', 'spec.md'), 'spec.md'],
      ['design.md', 'design.md'],
      ['tasks.md', 'tasks.md'],
    ] as const) {
      expect(await fs.readFile(path.join(mdDir, relativeOut), 'utf-8')).toBe(
        await fs.readFile(path.join(mdTemplateDir, templateName), 'utf-8')
      );
    }
    expect(await fs.readFile(path.join(mdDir, 'tasks.md'), 'utf-8')).not.toMatch(/^\s*-\s*\[[xX]\]/m);
  });

  it('normalizes POSIX, Windows, and mixed template and output paths across platforms', async () => {
    const schemaDir = path.join(projectDir, 'tspec', 'schemas', 'xplat-schema');
    await fs.mkdir(path.join(schemaDir, 'templates', 'sub'), { recursive: true });
    await fs.writeFile(
      path.join(schemaDir, 'schema.yaml'),
      [
        'name: xplat-schema',
        'version: 1',
        'artifacts:',
        '  - id: proposal',
        '    generates: proposal.org',
        '    description: Proposal',
        '    template: \'sub\\proposal.org\'',
        '    requires: []',
        '  - id: design',
        '    generates: \'nested\\design.org\'',
        '    description: Design',
        '    template: design.org',
        '    requires: [proposal]',
        '  - id: specs',
        '    generates: \'specs\\**/capability.org\'',
        '    description: Specs',
        '    template: \'sub\\spec.org\'',
        '    requires: [proposal]',
        '  - id: tasks',
        '    generates: nested/tasks.org',
        '    description: Tasks',
        '    template: tasks.org',
        '    requires: [design]',
        '',
      ].join('\n'),
      'utf-8'
    );
    const proposalBody = '#+TITLE: Xplat Proposal\n';
    const designBody = '#+TITLE: Xplat Design\n';
    const specBody = '#+TITLE: Xplat Spec\n';
    const tasksBody = '#+TITLE: Xplat Tasks\n';
    await fs.writeFile(path.join(schemaDir, 'templates', 'sub', 'proposal.org'), proposalBody, 'utf-8');
    await fs.writeFile(path.join(schemaDir, 'templates', 'sub', 'spec.org'), specBody, 'utf-8');
    await fs.writeFile(path.join(schemaDir, 'templates', 'design.org'), designBody, 'utf-8');
    await fs.writeFile(path.join(schemaDir, 'templates', 'tasks.org'), tasksBody, 'utf-8');

    const result = await runCLI(
      [
        'change', 'new', 'xplat-demo',
        '--clarified',
        '--schema', 'xplat-schema',
        '--artifacts', 'proposal,specs,design,tasks',
        '--json',
      ],
      { cwd: projectDir, env }
    );
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    parseSingleJson<CreatedChangePayload>(result);

    const changeDir = path.join(changesDir, 'xplat-demo');
    const entries = await fs.readdir(changeDir);
    expect(entries.some((entry) => entry.includes('\\'))).toBe(false);
    expect(await fs.readFile(path.join(changeDir, 'proposal.org'), 'utf-8')).toBe(proposalBody);
    expect(await fs.readFile(path.join(changeDir, 'nested', 'design.org'), 'utf-8')).toBe(designBody);
    expect(await fs.readFile(path.join(changeDir, 'nested', 'tasks.org'), 'utf-8')).toBe(tasksBody);
    expect(await fs.readFile(path.join(changeDir, 'specs', 'xplat-demo', 'capability.org'), 'utf-8')).toBe(specBody);
    expect(await fs.readFile(path.join(changeDir, '.tspec.yaml'), 'utf-8')).not.toContain('skip_specs');
  });

  it('preserves atomicity and emits single-document JSON failures for invalid inputs, collisions, and missing templates', async () => {
    const existingDir = path.join(changesDir, 'existing-meta');
    const existingMeta = [
      'schema: spec-driven-org',
      'id: 11111111-1111-4111-8111-111111111111',
      'slug: existing-meta',
      'state: planning',
      'created: 2026-12-26',
      '',
    ].join('\n');
    await fs.mkdir(existingDir, { recursive: true });
    await fs.writeFile(path.join(existingDir, '.tspec.yaml'), existingMeta, 'utf-8');

    const archivedDir = path.join(changesDir, 'archive', '2026-12-26-archived-slug');
    const archivedMeta = [
      'schema: spec-driven-org',
      'id: 22222222-2222-4222-8222-222222222222',
      'slug: archived-slug',
      'state: completed',
      'created: 2026-12-26',
      '',
    ].join('\n');
    await fs.mkdir(archivedDir, { recursive: true });
    await fs.writeFile(path.join(archivedDir, '.tspec.yaml'), archivedMeta, 'utf-8');

    const preExistingArtifactDir = path.join(changesDir, 'partial-target');
    const preExistingSpec = path.join(preExistingArtifactDir, 'specs', 'partial-target', 'spec.org');
    const sentinel = '#+TITLE: Keep This File\n';
    await fs.mkdir(path.dirname(preExistingSpec), { recursive: true });
    await fs.writeFile(preExistingSpec, sentinel, 'utf-8');

    const missingLaterDir = path.join(projectDir, 'tspec', 'schemas', 'missing-later');
    await fs.mkdir(path.join(missingLaterDir, 'templates'), { recursive: true });
    await fs.writeFile(
      path.join(missingLaterDir, 'schema.yaml'),
      [
        'name: missing-later',
        'version: 1',
        'artifacts:',
        '  - id: proposal',
        '    generates: proposal.org',
        '    description: Proposal',
        '    template: proposal.org',
        '    requires: []',
        '  - id: tasks',
        '    generates: tasks.org',
        '    description: Tasks',
        '    template: tasks.org',
        '    requires: [proposal]',
        '',
      ].join('\n'),
      'utf-8'
    );
    await fs.writeFile(path.join(missingLaterDir, 'templates', 'proposal.org'), '#+TITLE: Proposal\n', 'utf-8');

    const escapeDir = path.join(projectDir, 'tspec', 'schemas', 'escape-win');
    await fs.mkdir(path.join(escapeDir, 'templates'), { recursive: true });
    await fs.writeFile(path.join(escapeDir, 'outside.org'), '#+TITLE: Outside\n', 'utf-8');
    await fs.writeFile(
      path.join(escapeDir, 'schema.yaml'),
      [
        'name: escape-win',
        'version: 1',
        'artifacts:',
        '  - id: proposal',
        '    generates: proposal.org',
        '    description: Proposal',
        '    template: \'..\\outside.org\'',
        '    requires: []',
        '',
      ].join('\n'),
      'utf-8'
    );

    const beforeEntries = (await fs.readdir(changesDir)).sort();

    const cases: Array<{ label: string; args: string[]; expectedMessage: RegExp; expectedCode?: string }> = [
      {
        label: 'removed top-level new change json',
        args: ['new', 'change', 'legacy-blocked', '--json'],
        expectedMessage: /unknown command 'new'/,
        expectedCode: 'unknown_command',
      },
      {
        label: 'removed top-level new --help json',
        args: ['new', '--help', '--json'],
        expectedMessage: /unknown command 'new'/,
        expectedCode: 'unknown_command',
      },
      {
        label: 'existing change directory',
        args: ['change', 'new', 'existing-meta', '--clarified', '--json'],
        expectedMessage: /already exists/,
      },
      {
        label: 'archived slug collision',
        args: ['change', 'new', 'archived-slug', '--clarified', '--json'],
        expectedMessage: /already in use/,
      },
      {
        label: 'pre-existing later artifact',
        args: ['change', 'new', 'partial-target', '--clarified', '--artifacts', 'proposal,specs', '--json'],
        expectedMessage: /Artifact 'specs' already exists/,
      },
      {
        label: 'missing later template',
        args: ['change', 'new', 'missing-later-run', '--clarified', '--schema', 'missing-later', '--artifacts', 'proposal,tasks', '--json'],
        expectedMessage: /Template file 'tasks\.org' not found/,
      },
      {
        label: 'windows traversal template path',
        args: ['change', 'new', 'escape-win-run', '--clarified', '--schema', 'escape-win', '--artifacts', 'proposal', '--json'],
        expectedMessage: /template field must be a relative path/,
      },
      {
        label: 'unknown artifact entry',
        args: ['change', 'new', 'bad-artifact', '--clarified', '--artifacts', 'proposal,bogus', '--json'],
        expectedMessage: /Unknown artifact 'bogus'/,
      },
      {
        label: 'empty artifact entry',
        args: ['change', 'new', 'empty-artifact', '--clarified', '--artifacts', 'proposal,', '--json'],
        expectedMessage: /Unknown artifact ''/,
      },
      {
        label: 'invalid path separator in name',
        args: ['change', 'new', 'a/b', '--clarified', '--json'],
        expectedMessage: /Change name/,
      },
      {
        label: 'invalid backslash in name',
        args: ['change', 'new', 'a\\b', '--clarified', '--json'],
        expectedMessage: /Change name/,
      },
      {
        label: 'unknown schema',
        args: ['change', 'new', 'bad-schema', '--clarified', '--schema', 'no-such-schema', '--json'],
        expectedMessage: /Schema 'no-such-schema' not found/,
      },
    ];

    for (const testCase of cases) {
      const result = await runCLI(testCase.args, { cwd: projectDir, env });
      expect(result.exitCode, testCase.label).toBe(1);
      const payload = parseSingleJson<JsonFailurePayload>(result);
      expect(Array.isArray(payload.status), testCase.label).toBe(true);
      expect(payload.status[0]?.severity, testCase.label).toBe('error');
      expect(payload.status[0]?.message, testCase.label).toMatch(testCase.expectedMessage);
      if (testCase.expectedCode) {
        expect(payload.status[0]?.code, testCase.label).toBe(testCase.expectedCode);
      } else {
        expect(payload.change, testCase.label).toBeNull();
      }
    }

    const humanRemoved = await runCLI(['new', 'change', 'legacy-human'], { cwd: projectDir, env });
    expect(humanRemoved.exitCode).not.toBe(0);
    expect(humanRemoved.stdout).toBe('');
    expect(humanRemoved.stderr).toContain("unknown command 'new'");

    expect((await fs.readdir(changesDir)).sort()).toEqual(beforeEntries);
    expect(await fs.readdir(changesDir)).not.toContain('.create.lock');
    expect(await fs.readFile(path.join(existingDir, '.tspec.yaml'), 'utf-8')).toBe(existingMeta);
    expect(await fs.readFile(path.join(archivedDir, '.tspec.yaml'), 'utf-8')).toBe(archivedMeta);
    expect(await fs.readFile(preExistingSpec, 'utf-8')).toBe(sentinel);
    await expect(fs.lstat(path.join(preExistingArtifactDir, 'proposal.org'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(fs.lstat(path.join(preExistingArtifactDir, '.tspec.yaml'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('exposes change group and change new <org> help and keeps skill parity across init and update', async () => {
    const groupHelp = await runCLI(['change', '--help'], { cwd: projectDir, env });
    expect(groupHelp.exitCode).toBe(0);
    expect(groupHelp.stdout).toContain('Create and manage torcho-spec changes');
    for (const subcommand of ['new', 'list', 'show', 'quick', 'validate']) {
      expect(groupHelp.stdout, subcommand).toMatch(new RegExp(`^  ${subcommand}\\s`, 'm'));
    }

    const newHelp = await runCLI(['change', 'new', '--help'], { cwd: projectDir, env });
    expect(newHelp.exitCode).toBe(0);
    for (const flag of [
      '--description <org>',
      '--goal <org>',
      '--schema <name>',
      '--artifacts <list>',
      '--clarified',
      '--json',
      '--store <id>',
      '-C, --cwd <dir>',
    ]) {
      expect(newHelp.stdout).toContain(flag);
    }

    const repoSkill = await fs.readFile(path.join(cliProjectRoot, 'skills', 'tspec', 'SKILL.md'), 'utf-8');
    const repoAgentsSkill = await fs.readFile(
      path.join(cliProjectRoot, '.agents', 'skills', 'tspec', 'SKILL.md'),
      'utf-8'
    );
    const [{ template }] = getSkillTemplates();
    const expectedSkill = stripVolatileFrontmatter(
      generateSkillFiles(template, 'skills.sh', transformToSharedSkillReferences).get('SKILL.md')
    );
    expect(repoSkill).toBe(expectedSkill);
    for (const [label, content] of [
      ['skills/tspec/SKILL.md', repoSkill],
      ['.agents/skills/tspec/SKILL.md', repoAgentsSkill],
    ] as const) {
      expect(content, label).toContain('tspec change new "<name>"');
      expect(content, label).not.toContain('tspec new change');
      expect(content, label).not.toMatch(/`tspec new\b/);
    }
    expect(repoSkill).toContain('--clarified');
    expect(repoSkill).toContain('--artifacts proposal,specs,design,tasks');

    const installDir = path.join(rootDir, 'install-check');
    await fs.mkdir(installDir, { recursive: true });
    const init = await runCLI(['init', '--tools', 'agents', '--scope', 'project'], { cwd: installDir, env });
    expect(init.exitCode, init.stdout + init.stderr).toBe(0);

    const installedSkillPath = path.join(installDir, '.agents', 'skills', 'tspec', 'SKILL.md');
    const installedSkill = await fs.readFile(installedSkillPath, 'utf-8');
    expect(installedSkill).toContain('tspec change new "<name>"');
    expect(installedSkill).toContain('--clarified');
    expect(installedSkill).toContain('--artifacts proposal,specs,design,tasks');
    expect(installedSkill).not.toContain('tspec new change');

    await fs.writeFile(installedSkillPath, `${installedSkill}\n<!-- stale -->\n`, 'utf-8');
    const refreshed = await runCLI(['update'], { cwd: installDir, env });
    expect(refreshed.exitCode, refreshed.stdout + refreshed.stderr).toBe(0);
    expect(await fs.readFile(installedSkillPath, 'utf-8')).not.toContain('<!-- stale -->');
    expect(await fs.readFile(installedSkillPath, 'utf-8')).toContain('--artifacts proposal,specs,design,tasks');
  });
});
