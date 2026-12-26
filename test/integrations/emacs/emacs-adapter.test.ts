import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  HostAdapterProtocolError,
  executeOrgTaskMutationInteractive,
  resolveHostAdapterSwitch,
} from '../../../src/core/host-adapters/index.js';
import { readProjectConfig } from '../../../src/core/project-config.js';
import { runCLI } from '../../helpers/run-cli.js';
import { cleanupTempPath } from '../../helpers/temp-cleanup.js';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const emacsDir = path.join(repoRoot, 'editors', 'emacs');
const emacsAdapterPath = path.join(emacsDir, 'openspec.el');
const emacsTestPath = path.join(emacsDir, 'openspec-test.el');
const emacsReadmePath = path.join(emacsDir, 'README.md');

function hasEmacsBinary(): boolean {
  const probe = spawnSync('emacs', ['--version'], {
    encoding: 'utf-8',
    windowsHide: true,
  });
  return !probe.error && probe.status === 0;
}

describe('Emacs Org host adapter integration', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-emacs-bridge-'));
  });

  afterEach(() => {
    cleanupTempPath(tempDir);
  });

  it('ships original Emacs Lisp adapter files with required symbols and preview flow', async () => {
    expect(existsSync(emacsAdapterPath)).toBe(true);
    expect(existsSync(emacsTestPath)).toBe(true);
    expect(existsSync(emacsReadmePath)).toBe(true);

    const elispSource = await fs.readFile(emacsAdapterPath, 'utf-8');
    expect(elispSource).toContain('lexical-binding: t');
    for (const symbol of [
      'openspec-cli-program',
      'openspec-cli-extra-args',
      'openspec-store',
      'openspec-confirm-function',
      'openspec-list-tasks',
      'openspec-show-task',
      'openspec-next-task',
      'openspec-start-next-task',
      'openspec-start-task',
      'openspec-cancel-task',
      'openspec-ready',
      'openspec-edit-task',
      'openspec-record-evidence',
      'openspec-mark-done',
      'openspec-reopen-task',
      'openspec-create-task',
      'openspec-remove-task',
      'openspec-reorder-tasks',
      'openspec-move-task',
      'openspec-split-task',
      '*OpenSpec Preview*',
      '--preview',
      '--preview-hash',
    ]) {
      expect(elispSource).toContain(symbol);
    }
  });

  it('verifies adapters.emacs.enabled switch and CLI preview/stale-hash contract on Node', async () => {
    expect((await runCLI(['init', '--tools', 'none'], { cwd: tempDir })).exitCode).toBe(0);
    await fs.writeFile(
      path.join(tempDir, 'tspec', 'config.yaml'),
      ['schema: spec-driven-org', 'adapters:', '  emacs:', '    enabled: false'].join('\n') + '\n',
      'utf-8'
    );

    const disabledConfig = readProjectConfig(tempDir);
    expect(resolveHostAdapterSwitch(disabledConfig, 'emacs')).toEqual({
      enabled: false,
      source: 'explicit',
    });

    // CLI remains operational even when adapters.emacs.enabled is false.
    const created = await runCLI(['change', 'new', 'emacs-bridge', '--clarified', '--json'], { cwd: tempDir });
    expect(created.exitCode, created.stderr + created.stdout).toBe(0);
    const changeDir = (JSON.parse(created.stdout) as { change: { path: string } }).change.path;
    const tasksPath = path.join(changeDir, 'tasks.org');
    const initialTasks = [
      '#+TITLE: Tasks',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '',
      '* TODO Implementation',
      ':PROPERTIES:',
      ':ID: impl',
      ':HANDLE: implementation',
      ':END:',
      '** TODO Initial task',
      ':PROPERTIES:',
      ':ID: t1',
      ':HANDLE: initial-task',
      ':END:',
      'Baseline task.',
      '*** Criteria',
      'Baseline criteria.',
      '',
    ].join('\n');
    await fs.writeFile(tasksPath, initialTasks, 'utf-8');

    await fs.writeFile(
      path.join(tempDir, 'tspec', 'config.yaml'),
      ['schema: spec-driven-org', 'adapters:', '  emacs:', '    enabled: true'].join('\n') + '\n',
      'utf-8'
    );
    expect(resolveHostAdapterSwitch(readProjectConfig(tempDir), 'emacs')).toEqual({
      enabled: true,
      source: 'explicit',
    });

    // Stale preview drift between preview and confirmation must reject with preview_hash_mismatch.
    const externallyModified = initialTasks.replace('Baseline criteria.', 'Concurrent edit.');
    await expect(
      executeOrgTaskMutationInteractive({
        cwd: tempDir,
        change: 'emacs-bridge',
        mutation: {
          type: 'create',
          id: '1.2',
          title: 'Second task',
        },
        confirm: async (preview) => {
          expect(preview.preview).toBe(true);
          expect(preview.applied).toBe(false);
          await fs.writeFile(tasksPath, externallyModified, 'utf-8');
          return { decision: 'approved', previewHash: preview.previewHash };
        },
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof HostAdapterProtocolError && err.code === 'preview_hash_mismatch'
    );
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(externallyModified);

    // Fresh preview -> approved writes disk cleanly.
    const applied = await executeOrgTaskMutationInteractive({
      cwd: tempDir,
      change: 'emacs-bridge',
      mutation: {
        type: 'create',
        id: '1.2',
        title: 'Second task',
      },
      confirm: async (preview) => ({
        decision: 'approved',
        previewHash: preview.previewHash,
      }),
    });
    expect(applied.applied).toBe(true);
    expect(await fs.readFile(tasksPath, 'utf-8')).toContain('** TODO Second task');
  }, 30_000);

  it(
    'runs Emacs ERT batch suite when emacs is installed on PATH',
    async () => {
      if (!hasEmacsBinary()) {
        return;
      }

      const { stdout, stderr } = await execFileAsync(
        'emacs',
        [
          '--batch',
          '-L',
          emacsDir,
          '-l',
          emacsTestPath,
          '-f',
          'ert-run-tests-batch-and-exit',
        ],
        {
          cwd: repoRoot,
          timeout: 60_000,
          windowsHide: true,
        }
      );

      const combined = `${stdout}\n${stderr}`;
      expect(combined).toContain('Ran 12 tests, 12 results as expected, 0 unexpected');
    },
    60_000
  );
});
