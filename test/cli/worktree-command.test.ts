import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const CLI_ENTRY = path.resolve(process.cwd(), 'bin', 'openspec.js');

function runCli(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env
): { code: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [CLI_ENTRY, ...args], {
      cwd,
      encoding: 'utf8',
      env,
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

  function setupRepo(): { mainDir: string; worktreesRoot: string } {
    const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'openspec-wt-cli-')));
    tempDirs.push(base);
    const mainDir = path.join(base, 'repo');
    const worktreesRoot = path.join(base, 'worktrees');
    mkdirSync(worktreesRoot, { recursive: true });

    execFileSync('git', ['init', '-b', 'main', mainDir]);
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: mainDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: mainDir });
    writeFileSync(path.join(mainDir, 'README.md'), '# CLI Repo\n');
    execFileSync('git', ['add', 'README.md'], { cwd: mainDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: mainDir });
    return { mainDir, worktreesRoot };
  }

  it('parses add root/change/preset flags and hides the removed agent-dir flag', () => {
    const { mainDir, worktreesRoot } = setupRepo();
    mkdirSync(path.join(mainDir, 'openspec'), { recursive: true });
    writeFileSync(
      path.join(mainDir, 'openspec', 'config.yaml'),
      [
        'worktree:',
        '  remotePresets:',
        '    gpu:',
        '      host: gpu-box',
        '      mainCheckout: /srv/repo',
        '      worktreeBase: /srv/worktrees',
        '      gitRemote: origin',
        '',
      ].join('\n'),
    );

    const preview = runCli(mainDir, [
      'worktree',
      'add',
      'preset-cli',
      '--root',
      worktreesRoot,
      '--change',
      'demo-change',
      '--preset',
      'gpu',
      '--preview',
      '--json',
    ]);
    expect(preview.code).toBe(0);
    expect(JSON.parse(preview.stdout)).toMatchObject({
      preview: true,
      plan: {
        request: {
          task: 'preset-cli',
          root: worktreesRoot,
          change: 'demo-change',
          preset: 'gpu',
        },
      },
    });

    const help = runCli(mainDir, ['worktree', 'add', '--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).not.toContain('--agent-dir');
  });

  it('acquires, heartbeats, lists, and releases leases with conflict guidance', () => {
    const { mainDir } = setupRepo();
    const acquire = (sessionId: string) => runCli(mainDir, [
      'worktree',
      'lease',
      'acquire',
      '--session-id',
      sessionId,
      '--agent',
      'codex',
      '--pid',
      String(process.pid),
      '--mode',
      'write',
      '--change',
      'demo-change',
      '--json',
    ]);

    const holder = acquire('cli-holder');
    expect(holder.code).toBe(0);
    expect(JSON.parse(holder.stdout)).toMatchObject({
      acquired: true,
      lease: {
        sessionId: 'cli-holder',
        mode: 'write',
        change: 'demo-change',
        worktree: path.resolve(mainDir),
      },
    });

    const conflict = acquire('cli-contender');
    expect(conflict.code).not.toBe(0);
    expect(JSON.parse(conflict.stdout)).toMatchObject({
      acquired: false,
      conflict: {
        sessionId: 'cli-holder',
        dispatchHint: {
          target: path.resolve(mainDir),
          text: expect.stringContaining('subagent'),
        },
      },
    });

    const listed = runCli(mainDir, ['worktree', 'lease', 'list', '--json']);
    expect(listed.code).toBe(0);
    expect(JSON.parse(listed.stdout).leases).toHaveLength(1);

    const heartbeat = runCli(mainDir, [
      'worktree',
      'lease',
      'heartbeat',
      '--session-id',
      'cli-holder',
      '--ttl-ms',
      '60000',
      '--json',
    ]);
    expect(heartbeat.code).toBe(0);
    expect(JSON.parse(heartbeat.stdout).lease.sessionId).toBe('cli-holder');

    const released = runCli(mainDir, [
      'worktree',
      'lease',
      'release',
      '--session-id',
      'cli-holder',
      '--json',
    ]);
    expect(released.code).toBe(0);
    expect(JSON.parse(released.stdout)).toEqual({ released: true, sessionId: 'cli-holder' });

    const empty = runCli(mainDir, ['worktree', 'lease', 'list', '--json']);
    expect(JSON.parse(empty.stdout).leases).toEqual([]);

    const invalidMode = runCli(mainDir, [
      'worktree',
      'lease',
      'acquire',
      '--session-id',
      'cli-invalid',
      '--agent',
      'codex',
      '--mode',
      'rw',
      '--json',
    ]);
    expect(invalidMode.code).not.toBe(0);
    expect(JSON.parse(invalidMode.stdout).status[0].message).toContain('--mode must be "read" or "write"');
  });

  it('supports list, preview/yes add, remove, pairing-check, workspace, runtime, and archive-reminder', () => {
    const { mainDir, worktreesRoot } = setupRepo();

    const help = runCli(mainDir, ['worktree', '--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('remove-batch');
    expect(help.stdout).toContain('pairing-check');

    // Add without --yes or --preview refuses
    const denied = runCli(mainDir, ['worktree', 'add', 'cli-feat', '--root', worktreesRoot, '--json']);
    expect(denied.code).not.toBe(0);
    expect(JSON.parse(denied.stdout).status[0].message).toContain('--yes');

    // Preview succeeds without creating
    const preview = runCli(mainDir, [
      'worktree',
      'add',
      'cli-feat',
      '--root',
      worktreesRoot,
      '--preview',
      '--json',
    ]);
    expect(preview.code).toBe(0);
    const previewPayload = JSON.parse(preview.stdout);
    expect(previewPayload.preview).toBe(true);
    expect(existsSync(previewPayload.plan.root)).toBe(false);

    // Add with --yes creates worktree
    const created = runCli(mainDir, [
      'worktree',
      'add',
      'cli-feat',
      '--root',
      worktreesRoot,
      '--yes',
      '--json',
    ]);
    expect(created.code, created.stdout + created.stderr).toBe(0);
    const createdPayload = JSON.parse(created.stdout);
    expect(existsSync(createdPayload.created.root)).toBe(true);
    expect(createdPayload.dispatchHint).toMatchObject({
      target: path.resolve(createdPayload.created.root),
      text: expect.stringContaining('subagent'),
    });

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
    expect(JSON.parse(ws.stdout).dispatchHint).toMatchObject({
      target: path.resolve(mainDir),
      text: expect.stringContaining('subagent'),
    });

    // Archive reminder on linked worktree reminds; on main does not
    const mainRem = runCli(mainDir, ['worktree', 'archive-reminder', '--json']);
    expect(JSON.parse(mainRem.stdout).remind).toBe(false);
    const wtRem = runCli(createdPayload.created.root, ['worktree', 'archive-reminder', '--json']);
    expect(JSON.parse(wtRem.stdout).remind).toBe(true);

    // Runtime inspect sees the configuration saved by worktree add
    const rt = runCli(createdPayload.created.root, ['worktree', 'runtime', 'inspect', '--json']);
    expect(rt.code).toBe(0);
    expect(JSON.parse(rt.stdout).details.state).toBe('configured');

    const bundle = runCli(mainDir, [
      'worktree',
      'switch',
      'feat/cli-feat',
      '--format',
      'bundle',
      '--summary',
      'Continue in the new checkout',
      '--json',
    ]);
    expect(bundle.code).toBe(0);
    expect(JSON.parse(bundle.stdout)).toMatchObject({
      format: 'bundle',
      supported: true,
      recommendedDispatcher: expect.any(String),
      dispatchHint: {
        target: path.resolve(createdPayload.created.root),
        text: expect.stringContaining('subagent'),
      },
      bundle: {
        target: { path: createdPayload.created.root, branch: 'feat/cli-feat' },
        summary: 'Continue in the new checkout',
        dispatchHint: {
          target: path.resolve(createdPayload.created.root),
          text: expect.stringContaining('subagent'),
        },
        policy: { readOnly: true, inheritsApproval: false },
      },
    });

    if (process.platform === 'win32') {
      const refused = runCli(mainDir, ['worktree', 'remove', 'feat/cli-feat', '--yes', '--json']);
      expect(refused.code).not.toBe(0);
      expect(`${refused.stdout}${refused.stderr}`).toMatch(/local removal is unsupported on Windows/i);
      return;
    }

    // Remove without --yes fails; with --yes removes
    const rmDenied = runCli(mainDir, ['worktree', 'remove', 'feat/cli-feat', '--json']);
    expect(rmDenied.code).not.toBe(0);
    const rmOk = runCli(mainDir, ['worktree', 'remove', 'feat/cli-feat', '--yes', '--json']);
    expect(rmOk.code, rmOk.stdout + rmOk.stderr).toBe(0);
    expect(existsSync(createdPayload.created.root)).toBe(false);
  }, 60_000);

  it('resolves a switch without Orca and keeps the JSON contract', () => {
    const { mainDir, worktreesRoot } = setupRepo();
    const created = runCli(mainDir, ['worktree', 'add', 'switch-feat', '--root', worktreesRoot, '--yes', '--json']);
    expect(created.code, created.stdout + created.stderr).toBe(0);
    const linkedRoot = JSON.parse(created.stdout).created.root as string;

    // Strip Orca from the environment: resolving a switch must not need it.
    const strippedEnv: NodeJS.ProcessEnv = { ...process.env, PATH: '/usr/bin:/bin' };
    delete strippedEnv.ORCA_CLI_COMMAND;
    delete strippedEnv.ORCA_STRUCTURED_SESSION;
    delete strippedEnv.ORCA_AGENT_SESSION_ID;
    delete strippedEnv.ORCA_TERMINAL_HANDLE;

    const resolved = runCli(mainDir, ['worktree', 'switch', 'feat/switch-feat', '--json'], strippedEnv);
    expect(resolved.code, resolved.stdout + resolved.stderr).toBe(0);
    const payload = JSON.parse(resolved.stdout);
    expect(payload.switched).toBe(false);
    expect(payload.target.path).toBe(linkedRoot);
    expect(payload.target.record.branch).toBe('feat/switch-feat');
    expect(payload.note).toContain('Change directory');

    const unknown = runCli(mainDir, ['worktree', 'switch', 'feat/missing', '--json'], strippedEnv);
    expect(unknown.code).not.toBe(0);

    // An explicit handoff preview never launches anything, and reports Orca as unavailable.
    const handoff = runCli(
      mainDir,
      ['worktree', 'switch', 'feat/switch-feat', '--handoff', '--handoff-host', 'orca', '--preview', '--json'],
      strippedEnv
    );
    expect(handoff.code).not.toBe(0);
    expect(handoff.stdout + handoff.stderr).toMatch(/Orca/i);
  }, 30_000);

  it('hands the task to a visible Herdr Desktop terminal through the CLI', () => {
    const { mainDir, worktreesRoot } = setupRepo();
    const created = runCli(mainDir, ['worktree', 'add', 'switch-feat', '--root', worktreesRoot, '--yes', '--json']);
    expect(created.code, created.stdout + created.stderr).toBe(0);
    const linkedRoot = JSON.parse(created.stdout).created.root as string;

    const binDir = path.join(mainDir, 'fake-host-bin');
    mkdirSync(binDir, { recursive: true });
    const hc = path.join(binDir, 'hc');
    writeFileSync(
      hc,
      [
        '#!/bin/sh',
        'case "$1" in',
        '  get)',
        '    if [ "$2" = "t1" ]; then',
        `      echo '{"address":"t1","state":"live","labels":{"herdr.space":"sp-caller"},"status":{"app":"pi"}}'`,
        '    else',
        `      echo "{\\"address\\":\\"t2\\",\\"state\\":\\"live\\",\\"cwd\\":\\"$FAKE_TARGET\\",\\"keep\\":true,\\"die_with_parent\\":false,\\"labels\\":{\\"where\\":\\"openspec / wt-switch-feat\\"},\\"first_message\\":{\\"sent\\":true}}"`,
        '    fi',
        '    ;;',
        `  run) echo '{"address":"t2"}' ;;`,
        `  *) echo '{}' ;;`,
        'esac',
      ].join('\n')
    );
    chmodSync(hc, 0o755);
    const herdrApp = path.join(binDir, 'herdr-app');
    writeFileSync(
      herdrApp,
      ['#!/bin/sh', 'case "$2" in', `  terminal.keep) echo '{"tab":"tb1"}' ;;`, `  *) echo '{}' ;;`, 'esac'].join('\n')
    );
    chmodSync(herdrApp, 0o755);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: binDir + path.delimiter + (process.env.PATH ?? ''),
      HC_TERMINAL_ID: 't1',
      FAKE_TARGET: linkedRoot,
    };
    delete env.ORCA_STRUCTURED_SESSION;
    delete env.ORCA_AGENT_SESSION_ID;

    const preview = runCli(
      mainDir,
      ['worktree', 'switch', 'feat/switch-feat', '--handoff', '--handoff-host', 'herdr-desktop', '--preview', '--json'],
      env
    );
    expect(preview.code, preview.stdout + preview.stderr).toBe(0);
    const previewPayload = JSON.parse(preview.stdout);
    expect(previewPayload.preview).toBe(true);
    expect(previewPayload.handoff.backend).toBe('herdr-desktop');
    expect(previewPayload.handoff.plan.runArgv).toContain('--no-parent');

    const launched = runCli(
      mainDir,
      [
        'worktree',
        'switch',
        'feat/switch-feat',
        '--handoff',
        '--handoff-host',
        'herdr-desktop',
        '--handoff-agent',
        'sh',
        '--summary',
        'Resume the failing test',
        '--yes',
        '--json',
      ],
      env
    );
    expect(launched.code, launched.stdout + launched.stderr).toBe(0);
    const payload = JSON.parse(launched.stdout);
    expect(payload.handoff).toMatchObject({
      backend: 'herdr-desktop',
      name: 'wt-switch-feat',
      terminal: 't2',
      tab: 'tb1',
      space: 'sp-caller',
      briefDelivered: true,
    });
  }, 30_000);
});
