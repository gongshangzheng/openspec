import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  extractFirstOrgPurposeLine,
  getGlobalDataDir,
  registerStore,
} from '../../src/core/index.js';
import { CompletionProvider } from '../../src/core/completions/completion-provider.js';
import { ensureCliBuilt, runCLI } from '../helpers/run-cli.js';
import { createOpenSpecRoot, writeSpec } from '../helpers/openspec-fixtures.js';

function createOrgRoot(rootDir: string): void {
  fs.mkdirSync(path.join(rootDir, 'openspec', 'specs'), { recursive: true });
  fs.mkdirSync(path.join(rootDir, 'openspec', 'changes', 'archive'), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'openspec', 'config.yaml'), 'schema: spec-driven-org\n');
}

function writeOrgSpec(rootDir: string, specId: string, body: string): void {
  const specDir = path.join(rootDir, 'openspec', 'specs', specId);
  fs.mkdirSync(specDir, { recursive: true });
  fs.writeFileSync(path.join(specDir, 'spec.org'), body);
}

describe('Org references, openspec view, and completion discovery', () => {
  let tempDir: string;
  let env: NodeJS.ProcessEnv;
  let globalDataDir: string;

  beforeEach(async () => {
    await ensureCliBuilt();
    tempDir = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-org-refs-view-'))
    );
    env = {
      HOME: path.join(tempDir, 'home'),
      USERPROFILE: path.join(tempDir, 'home'),
      XDG_DATA_HOME: path.join(tempDir, 'data'),
      XDG_CONFIG_HOME: path.join(tempDir, 'config'),
      OPEN_SPEC_INTERACTIVE: '0',
      OPENSPEC_TELEMETRY: '0',
    };
    globalDataDir = getGlobalDataDir({ env });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('extracts the first body line under Org * Purpose and * 目的 while skipping drawers, blocks, and keywords', () => {
    const englishSpec = [
      '#+TITLE: Org Guidelines',
      ':PROPERTIES:',
      ':CUSTOM_ID: ignore-drawer',
      ':END:',
      '',
      '* Purpose :architecture:',
      ':PROPERTIES:',
      ':OWNER: platform',
      ':END:',
      '#+BEGIN_COMMENT',
      'Internal note inside block must be skipped.',
      '#+END_COMMENT',
      '#+CAPTION: Ignored keyword line',
      'Shared Org coding standards across repositories.',
      '',
      '* Requirements',
      '** Requirement: First',
      'Must remain valid.',
      '',
    ].join('\n');
    expect(extractFirstOrgPurposeLine(englishSpec)).toBe(
      'Shared Org coding standards across repositories.'
    );

    const chineseSpec = [
      '#+TITLE: 中文规格',
      '',
      '* 目的',
      '用于多项目共享的原生 Org 工作流规范。',
      '',
      '* 需求',
      '',
    ].join('\n');
    expect(extractFirstOrgPurposeLine(chineseSpec)).toBe('用于多项目共享的原生 Org 工作流规范。');

    const emptyPurpose = ['* Purpose', '* Requirements', 'Body'].join('\n');
    expect(extractFirstOrgPurposeLine(emptyPurpose)).toBe('');
    expect(extractFirstOrgPurposeLine('* Requirements\nBody\n')).toBe('');
  });

  it('indexes spec.org capabilities from referenced Org stores alongside Markdown stores', async () => {
    const orgRefStore = path.join(tempDir, 'org-standards');
    createOrgRoot(orgRefStore);
    writeOrgSpec(
      orgRefStore,
      'org-guidelines',
      [
        '#+TITLE: Org Guidelines',
        '',
        '* Purpose',
        'Canonical Org workflow contracts.',
        '',
        '* Requirements',
        '** Requirement: Follow Org sections',
        'Specs SHALL use Org headings.',
        '*** Scenario: Valid',
        '- *WHEN* reading',
        '- *THEN* valid',
        '',
      ].join('\n')
    );
    writeOrgSpec(
      orgRefStore,
      'cn-guide',
      ['#+TITLE: CN Guide', '', '* 目的', '跨仓中文规范索引说明。', '', '* Requirements', ''].join(
        '\n'
      )
    );
    await registerStore({ id: 'org-standards', localPath: orgRefStore, globalDataDir });

    const mdRefStore = path.join(tempDir, 'md-standards');
    createOpenSpecRoot(mdRefStore);
    writeSpec(
      mdRefStore,
      'api-style',
      '## Purpose\n\nREST conventions.\n\n## Requirements\n\n### Requirement: JSON\nSHALL return JSON.\n'
    );
    await registerStore({ id: 'md-standards', localPath: mdRefStore, globalDataDir });

    const planningStore = path.join(tempDir, 'org-planning');
    createOrgRoot(planningStore);
    fs.writeFileSync(
      path.join(planningStore, 'openspec', 'config.yaml'),
      'schema: spec-driven-org\nreferences:\n  - org-standards\n  - md-standards\n'
    );
    await registerStore({ id: 'org-planning', localPath: planningStore, globalDataDir });

    const created = await runCLI(['new', 'change', 'ref-check', '--store', 'org-planning', '--json'], {
      cwd: tempDir,
      env,
    });
    expect(created.exitCode, created.stderr).toBe(0);

    const instructionsRes = await runCLI(
      ['instructions', 'proposal', '--change', 'ref-check', '--store', 'org-planning', '--json'],
      { cwd: tempDir, env }
    );
    expect(instructionsRes.exitCode, instructionsRes.stderr).toBe(0);
    const instructions = JSON.parse(instructionsRes.stdout) as {
      references: Array<{
        store_id: string;
        specs: Array<{ id: string; summary: string }>;
        fetch: string;
        status: unknown[];
      }>;
    };
    expect(instructions.references).toEqual([
      {
        store_id: 'org-standards',
        root: orgRefStore,
        specs: [
          { id: 'cn-guide', summary: '跨仓中文规范索引说明。' },
          { id: 'org-guidelines', summary: 'Canonical Org workflow contracts.' },
        ],
        fetch: 'openspec show <spec-id> --type spec --store org-standards',
        status: [],
      },
      {
        store_id: 'md-standards',
        root: mdRefStore,
        specs: [{ id: 'api-style', summary: 'REST conventions.' }],
        fetch: 'openspec show <spec-id> --type spec --store md-standards',
        status: [],
      },
    ]);

    const contextRes = await runCLI(['context', '--store', 'org-planning', '--json'], {
      cwd: tempDir,
      env,
    });
    expect(contextRes.exitCode, contextRes.stderr).toBe(0);
    const context = JSON.parse(contextRes.stdout) as {
      members: Array<{ id: string; role: string; fetch?: string }>;
    };
    expect(context.members).toEqual([
      expect.objectContaining({
        id: 'org-standards',
        role: 'referenced_store',
        fetch: 'openspec show <spec-id> --type spec --store org-standards',
      }),
      expect.objectContaining({
        id: 'md-standards',
        role: 'referenced_store',
        fetch: 'openspec show <spec-id> --type spec --store md-standards',
      }),
    ]);
  });

  it('parses Org main specs in openspec view and discovers Org spec IDs in CompletionProvider', async () => {
    const orgRoot = path.join(tempDir, 'org-root');
    createOrgRoot(orgRoot);
    writeOrgSpec(
      orgRoot,
      'auth',
      [
        '#+TITLE: Auth',
        '',
        '* Purpose',
        'Token issuance rules.',
        '',
        '* Requirements',
        '** Requirement: Issue token',
        'Services SHALL issue short-lived tokens.',
        '*** Scenario: Valid login',
        '- *WHEN* user authenticates',
        '- *THEN* a token is returned',
        '** Requirement: Revoke token',
        'Services SHALL revoke compromised tokens.',
        '*** Scenario: Revocation',
        '- *WHEN* revoked',
        '- *THEN* token fails verification',
        '',
      ].join('\n')
    );
    await registerStore({ id: 'org-view-store', localPath: orgRoot, globalDataDir });

    const viewRes = await runCLI(['view', '--store', 'org-view-store'], { cwd: tempDir, env });
    expect(viewRes.exitCode, viewRes.stderr).toBe(0);
    expect(viewRes.stdout).toContain('auth');
    expect(viewRes.stdout).toContain('2 requirements');

    const mdRoot = path.join(tempDir, 'md-root');
    createOpenSpecRoot(mdRoot);
    writeSpec(mdRoot, 'web-ui', '## Purpose\n\nUI\n\n## Requirements\n\n### Requirement: Render\nR\n');

    const orgProvider = new CompletionProvider(2000, orgRoot);
    expect(await orgProvider.getSpecIds()).toEqual(['auth']);

    const mdProvider = new CompletionProvider(2000, mdRoot);
    expect(await mdProvider.getSpecIds()).toEqual(['web-ui']);
  });
});
