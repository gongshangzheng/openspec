import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const CLI_ENTRY = path.resolve(process.cwd(), 'bin', 'openspec.js');

function runCli(cwd: string, args: string[]): { code: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [CLI_ENTRY, ...args], {
      cwd,
      encoding: 'utf8',
    });
    return { code: 0, stdout, stderr: '' };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    return {
      code: err.status ?? 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? '',
    };
  }
}

describe('openspec worktree CLI command', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupRepo(): { mainDir: string; agentDir: string } {
    const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'openspec-wt-cli-')));
    tempDirs.push(base);
    const mainDir = path.join(base, 'repo');
    const agentDir = path.join(base, 'agent');
    const worktreesRoot = path.join(base, 'worktrees');
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(worktreesRoot, { recursive: true });
    writeFileSync(path.join(agentDir, 'pi-worktree.json'), JSON.stringify({ worktreeRoot: worktreesRoot }));

    execFileSync('git', ['init', '-b', 'main', mainDir]);
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: mainDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: mainDir });
    writeFileSync(path.join(mainDir, 'README.md'), '# CLI Repo\n');
    execFileSync('git', ['add', 'README.md'], { cwd: mainDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: mainDir });
    return { mainDir, agentDir };
  }

  it('supports list, preview/yes add, remove, pairing-check, workspace, runtime, and archive-reminder', () => {
    const { mainDir, agentDir } = setupRepo();

    const help = runCli(mainDir, ['worktree', '--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('remove-batch');
    expect(help.stdout).toContain('pairing-check');

    // Add without --yes or --preview refuses
    const denied = runCli(mainDir, ['worktree', 'add', 'cli-feat', '--agent-dir', agentDir, '--json']);
    expect(denied.code).not.toBe(0);
    expect(JSON.parse(denied.stdout).status[0].message).toContain('--yes');

    // Preview succeeds without creating
    const preview = runCli(mainDir, ['worktree', 'add', 'cli-feat', '--agent-dir', agentDir, '--preview', '--json']);
    expect(preview.code).toBe(0);
    const previewPayload = JSON.parse(preview.stdout);
    expect(previewPayload.preview).toBe(true);
    expect(existsSync(previewPayload.plan.root)).toBe(false);

    // Add with --yes creates worktree
    const created = runCli(mainDir, ['worktree', 'add', 'cli-feat', '--agent-dir', agentDir, '--yes', '--json']);
    expect(created.code, created.stdout + created.stderr).toBe(0);
    const createdPayload = JSON.parse(created.stdout);
    expect(existsSync(createdPayload.created.root)).toBe(true);

    // List sees 2 checkouts
    const listed = runCli(mainDir, ['worktree', 'list', '--json']);
    expect(listed.code).toBe(0);
    expect(JSON.parse(listed.stdout).worktrees).toHaveLength(2);

    // Pairing-check lists unconfigured status cleanly
    const pairing = runCli(mainDir, ['worktree', 'pairing-check', '--json']);
    expect(pairing.code).toBe(0);
    expect(JSON.parse(pairing.stdout).rows).toHaveLength(2);

    // Workspace on main reports protectedBranch=true
    const ws = runCli(mainDir, ['worktree', 'workspace', '--json']);
    expect(ws.code).toBe(0);
    expect(JSON.parse(ws.stdout).protectedBranch).toBe(true);

    // Archive reminder on linked worktree reminds; on main does not
    const mainRem = runCli(mainDir, ['worktree', 'archive-reminder', '--json']);
    expect(JSON.parse(mainRem.stdout).remind).toBe(false);
    const wtRem = runCli(createdPayload.created.root, ['worktree', 'archive-reminder', '--json']);
    expect(JSON.parse(wtRem.stdout).remind).toBe(true);

    // Runtime inspect works and reports unconfigured cleanly
    const rt = runCli(createdPayload.created.root, ['worktree', 'runtime', 'inspect', '--json']);
    expect(rt.code).toBe(0);
    expect(JSON.parse(rt.stdout).details.state).toBe('unconfigured');

    // Remove without --yes fails; with --yes removes
    const rmDenied = runCli(mainDir, ['worktree', 'remove', 'feat/cli-feat', '--json']);
    expect(rmDenied.code).not.toBe(0);
    const rmOk = runCli(mainDir, ['worktree', 'remove', 'feat/cli-feat', '--yes', '--json']);
    if (process.platform === 'darwin') {
      expect(rmOk.code, rmOk.stdout + rmOk.stderr).toBe(0);
      expect(existsSync(createdPayload.created.root)).toBe(false);
    } else {
      expect(rmOk.code).not.toBe(0);
      expect(rmOk.stdout + rmOk.stderr).toContain('local removal is unsupported');
      expect(existsSync(createdPayload.created.root)).toBe(true);
    }
  }, 30_000);
});
