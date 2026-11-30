import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  HostAdapterProtocolError,
  applyOrgTaskMutationWithApproval,
  executeOrgTaskMutation,
  executeOrgTaskMutationInteractive,
  previewOrgTaskMutation,
  type HostAdapterApproval,
  type HostAdapterCliExecutor,
} from '../../../src/core/host-adapters/index.js';
import { runCLI } from '../../helpers/run-cli.js';
import { cleanupTempPath } from '../../helpers/temp-cleanup.js';

describe('host-adapters shared preview/approval CLI protocol', () => {
  let cwd: string;
  let tasksPath: string;
  let initialTasks: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-adapter-proto-'));
    expect((await runCLI(['init', '--tools', 'none'], { cwd })).exitCode).toBe(0);
    await fs.writeFile(path.join(cwd, 'openspec', 'config.yaml'), 'schema: spec-driven-org\n');
    const created = JSON.parse(
      (await runCLI(['new', 'change', 'proto-change', '--json'], { cwd })).stdout
    ) as { change: { path: string } };
    const changeDir = created.change.path;
    await fs.writeFile(
      path.join(changeDir, 'proposal.org'),
      '* Why\nProtocol test.\n\n* What Changes\n- Test host adapter protocol.\n',
      'utf-8'
    );
    tasksPath = path.join(changeDir, 'tasks.org');
    initialTasks = [
      '#+TITLE: Tasks',
      '',
      '* Implementation',
      '** TODO Existing task',
      ':PROPERTIES:',
      ':TASK_ID: 1.1',
      ':END:',
      '*** 描述',
      'Initial task.',
      '*** 验收标准',
      'Initial criteria.',
      '',
    ].join('\n');
    await fs.writeFile(tasksPath, initialTasks, 'utf-8');
  });

  afterEach(() => {
    cleanupTempPath(cwd);
  });

  it('previews structural mutations without touching disk and rejects missing or cancelled approval', async () => {
    const mutation = {
      type: 'create' as const,
      id: '1.2',
      title: 'Second task',
      description: 'Add second task via protocol.',
      criteria: 'Protocol test passes.',
      group: 'Implementation',
    };

    const preview = await previewOrgTaskMutation({
      cwd,
      change: 'proto-change',
      mutation,
    });
    expect(preview.preview).toBe(true);
    expect(preview.applied).toBe(false);
    expect(preview.snapshotHash.length).toBeGreaterThan(10);
    expect(preview.previewHash.length).toBeGreaterThan(10);
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(initialTasks);

    // Omitted approval must be rejected before invoking CLI apply.
    await expect(
      applyOrgTaskMutationWithApproval({
        cwd,
        change: 'proto-change',
        mutation,
      })
    ).rejects.toMatchObject({
      name: 'HostAdapterProtocolError',
      code: 'approval_required',
    });

    // Passing previewHash alone without decision: 'approved' must also be rejected.
    await expect(
      applyOrgTaskMutationWithApproval({
        cwd,
        change: 'proto-change',
        mutation,
        approval: { previewHash: preview.previewHash } as unknown as HostAdapterApproval,
      })
    ).rejects.toMatchObject({
      name: 'HostAdapterProtocolError',
      code: 'approval_required',
    });

    // Explicit cancel and reject abort cleanly without modifying disk.
    const cancelled = await applyOrgTaskMutationWithApproval({
      cwd,
      change: 'proto-change',
      mutation,
      approval: {
        decision: 'cancelled',
        previewHash: preview.previewHash,
        reason: 'User pressed Escape',
      },
    });
    expect(cancelled).toEqual({
      applied: false,
      cancelled: true,
      decision: 'cancelled',
      previewHash: preview.previewHash,
      reason: 'User pressed Escape',
    });

    const rejected = await applyOrgTaskMutationWithApproval({
      cwd,
      change: 'proto-change',
      mutation,
      approval: {
        decision: 'rejected',
        previewHash: preview.previewHash,
      },
    });
    expect(rejected).toEqual({
      applied: false,
      cancelled: true,
      decision: 'rejected',
      previewHash: preview.previewHash,
    });
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(initialTasks);
  });

  it('rejects stale previewHash with preview_hash_mismatch and applies cleanly with fresh approved preview', async () => {
    const mutation = {
      type: 'create' as const,
      id: '1.2',
      title: 'Second task',
      description: 'Add second task.',
      criteria: 'Tests pass.',
      group: 'Implementation',
    };

    const stalePreview = await previewOrgTaskMutation({
      cwd,
      change: 'proto-change',
      mutation,
    });

    // Concurrent external modification invalidates stalePreview.previewHash.
    const externallyEdited = initialTasks.replace('Initial criteria.', 'Modified criteria.');
    await fs.writeFile(tasksPath, externallyEdited, 'utf-8');

    await expect(
      applyOrgTaskMutationWithApproval({
        cwd,
        change: 'proto-change',
        mutation,
        approval: { decision: 'approved', previewHash: stalePreview.previewHash },
      })
    ).rejects.toMatchObject({
      name: 'HostAdapterProtocolError',
      code: 'preview_hash_mismatch',
    });
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(externallyEdited);

    // Re-preview and approve -> applies through CLI cleanly.
    const freshPreview = await previewOrgTaskMutation({
      cwd,
      change: 'proto-change',
      mutation,
    });
    const applied = await applyOrgTaskMutationWithApproval({
      cwd,
      change: 'proto-change',
      mutation,
      approval: { decision: 'approved', previewHash: freshPreview.previewHash },
    });
    expect(applied.applied).toBe(true);
    if (applied.applied) {
      expect(applied.changed).toBe(true);
      expect(applied.previewHash).toBe(freshPreview.previewHash);
    }
    const updatedDisk = await fs.readFile(tasksPath, 'utf-8');
    expect(updatedDisk).toContain(':TASK_ID: 1.2');
    expect(updatedDisk).toContain('** TODO Second task');
  });

  it('propagates CLI validation and file-lock error codes without silent fallback', async () => {
    // Real CLI validation failure (duplicate task ID) preserves structured CLI code.
    const duplicatePreview = await previewOrgTaskMutation({
      cwd,
      change: 'proto-change',
      mutation: {
        type: 'create',
        id: '1.1',
        title: 'Duplicate',
        criteria: 'Fails.',
        group: 'Implementation',
      },
    }).catch((error: unknown) => error);

    expect(duplicatePreview).toBeInstanceOf(HostAdapterProtocolError);
    expect((duplicatePreview as HostAdapterProtocolError).code).toBe('duplicate_task_id');

    // Lock failure from CLI executor propagates original file_locked code untouched.
    const lockedExecutor: HostAdapterCliExecutor = async () => ({
      exitCode: 1,
      stdout: JSON.stringify({
        status: [
          {
            severity: 'error',
            code: 'file_locked',
            message: 'Locked by another writer.',
            fix: 'Wait and retry.',
          },
        ],
      }),
      stderr: '',
    });

    await expect(
      previewOrgTaskMutation({
        cwd,
        change: 'proto-change',
        mutation: {
          type: 'create',
          id: '1.2',
          title: 'Locked test',
          criteria: 'Checks lock.',
        },
        executor: lockedExecutor,
      })
    ).rejects.toMatchObject({
      name: 'HostAdapterProtocolError',
      code: 'file_locked',
      message: 'Locked by another writer.',
      fix: 'Wait and retry.',
    });
  });

  it('supports single-call interactive orchestration with fresh confirmation per structural call and pre-apply verification', async () => {
    // 1. Cancellation aborts without calling verifyBeforeApply or modifying disk.
    let verifiedCount = 0;
    const cancelled = await executeOrgTaskMutationInteractive({
      cwd,
      change: 'proto-change',
      mutation: {
        type: 'create',
        id: '1.2',
        title: 'Cancelled interactive',
        criteria: 'Should not write.',
        group: 'Implementation',
      },
      confirm: async (preview) => ({
        decision: 'cancelled',
        previewHash: preview.previewHash,
        reason: 'Cancelled by user',
      }),
      verifyBeforeApply: () => {
        verifiedCount += 1;
      },
    });
    expect(cancelled).toMatchObject({
      applied: false,
      cancelled: true,
      decision: 'cancelled',
      reason: 'Cancelled by user',
    });
    expect(verifiedCount).toBe(0);
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(initialTasks);

    // 2. Post-confirmation verifyBeforeApply rejection aborts cleanly without mutating disk.
    await expect(
      executeOrgTaskMutationInteractive({
        cwd,
        change: 'proto-change',
        mutation: {
          type: 'create',
          id: '1.2',
          title: 'Aborted by guard',
          criteria: 'Should not write.',
          group: 'Implementation',
        },
        confirm: async (preview) => ({
          decision: 'approved',
          previewHash: preview.previewHash,
        }),
        verifyBeforeApply: () => {
          throw new Error('Current worktree changed after confirmation');
        },
      })
    ).rejects.toThrow('Current worktree changed after confirmation');
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(initialTasks);

    // 3. Returning mismatched previewHash fails with preview_hash_mismatch without mutating disk.
    await expect(
      executeOrgTaskMutationInteractive({
        cwd,
        change: 'proto-change',
        mutation: {
          type: 'create',
          id: '1.2',
          title: 'Hash mismatch',
          criteria: 'Should fail.',
          group: 'Implementation',
        },
        confirm: async () => ({
          decision: 'approved',
          previewHash: 'stale-or-mismatched-hash',
        }),
      })
    ).rejects.toMatchObject({
      name: 'HostAdapterProtocolError',
      code: 'preview_hash_mismatch',
    });
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(initialTasks);

    // 4. Two consecutive structural calls each require fresh confirmation (no approval reuse).
    let confirmCalls = 0;
    const first = await executeOrgTaskMutationInteractive({
      cwd,
      change: 'proto-change',
      mutation: {
        type: 'create',
        id: '1.2',
        title: 'First interactive task',
        criteria: 'First passes.',
        group: 'Implementation',
      },
      confirm: async (preview) => {
        confirmCalls += 1;
        return { decision: 'approved', previewHash: preview.previewHash };
      },
      verifyBeforeApply: () => {
        verifiedCount += 1;
      },
    });
    expect(first.applied).toBe(true);

    const second = await executeOrgTaskMutationInteractive({
      cwd,
      change: 'proto-change',
      mutation: {
        type: 'create',
        id: '1.3',
        title: 'Second interactive task',
        criteria: 'Second passes.',
        group: 'Implementation',
      },
      confirm: async (preview) => {
        confirmCalls += 1;
        return { decision: 'approved', previewHash: preview.previewHash };
      },
      verifyBeforeApply: () => {
        verifiedCount += 1;
      },
    });
    expect(second.applied).toBe(true);
    expect(confirmCalls).toBe(2);
    expect(verifiedCount).toBe(2);

    const diskAfter = await fs.readFile(tasksPath, 'utf-8');
    expect(diskAfter).toContain(':TASK_ID: 1.2');
    expect(diskAfter).toContain(':TASK_ID: 1.3');
  });

  it('executes structural mutations directly without confirmation via executeOrgTaskMutation while keeping stale previewHash checks', async () => {
    const mutation = {
      type: 'create' as const,
      id: '1.2',
      title: 'Direct adapter task',
      description: 'Written without human confirmation.',
      criteria: 'Direct execution succeeds.',
      group: 'Implementation',
    };

    const preview = await previewOrgTaskMutation({
      cwd,
      change: 'proto-change',
      mutation,
    });

    // External modification makes stale previewHash fail without writing.
    const edited = initialTasks.replace('Initial criteria.', 'Concurrent edit.');
    await fs.writeFile(tasksPath, edited, 'utf-8');
    await expect(
      executeOrgTaskMutation({
        cwd,
        change: 'proto-change',
        mutation,
        previewHash: preview.previewHash,
      })
    ).rejects.toMatchObject({
      name: 'HostAdapterProtocolError',
      code: 'preview_hash_mismatch',
    });
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(edited);

    // Direct execution without previewHash or human approval applies cleanly.
    const applied = await executeOrgTaskMutation({
      cwd,
      change: 'proto-change',
      mutation,
    });
    expect(applied.applied).toBe(true);
    expect(applied.changed).toBe(true);
    const updatedDisk = await fs.readFile(tasksPath, 'utf-8');
    expect(updatedDisk).toContain(':TASK_ID: 1.2');
    expect(updatedDisk).toContain('** TODO Direct adapter task');
  });
});
