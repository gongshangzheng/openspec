import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile, spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { getGlobalDataDir } from '../../src/core/index.js';
import { registerStore } from '../helpers/store-registration.js';
import {
  executeOrgTaskMutationInteractive,
  type HostAdapterApplyResult,
} from '../../src/core/host-adapters/index.js';
import { renderPiExtensionFiles } from '../../src/integrations/pi/index.js';
import { snapshotDirectory } from '../helpers/fs-snapshot.js';

import { cliProjectRoot, ensureCliBuilt, runCLI } from '../helpers/run-cli.js';
import { cleanupTempPath } from '../helpers/temp-cleanup.js';

const execFileAsync = promisify(execFile);

interface RegisteredPiTool {
  name: string;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    onUpdate?: unknown,
    ctx?: { cwd?: string }
  ) => Promise<{ content: Array<{ type: string; text: string }>; details?: Record<string, unknown> }>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

class StdioMcpSmokeClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<
    string | number,
    { resolve: (msg: JsonRpcResponse) => void; reject: (err: Error) => void }
  >();
  private buffer = '';
  private nextId = 1;
  readonly stderrChunks: string[] = [];

  constructor(cwd: string, env: NodeJS.ProcessEnv) {
    const cliBin = path.join(cliProjectRoot, 'bin', 'tspec.js');
    this.child = spawn(process.execPath, [cliBin, 'mcp'], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child.stdout.setEncoding('utf-8');
    this.child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx = this.buffer.indexOf('\n');
      while (idx !== -1) {
        const line = this.buffer.slice(0, idx).replace(/\r$/u, '');
        this.buffer = this.buffer.slice(idx + 1);
        if (line.trim().length > 0) {
          const parsed = JSON.parse(line) as JsonRpcResponse;
          if (parsed.id !== null && parsed.id !== undefined) {
            const waiter = this.pending.get(parsed.id);
            if (waiter) {
              this.pending.delete(parsed.id);
              waiter.resolve(parsed);
            }
          }
        }
        idx = this.buffer.indexOf('\n');
      }
    });
    this.child.stderr.setEncoding('utf-8');
    this.child.stderr.on('data', (chunk: string) => {
      this.stderrChunks.push(chunk);
    });
    this.child.on('exit', (code, signal) => {
      for (const waiter of this.pending.values()) {
        waiter.reject(
          new Error(`MCP exited prematurely (code=${code}, signal=${signal}): ${this.stderrChunks.join('')}`)
        );
      }
      this.pending.clear();
    });
  }

  request(method: string, params?: Record<string, unknown>): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for MCP ${method}`));
      }, 20_000);
      this.pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.child.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })}\n`
      );
    });
  }

  notify(method: string): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  }

  async close(): Promise<void> {
    this.child.stdin.end();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.child.kill();
        resolve();
      }, 2_000);
      this.child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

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

function writeMarkdownSpec(rootDir: string, specId: string, body: string): void {
  const specDir = path.join(rootDir, 'openspec', 'specs', specId);
  fs.mkdirSync(specDir, { recursive: true });
  fs.writeFileSync(path.join(specDir, 'spec.md'), body);
}

function hasEmacsBinary(): boolean {
  const probe = spawnSync('emacs', ['--version'], {
    encoding: 'utf-8',
    windowsHide: true,
  });
  return !probe.error && probe.status === 0;
}

describe('Phase 5: Shared Org Store & Cross-Project Acceptance', () => {
  let tempRoot: string;
  let env: NodeJS.ProcessEnv;
  let globalDataDir: string;
  let orgPlanning: string;
  let orgStandards: string;
  let mdStandards: string;
  let serviceA: string;
  let serviceB: string;
  let legacyWeb: string;
  const cliBin = path.join(cliProjectRoot, 'bin', 'tspec.js');

  beforeEach(async () => {
    await ensureCliBuilt();
    tempRoot = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-phase5-org-store-'))
    );
    const homeDir = path.join(tempRoot, 'home');
    fs.mkdirSync(homeDir, { recursive: true });
    env = {
      HOME: homeDir,
      USERPROFILE: homeDir,
      XDG_DATA_HOME: path.join(tempRoot, 'xdg-data'),
      XDG_CONFIG_HOME: path.join(tempRoot, 'xdg-config'),
      TSPEC_DIR: 'openspec',
      OPEN_SPEC_INTERACTIVE: '0',
      TSPEC_TELEMETRY: '0',
    };
    globalDataDir = getGlobalDataDir({ env });

    orgStandards = path.join(tempRoot, 'org-standards');
    createOrgRoot(orgStandards);
    writeOrgSpec(
      orgStandards,
      'org-guidelines',
      [
        '#+TITLE: Org Standards',
        '',
        '* Purpose',
        'Multi-service Org authentication and audit guidelines.',
        '',
        '* Requirements',
        '** Requirement: Audit every token mutation',
        'Services SHALL emit an audit record when issuing or revoking tokens.',
        '*** Scenario: Audit logged',
        '- *WHEN* token state changes',
        '- *THEN* audit record is written',
        '',
      ].join('\n')
    );
    await registerStore({ id: 'org-standards', localPath: orgStandards, globalDataDir });

    mdStandards = path.join(tempRoot, 'md-standards');
    createOrgRoot(mdStandards);
    fs.writeFileSync(path.join(mdStandards, 'openspec', 'config.yaml'), 'schema: spec-driven\n');
    writeMarkdownSpec(
      mdStandards,
      'api-style',
      [
        '# api-style',
        '',
        '## Purpose',
        '',
        'HTTP JSON response envelopes across microservices.',
        '',
        '## Requirements',
        '',
        '### Requirement: Standard JSON error envelope',
        'Services SHALL return structured JSON diagnostics on failure.',
        '',
        '#### Scenario: Validation error',
        '- **WHEN** input validation fails',
        '- **THEN** response contains code and message fields',
        '',
      ].join('\n')
    );
    await registerStore({ id: 'md-standards', localPath: mdStandards, globalDataDir });

    orgPlanning = path.join(tempRoot, 'org-planning');
    createOrgRoot(orgPlanning);
    fs.writeFileSync(
      path.join(orgPlanning, 'openspec', 'config.yaml'),
      [
        'schema: spec-driven-org',
        'references:',
        '  - org-standards',
        '  - md-standards',
      ].join('\n') + '\n'
    );
    writeOrgSpec(
      orgPlanning,
      'platform-auth',
      [
        '#+TITLE: Platform Auth',
        '',
        '* Purpose',
        'Centralized authentication across service-a and service-b.',
        '',
        '* Requirements',
        '** Requirement: Session issuance',
        'Auth gateway SHALL issue signed session tokens.',
        '*** Scenario: Login succeeds',
        '- *WHEN* credentials verify',
        '- *THEN* signed session token is issued',
        '',
      ].join('\n')
    );
    await registerStore({ id: 'org-planning', localPath: orgPlanning, globalDataDir });

    // Component project A: pointer repo pointing at org-planning.
    serviceA = path.join(tempRoot, 'service-a');
    fs.mkdirSync(path.join(serviceA, 'openspec'), { recursive: true });
    fs.mkdirSync(path.join(serviceA, 'src'), { recursive: true });
    fs.writeFileSync(path.join(serviceA, 'openspec', 'config.yaml'), 'store: org-planning\n');
    fs.writeFileSync(path.join(serviceA, 'src', 'index.ts'), 'export const serviceA = true;\n');

    // Component project B: no openspec/ directory at all.
    serviceB = path.join(tempRoot, 'service-b');
    fs.mkdirSync(path.join(serviceB, 'src'), { recursive: true });
    fs.writeFileSync(path.join(serviceB, 'src', 'worker.ts'), 'export const serviceB = true;\n');

    // Independent Markdown project to verify regression isolation.
    legacyWeb = path.join(tempRoot, 'legacy-web');
    createOrgRoot(legacyWeb);
    fs.writeFileSync(path.join(legacyWeb, 'openspec', 'config.yaml'), 'schema: spec-driven\n');
    writeMarkdownSpec(
      legacyWeb,
      'web-ui',
      [
        '# web-ui',
        '',
        '## Purpose',
        '',
        'Legacy storefront UI behaviors.',
        '',
        '## Requirements',
        '',
        '### Requirement: Render catalog',
        'The web UI SHALL render catalog items.',
        '',
        '#### Scenario: Catalog loads',
        '- **WHEN** user opens catalog',
        '- **THEN** products render',
        '',
      ].join('\n')
    );
  });

  afterEach(() => {
    cleanupTempPath(tempRoot);
  });

  it(
    'completes shared Org store CLI lifecycle from pointer & no-openspec repos with read-only references and Markdown regression',
    async () => {
      const snapServiceA = snapshotDirectory(serviceA);
      const snapServiceB = snapshotDirectory(serviceB);
      const snapOrgRefs = snapshotDirectory(orgStandards);
      const snapMdRefs = snapshotDirectory(mdStandards);
      const snapLegacyWeb = snapshotDirectory(legacyWeb);

      // 1. Read-only inspection from a pointer repo leaves every sibling and
      //    reference store untouched, and its output stays stable.
      const contextBefore = await runCLI(['context', '--json'], { cwd: serviceA, env });
      const doctorBefore = await runCLI(['doctor', '--json'], { cwd: serviceA, env });
      expect(contextBefore.exitCode).toBe(0);
      expect(doctorBefore.exitCode).toBe(0);
      expect(snapshotDirectory(serviceA)).toEqual(snapServiceA);
      expect(snapshotDirectory(serviceB)).toEqual(snapServiceB);
      expect(snapshotDirectory(orgStandards)).toEqual(snapOrgRefs);
      expect(snapshotDirectory(mdStandards)).toEqual(snapMdRefs);

      // 2. From service-b (no openspec/ dir) with --store org-planning: scaffold change & inspect live references.
      const scaffoldRes = await runCLI(
        ['change', 'new', 'cross-repo-auth', '--clarified', '--store', 'org-planning', '--json'],
        { cwd: serviceB, env }
      );
      expect(scaffoldRes.exitCode, scaffoldRes.stderr).toBe(0);
      const scaffoldJson = JSON.parse(scaffoldRes.stdout) as {
        change: { path: string; schema: string };
        root: { source: string; store_id: string };
      };
      expect(scaffoldJson.change.schema).toBe('spec-driven-org');
      expect(scaffoldJson.root).toMatchObject({ source: 'store', store_id: 'org-planning' });
      const changeDir = scaffoldJson.change.path;
      expect(changeDir.startsWith(orgPlanning)).toBe(true);
      expect(fs.existsSync(path.join(serviceB, 'openspec'))).toBe(false);

      const proposalInstrRes = await runCLI(
        ['instructions', 'proposal', '--change', 'cross-repo-auth', '--store', 'org-planning', '--json'],
        { cwd: serviceB, env }
      );
      expect(proposalInstrRes.exitCode, proposalInstrRes.stderr).toBe(0);
      const proposalInstr = JSON.parse(proposalInstrRes.stdout) as {
        references: Array<{ store_id: string; specs: Array<{ id: string; summary: string }> }>;
      };
      expect(proposalInstr.references).toEqual([
        expect.objectContaining({
          store_id: 'org-standards',
          specs: [
            {
              id: 'org-guidelines',
              summary: 'Multi-service Org authentication and audit guidelines.',
            },
          ],
        }),
        expect.objectContaining({
          store_id: 'md-standards',
          specs: [
            {
              id: 'api-style',
              summary: 'HTTP JSON response envelopes across microservices.',
            },
          ],
        }),
      ]);

      // Fetch read-only Org reference spec cleanly from service-b.
      const showRefRes = await runCLI(
        ['show', 'org-guidelines', '--type', 'spec', '--store', 'org-standards', '--json'],
        { cwd: serviceB, env }
      );
      expect(showRefRes.exitCode, showRefRes.stderr).toBe(0);
      expect(showRefRes.stdout).toContain('Audit every token mutation');

      // Author Org artifacts in org-planning and execute direct Org task workflow from service-b.
      fs.writeFileSync(
        path.join(changeDir, 'proposal.org'),
        '* Why\nCross-service token rotation across service-a and service-b.\n\n* What Changes\n- Add token rotation requirement to platform-auth.\n',
        'utf-8'
      );
      fs.mkdirSync(path.join(changeDir, 'specs', 'platform-auth'), { recursive: true });
      fs.writeFileSync(
        path.join(changeDir, 'specs', 'platform-auth', 'spec.org'),
        [
          '* ADDED Requirements',
          '** Requirement: Rotate refresh tokens',
          'Auth gateway SHALL rotate refresh tokens on each exchange.',
          '*** Scenario: Refresh rotation succeeds',
          '- *WHEN* client presents valid refresh token',
          '- *THEN* new token pair is issued and prior token invalidated',
          '',
        ].join('\n'),
        'utf-8'
      );
      fs.writeFileSync(
        path.join(changeDir, 'design.org'),
        '* Architecture\nToken family tracking shared between service-a and service-b.\n',
        'utf-8'
      );
      fs.writeFileSync(
        path.join(changeDir, 'tasks.org'),
        [
          '#+TITLE: Tasks',
          '#+TSPEC_TASK_MODEL: workflow-v1',
          '#+TODO: TODO DOING | DONE CANCELLED',
          '',
          '* TODO Implementation',
          ':PROPERTIES:',
          ':ID: impl',
          ':END:',
          '',
        ].join('\n'),
        'utf-8'
      );

      // Direct task create without --confirm from component project service-b via --store.
      const createTaskRes = await runCLI(
        [
          'task',
          'create',
          '--change',
          'cross-repo-auth',
          '--store',
          'org-planning',
          '--id',
          '1.1',
          '--title',
          'Implement refresh rotation',
          '--description',
          'Rotate refresh token on exchange',
          '--criteria',
          'Unit and integration checks pass',
          '--json',
        ],
        { cwd: serviceB, env }
      );
      expect(createTaskRes.exitCode, createTaskRes.stderr + createTaskRes.stdout).toBe(0);
      const createdTask = JSON.parse(createTaskRes.stdout);
      expect(createdTask.applied).toBe(true);
      const selector = `id:${createdTask.details.orgId}`;
      const started = await runCLI(['task', 'start', selector, '--change', 'cross-repo-auth', '--store', 'org-planning', '--json'], { cwd: serviceB, env });
      expect(started.exitCode, started.stderr + started.stdout).toBe(0);

      const evidenceRes = await runCLI(
        [
          'task',
          'evidence',
          selector,
          '--change',
          'cross-repo-auth',
          '--store',
          'org-planning',
          '--result',
          'pass',
          '--body',
          'Verified across service-a and service-b',
          '--json',
        ],
        { cwd: serviceB, env }
      );
      expect(evidenceRes.exitCode, evidenceRes.stderr).toBe(0);

      const doneRes = await runCLI(
        ['task', 'done', selector, '--change', 'cross-repo-auth', '--store', 'org-planning', '--json'],
        { cwd: serviceB, env }
      );
      expect(doneRes.exitCode, doneRes.stderr).toBe(0);

      const applyInstrRes = await runCLI(
        ['instructions', 'apply', '--change', 'cross-repo-auth', '--store', 'org-planning', '--json'],
        { cwd: serviceB, env }
      );
      expect(applyInstrRes.exitCode, applyInstrRes.stderr).toBe(0);
      expect(JSON.parse(applyInstrRes.stdout).references).toHaveLength(2);
      expect(fs.existsSync(path.join(changeDir, 'tasks.md'))).toBe(false);

      // 3. Switch to component project service-a (pointer repo, NO --store flag): validate, view, sync, archive.
      const listFromA = await runCLI(['task', 'list', '--change', 'cross-repo-auth', '--json'], {
        cwd: serviceA,
        env,
      });
      expect(listFromA.exitCode, listFromA.stderr).toBe(0);
      expect(JSON.parse(listFromA.stdout).tasks).toContainEqual(
        expect.objectContaining({ id: 'impl', state: 'DONE' })
      );

      const validateFromA = await runCLI(['validate', 'cross-repo-auth', '--strict'], {
        cwd: serviceA,
        env,
      });
      expect(validateFromA.exitCode, validateFromA.stderr).toBe(0);

      const syncFromA = await runCLI(['sync', 'cross-repo-auth'], { cwd: serviceA, env });
      expect(syncFromA.exitCode, syncFromA.stderr).toBe(0);

      const mainOrgSpec = fs.readFileSync(
        path.join(orgPlanning, 'openspec', 'specs', 'platform-auth', 'spec.org'),
        'utf-8'
      );
      expect(mainOrgSpec).toContain('Rotate refresh tokens');

      const viewFromA = await runCLI(['view'], { cwd: serviceA, env });
      expect(viewFromA.exitCode, viewFromA.stderr).toBe(0);
      expect(viewFromA.stdout).toContain('platform-auth');
      expect(viewFromA.stdout).toContain('2 requirements');

      const archiveFromA = await runCLI(['archive', 'cross-repo-auth', '--yes'], {
        cwd: serviceA,
        env,
      });
      expect(archiveFromA.exitCode, archiveFromA.stderr).toBe(0);
      expect(fs.existsSync(changeDir)).toBe(false);

      // Verify strict read/write isolation across all sibling and reference directories.
      expect(snapshotDirectory(serviceA)).toEqual(snapServiceA);
      expect(snapshotDirectory(serviceB)).toEqual(snapServiceB);
      expect(snapshotDirectory(orgStandards)).toEqual(snapOrgRefs);
      expect(snapshotDirectory(mdStandards)).toEqual(snapMdRefs);
      expect(snapshotDirectory(legacyWeb)).toEqual(snapLegacyWeb);

      // 4. Verify standalone Markdown workflow regression remains intact and isolated.
      const snapOrgPlanningAfterArchive = snapshotDirectory(orgPlanning);
      expect((await runCLI(['change', 'new', 'md-regression', '--clarified', '--json'], { cwd: legacyWeb, env })).exitCode).toBe(0);
      const mdChangeDir = path.join(legacyWeb, 'openspec', 'changes', 'md-regression');
      fs.writeFileSync(path.join(mdChangeDir, 'proposal.md'), '## Why\nAdd filtering.\n\n## What Changes\nFilter endpoint.\n');
      fs.mkdirSync(path.join(mdChangeDir, 'specs', 'web-ui'), { recursive: true });
      fs.writeFileSync(
        path.join(mdChangeDir, 'specs', 'web-ui', 'spec.md'),
        [
          '## ADDED Requirements',
          '',
          '### Requirement: Filter catalog',
          'The web UI SHALL filter catalog items.',
          '',
          '#### Scenario: Filter applies',
          '- **WHEN** filter is selected',
          '- **THEN** matching items display',
          '',
        ].join('\n')
      );
      fs.writeFileSync(path.join(mdChangeDir, 'design.md'), '## Context\nClient-side state.\n');
      fs.writeFileSync(path.join(mdChangeDir, 'tasks.md'), '- [x] 1.1 Implement filter\n');
      expect(
        (await runCLI(['validate', 'md-regression', '--strict'], { cwd: legacyWeb, env })).exitCode
      ).toBe(0);
      expect(
        (await runCLI(['archive', 'md-regression', '--yes'], { cwd: legacyWeb, env })).exitCode
      ).toBe(0);
      expect(
        fs.readFileSync(path.join(legacyWeb, 'openspec', 'specs', 'web-ui', 'spec.md'), 'utf-8')
      ).toContain('Filter catalog');
      expect(snapshotDirectory(orgPlanning)).toEqual(snapOrgPlanningAfterArchive);
      expect(snapshotDirectory(serviceA)).toEqual(snapServiceA);
      expect(snapshotDirectory(serviceB)).toEqual(snapServiceB);
      expect(snapshotDirectory(orgStandards)).toEqual(snapOrgRefs);
      expect(snapshotDirectory(mdStandards)).toEqual(snapMdRefs);
    },
    120_000
  );

  it(
    'smoke-verifies Pi, shared stdio MCP, and Emacs adapters against the shared Org store with zero sibling or reference writes',
    async () => {
      const created = await runCLI(['change', 'new', 'adapter-smoke', '--clarified', '--store', 'org-planning', '--json'], {
        cwd: serviceB,
        env,
      });
      expect(created.exitCode, created.stderr).toBe(0);
      const changeDir = (JSON.parse(created.stdout) as { change: { path: string } }).change.path;
      fs.writeFileSync(path.join(changeDir, 'proposal.org'), '* Why\nSmoke check.\n\n* What Changes\n- Verify adapters.\n');
      const tasksPath = path.join(changeDir, 'tasks.org');
      fs.writeFileSync(
        tasksPath,
        [
          '#+TITLE: Adapter Smoke',
          '#+TSPEC_TASK_MODEL: workflow-v1',
          '#+TODO: TODO DOING | DONE CANCELLED',
          '',
          '* TODO Verification',
          ':PROPERTIES:',
          ':ID: verify',
          ':END:',
          '** TODO Baseline task',
          ':PROPERTIES:',
          ':ID: t0',
          ':END:',
          'Baseline smoke task.',
          '*** Criteria',
          'Verified across hosts.',
          '',
        ].join('\n')
      );

      const snapServiceA = snapshotDirectory(serviceA);
      const snapServiceB = snapshotDirectory(serviceB);
      const snapOrgRefs = snapshotDirectory(orgStandards);
      const snapMdRefs = snapshotDirectory(mdStandards);

      // 1. Pi extension smoke: write extension outside repos, create a task from service-b, and list it from service-a.
      const piScratch = path.join(tempRoot, 'pi-runner');
      const piFiles = renderPiExtensionFiles();
      for (const file of piFiles) {
        const target = path.join(piScratch, file.path);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, file.content, 'utf-8');
      }
      const piExtPath = path.join(piScratch, piFiles[0].path);
      const piHandlers = new Map<
        string,
        Array<(event: Record<string, unknown>, ctx?: Record<string, unknown>) => unknown>
      >();
      const appendedEntries: Array<{ customType: string; data: unknown }> = [];
      const mod = (await import(pathToFileURL(piExtPath).href)) as {
        default: (pi: {
          registerTool: (tool: RegisteredPiTool) => void;
          on?: (event: string, handler: (event: Record<string, unknown>, ctx?: Record<string, unknown>) => unknown) => void;
          appendEntry?: (customType: string, data?: unknown) => void;
        }) => void;
      };
      const piTools = new Map<string, RegisteredPiTool>();
      mod.default({
        registerTool(tool) {
          piTools.set(tool.name, tool);
        },
        on(event, handler) {
          const list = piHandlers.get(event) ?? [];
          list.push(handler);
          piHandlers.set(event, list);
        },
        appendEntry(customType, data) {
          appendedEntries.push({ customType, data });
        },
      });

      const savedEnv = { ...process.env };
      try {
        Object.assign(process.env, env, {
          TSPEC_BIN: process.execPath,
          TSPEC_CLI_ARGS: JSON.stringify([cliBin]),
        });

        const harnessCtx = {
          cwd: serviceA,
          sessionManager: {
            getEntries: () => [
              {
                type: 'custom',
                customType: 'tspec-harness-binding',
                data: { change: 'adapter-smoke', rootPath: fs.realpathSync.native(orgPlanning), store: 'org-planning' },
              },
            ],
          },
        };
        for (const handler of piHandlers.get('session_start') ?? []) {
          await handler({ reason: 'resume' }, harnessCtx);
        }
        let harnessStage: unknown;
        for (const handler of piHandlers.get('before_agent_start') ?? []) {
          const result = await handler({ messageType: 'user', prompt: 'continue' }, harnessCtx);
          if (result !== undefined) harnessStage = result;
        }
        expect(harnessStage).toMatchObject({
          message: {
            customType: 'tspec-harness',
            content: expect.stringContaining('change adapter-smoke'),
          },
        });
        expect((harnessStage as { message: { content: string } }).message.content).toContain(
          '--store org-planning'
        );
        expect(appendedEntries).toEqual([]);
        const createPiTask = await runCLI(
          [
            'task',
            'create',
            '--change',
            'adapter-smoke',
            '--id',
            '1.2',
            '--title',
            'Pi smoke task',
            '--description',
            'Created from service-b without confirmation.',
            '--criteria',
            'Persisted in org-planning.',
            '--store',
            'org-planning',
            '--json',
          ],
          { cwd: serviceB, env }
        );
        expect(createPiTask.exitCode, createPiTask.stderr).toBe(0);
        const piOrgId = (JSON.parse(createPiTask.stdout) as { details: { orgId: string } }).details.orgId;
        expect(piOrgId).toBeTruthy();

        const piTree = await piTools.get('tspec_task_tree')!.execute('call-pi-2', {
          change: 'adapter-smoke',
          cwd: serviceA,
          depth: '99',
        });
        const flattenPiNodes = (nodes: Array<Record<string, unknown>>): Array<Record<string, unknown>> =>
          nodes.flatMap((node) => [
            node,
            ...flattenPiNodes((node.children as Array<Record<string, unknown>> | undefined) ?? []),
          ]);
        const piNodes = flattenPiNodes(
          (piTree.details?.nodes as Array<Record<string, unknown>> | undefined) ?? []
        );
        expect(piNodes.length).toBeGreaterThanOrEqual(2);
        expect(piNodes).toEqual(expect.arrayContaining([
          expect.objectContaining({ shortId: 't0' }),
          expect.objectContaining({ shortId: piOrgId.slice(0, 8) }),
        ]));
        const piNext = await piTools.get('tspec_task_next')!.execute('call-pi-next', {
          change: 'adapter-smoke',
          cwd: serviceB,
          store: 'org-planning',
          runnable: true,
          waves: true,
        });
        expect(piNext.details?.runnable).toMatchObject({
          startable: expect.arrayContaining([expect.objectContaining({ id: 't0' })]),
        });
        await expect(piTools.get('tspec_task_tree')!.execute('call-pi-error', {
          change: 'adapter-smoke',
          cwd: serviceB,
          store: 'missing-store',
        })).rejects.toMatchObject({ name: 'TspecCliError', code: 'unknown_store' });
      } finally {
        for (const key of Object.keys(process.env)) {
          if (!(key in savedEnv)) delete process.env[key];
        }
        Object.assign(process.env, savedEnv);
      }

      // 2. Shared stdio MCP smoke: spawn `tspec mcp`, run direct task create + start + evidence + done from service-b and list from service-a.
      const mcpClient = new StdioMcpSmokeClient(serviceB, env);
      try {
        const initRes = await mcpClient.request('initialize', {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'phase5-smoke', version: '1.0.0' },
        });
        expect(initRes.error).toBeUndefined();
        mcpClient.notify('notifications/initialized');

        const mcpCreate = await mcpClient.request('tools/call', {
          name: 'tspec_task_create',
          arguments: {
            cwd: serviceB,
            store: 'org-planning',
            change: 'adapter-smoke',
            id: '1.3',
            title: 'MCP smoke task',
            description: 'Created over stdio MCP from service-b.',
            criteria: 'Completed in org-planning.',
          },
        });
        expect(mcpCreate.result?.isError).not.toBe(true);
        const mcpOrgId = String(
          ((mcpCreate.result?.structuredContent as { details?: { orgId?: string } } | undefined)
            ?.details ?? {}).orgId
        );

        expect(
          (
            await mcpClient.request('tools/call', {
              name: 'tspec_task_start',
              arguments: {
                cwd: serviceB,
                store: 'org-planning',
                change: 'adapter-smoke',
                taskId: `id:${mcpOrgId}`,
              },
            })
          ).result?.isError
        ).not.toBe(true);

        expect(
          (
            await mcpClient.request('tools/call', {
              name: 'tspec_task_evidence',
              arguments: {
                cwd: serviceB,
                store: 'org-planning',
                change: 'adapter-smoke',
                taskId: `id:${mcpOrgId}`,
                result: 'pass',
                body: 'MCP smoke passed',
              },
            })
          ).result?.isError
        ).not.toBe(true);

        expect(
          (
            await mcpClient.request('tools/call', {
              name: 'tspec_task_done',
              arguments: {
                cwd: serviceB,
                store: 'org-planning',
                change: 'adapter-smoke',
                taskId: `id:${mcpOrgId}`,
              },
            })
          ).result?.isError
        ).not.toBe(true);

        const mcpListFromA = await mcpClient.request('tools/call', {
          name: 'tspec_task_list',
          arguments: {
            cwd: serviceA,
            change: 'adapter-smoke',
          },
        });
        const listData = mcpListFromA.result?.structuredContent as {
          tasks: Array<{ id: string; state: string }>;
        };
        expect(listData.tasks.find((t) => t.id === mcpOrgId)?.state).toBe('DONE');
      } finally {
        await mcpClient.close();
      }

      // 3. Emacs adapter smoke: run real Elisp preview-confirm batch test from service-b when emacs is present, plus Node interactive protocol fallback.
      if (hasEmacsBinary()) {
        const emacsScript = [
          `(let ((default-directory ${JSON.stringify(serviceB + path.sep)})`,
          `      (openspec-cli-program ${JSON.stringify(process.execPath)})`,
          `      (openspec-cli-extra-args (list ${JSON.stringify(cliBin)}))`,
          '      (openspec-store "org-planning")',
          '      (openspec-confirm-function (lambda (_prompt) t)))',
          '  (openspec-create-task "adapter-smoke" "1.4" "Emacs smoke task" :description "Previewed and confirmed in Emacs." :criteria "Persisted in store.")',
          '  (let ((listed (openspec-list-tasks "adapter-smoke")))',
          '    (unless (cl-some (lambda (item) (equal (plist-get item :position) "1.4")) (plist-get listed :tasks))',
          '      (error "Missing task 1.4 after Emacs smoke test"))))',
        ].join('\n');

        await execFileAsync(
          'emacs',
          ['--batch', '-L', path.join(cliProjectRoot, 'editors', 'emacs'), '-l', 'openspec', '--eval', emacsScript],
          { cwd: tempRoot, env: { ...process.env, ...env }, timeout: 60_000, windowsHide: true }
        );
      }

      const interactiveRes: HostAdapterApplyResult = await executeOrgTaskMutationInteractive({
        cwd: serviceB,
        store: 'org-planning',
        change: 'adapter-smoke',
        env,
        mutation: {
          type: 'create',
          id: hasEmacsBinary() ? '1.5' : '1.4',
          title: 'Interactive protocol smoke task',
          criteria: 'Confirmed preview succeeds across --store.',
        },
        confirm: async (preview) => {
          expect(preview.preview).toBe(true);
          return { decision: 'approved', previewHash: preview.previewHash };
        },
      });
      expect(interactiveRes.applied).toBe(true);

      const finalTasksContent = fs.readFileSync(tasksPath, 'utf-8');
      expect(finalTasksContent).toContain('** TODO Pi smoke task');
      expect(finalTasksContent).toContain('** DONE MCP smoke task');
      if (hasEmacsBinary()) {
        expect(finalTasksContent).toContain('** TODO Emacs smoke task');
      }
      expect(finalTasksContent).toContain('** TODO Interactive protocol smoke task');
      expect(fs.existsSync(path.join(changeDir, 'tasks.md'))).toBe(false);

      // Assert zero writes in either component repo or either read-only reference store.
      expect(snapshotDirectory(serviceA)).toEqual(snapServiceA);
      expect(snapshotDirectory(serviceB)).toEqual(snapServiceB);
      expect(snapshotDirectory(orgStandards)).toEqual(snapOrgRefs);
      expect(snapshotDirectory(mdStandards)).toEqual(snapMdRefs);
    },
    120_000
  );
});
