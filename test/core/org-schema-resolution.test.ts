import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  classifySchemaArtifactFormat,
  MixedSchemaArtifactFormatError,
  resolveSchemaArtifactFormat,
} from '../../src/utils/change-utils.js';
import type { SchemaYaml } from '../../src/core/artifact-graph/types.js';
import { runCLI } from '../helpers/run-cli.js';

describe('org schema resolution and forked schema generalization', () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-schema-res-'));
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('classifies pure Org and pure Markdown schemas and rejects mixed .md/.org schemas', () => {
    const pureOrg: SchemaYaml = {
      name: 'my-org',
      version: 1,
      artifacts: [
        { id: 'proposal', generates: 'proposal.org', description: 'p', template: 'proposal.org', requires: [] },
        { id: 'specs', generates: 'specs/**/spec.org', description: 's', template: 'spec.org', requires: ['proposal'] },
        { id: 'tasks', generates: 'tasks.org', description: 't', template: 'tasks.org', requires: ['specs'] },
      ],
      apply: { requires: ['tasks'], tracks: 'tasks.org' },
    };
    const pureMd: SchemaYaml = {
      name: 'my-md',
      version: 1,
      artifacts: [
        { id: 'proposal', generates: 'proposal.md', description: 'p', template: 'proposal.md', requires: [] },
        { id: 'tasks', generates: 'tasks.md', description: 't', template: 'tasks.md', requires: ['proposal'] },
      ],
      apply: { requires: ['tasks'], tracks: 'tasks.md' },
    };
    const mixed: SchemaYaml = {
      name: 'mixed-schema',
      version: 1,
      artifacts: [
        { id: 'proposal', generates: 'proposal.md', description: 'p', template: 'proposal.md', requires: [] },
        { id: 'tasks', generates: 'tasks.org', description: 't', template: 'tasks.org', requires: ['proposal'] },
      ],
      apply: { requires: ['tasks'], tracks: 'tasks.org' },
    };

    expect(classifySchemaArtifactFormat(pureOrg)).toBe('org');
    expect(classifySchemaArtifactFormat(pureMd)).toBe('markdown');
    expect(() => classifySchemaArtifactFormat(mixed)).toThrow(MixedSchemaArtifactFormatError);
    expect(resolveSchemaArtifactFormat('spec-driven-org', cwd)).toBe('org');
    expect(resolveSchemaArtifactFormat('spec-driven', cwd)).toBe('markdown');
    expect(resolveSchemaArtifactFormat('nonexistent-schema', cwd)).toBe('markdown');
  });

  it('supports a schema forked from spec-driven-org across new, status, instructions, list, validate, task, and sync', async () => {
    expect((await runCLI(['init', '--tools', 'none'], { cwd })).exitCode).toBe(0);
    expect(
      (await runCLI(['schema', 'fork', 'spec-driven-org', 'custom-org'], { cwd })).exitCode
    ).toBe(0);

    await fs.writeFile(path.join(cwd, 'tspec', 'config.yaml'), 'schema: custom-org\n', 'utf-8');

    const created = JSON.parse(
      (await runCLI(['change', 'new', 'forked-change', '--clarified', '--json'], { cwd })).stdout
    );
    expect(created.change.schema).toBe('custom-org');

    const changeDir = created.change.path;
    const statusJson = JSON.parse(
      (await runCLI(['status', '--change', 'forked-change', '--json'], { cwd })).stdout
    );
    expect(statusJson.artifactPaths.proposal.outputPath).toBe('proposal.org');
    expect(statusJson.artifactPaths.specs.outputPath).toBe('specs/**/spec.org');
    expect(statusJson.artifactPaths.tasks.outputPath).toBe('tasks.org');

    await fs.writeFile(
      path.join(changeDir, 'proposal.org'),
      '* Why\nUse forked Org schema.\n\n* What Changes\n- Add capability\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(changeDir, 'design.org'),
      '* Context\nDesign for forked Org schema.\n',
      'utf-8'
    );
    const specDir = path.join(changeDir, 'specs', 'forked-cap');
    await fs.mkdir(specDir, { recursive: true });
    await fs.writeFile(
      path.join(specDir, 'spec.org'),
      [
        '* ADDED Requirements',
        '** Requirement: Forked Org capability',
        'Forked schema SHALL run natively as Org.',
        '*** Scenario: Run forked Org workflow',
        '- *WHEN* using forked schema',
        '- *THEN* Org tools run end-to-end',
        '',
      ].join('\n'),
      'utf-8'
    );
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      [
        '#+TITLE: Tasks',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
        '',
        '* TODO Work',
        ':PROPERTIES:',
        ':ID: grp-1',
        ':END:',
        '** TODO Verify forked workflow',
        ':PROPERTIES:',
        ':ID: leaf-1',
        ':DRIVER: orca',
        ':END:',
        'Check forked schema.',
        '*** Criteria',
        'Forked workflow passes.',
        '',
      ].join('\n'),
      'utf-8'
    );

    expect(
      (await runCLI(['change', 'validate', 'forked-change', '--strict'], { cwd })).exitCode
    ).toBe(0);

    const orgTaskPathDetail = JSON.parse(
      (
        await runCLI(
          ['instructions', 'apply', '--change', 'forked-change', '--detail', 'orgTaskPath', '--json'],
          { cwd }
        )
      ).stdout
    );
    expect(orgTaskPathDetail.detail.value).toBe(path.join(changeDir, 'tasks.org'));
    const progressDetail = JSON.parse(
      (
        await runCLI(
          ['instructions', 'apply', '--change', 'forked-change', '--detail', 'progress', '--json'],
          { cwd }
        )
      ).stdout
    );
    expect(progressDetail.detail.value).toEqual({ total: 1, complete: 0, remaining: 1 });

    expect(
      (await runCLI(['task', 'start', 'id:leaf-1', '--change', 'forked-change'], { cwd })).exitCode
    ).toBe(0);
    expect(
      (await runCLI(['task', 'submit', 'id:leaf-1', '--change', 'forked-change'], { cwd })).exitCode
    ).toBe(0);
    expect(
      (
        await runCLI(
          [
            'task',
            'evidence',
            'id:leaf-1',
            '--change',
            'forked-change',
            '--result',
            'pass',
            '--body',
            'ok',
          ],
          { cwd }
        )
      ).exitCode
    ).toBe(0);
    expect(
      (
        await runCLI(
          ['task', 'accept', 'id:leaf-1', '--change', 'forked-change', '--recorder', 'reviewer-1'],
          { cwd }
        )
      ).exitCode
    ).toBe(0);
    expect(
      (await runCLI(['task', 'ready', '--change', 'forked-change'], { cwd })).exitCode
    ).toBe(0);

    const listJson = JSON.parse((await runCLI(['change', 'list', '--json'], { cwd })).stdout);
    expect(listJson.changes[0]).toMatchObject({
      name: 'forked-change',
      completedTasks: 1,
      totalTasks: 1,
    });

    const syncRes = await runCLI(['sync', 'forked-change', '--json'], { cwd });
    expect(syncRes.exitCode, syncRes.stderr + syncRes.stdout).toBe(0);
    expect(
      await fs.readFile(path.join(cwd, 'tspec', 'specs', 'forked-cap', 'spec.org'), 'utf-8')
    ).toContain('** Requirement: Forked Org capability');
  }, 30_000);

  it('surfaces the Org syntax card only for Org schema artifacts', async () => {
    expect((await runCLI(['init', '--tools', 'none'], { cwd })).exitCode).toBe(0);
    expect(
      (await runCLI(['schema', 'fork', 'spec-driven-org', 'custom-org'], { cwd })).exitCode
    ).toBe(0);
    await fs.writeFile(path.join(cwd, 'tspec', 'config.yaml'), 'schema: custom-org\n', 'utf-8');

    const orgChange = JSON.parse(
      (await runCLI(['change', 'new', 'syntax-card', '--clarified', '--json'], { cwd })).stdout
    );
    await fs.writeFile(
      path.join(orgChange.change.path, 'proposal.org'),
      '* Why\nOrg schema change.\n',
      'utf-8'
    );

    const orgInstructions = JSON.parse(
      (
        await runCLI(
          ['instructions', 'proposal', '--change', 'syntax-card', '--detail', 'syntaxHint', '--json'],
          { cwd }
        )
      ).stdout
    );
    const orgSyntaxHint = orgInstructions.detail.value;
    expect(typeof orgSyntaxHint).toBe('string');
    expect(orgSyntaxHint).toContain('#+BEGIN_SRC');
    expect(orgSyntaxHint).toContain('$HOME/...');
    expect(orgSyntaxHint).toContain('MUST use Org syntax');
    expect(orgSyntaxHint).toContain('never write Markdown syntax');
    expect((orgSyntaxHint as string).trimEnd().split('\n').length).toBeLessThanOrEqual(10);

    // Same repo, Markdown schema: no Org card on the drafting surface.
    const mdChange = JSON.parse(
      (
        await runCLI(['change', 'new', 'markdown-card', '--clarified', '--schema', 'spec-driven', '--json'], {
          cwd,
        })
      ).stdout
    );
    expect(mdChange.change.schema).toBe('spec-driven');
    const mdInstructions = await runCLI(
      ['instructions', 'proposal', '--change', 'markdown-card', '--detail', 'syntaxHint', '--json'],
      { cwd }
    );
    expect(mdInstructions.exitCode).toBe(1);
    expect(JSON.parse(mdInstructions.stdout).status[0].message).toContain(
      'Unknown artifact detail key'
    );
  });

  it('rejects custom schemas that mix .md and .org artifact declarations', async () => {
    expect((await runCLI(['init', '--tools', 'none'], { cwd })).exitCode).toBe(0);
    const mixedSchemaDir = path.join(cwd, 'tspec', 'schemas', 'mixed-org-md');
    await fs.mkdir(path.join(mixedSchemaDir, 'templates'), { recursive: true });
    await fs.writeFile(path.join(mixedSchemaDir, 'templates', 'proposal.md'), '# Proposal\n');
    await fs.writeFile(path.join(mixedSchemaDir, 'templates', 'tasks.org'), '* TODO Init\n');
    await fs.writeFile(
      path.join(mixedSchemaDir, 'schema.yaml'),
      `name: mixed-org-md
version: 1
artifacts:
  - id: proposal
    generates: proposal.md
    description: Proposal
    template: proposal.md
    requires: []
  - id: tasks
    generates: tasks.org
    description: Tasks
    template: tasks.org
    requires: [proposal]
apply:
  requires: [tasks]
  tracks: tasks.org
`,
      'utf-8'
    );

    const changeDir = path.join(cwd, 'tspec', 'changes', 'mixed-change');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: mixed-org-md\n', 'utf-8');

    const taskRes = await runCLI(['task', 'tree', '--change', 'mixed-change'], { cwd });
    expect(taskRes.exitCode).toBe(1);
    expect(taskRes.stderr + taskRes.stdout).toContain('mixes Markdown (.md) and Org (.org)');

    const listRes = await runCLI(['change', 'list'], { cwd });
    expect(listRes.exitCode).toBe(1);
    expect(listRes.stderr + listRes.stdout).toContain('mixes Markdown (.md) and Org (.org)');
  });
});
