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

  // These simulate POSIX host CLIs (sh scripts on PATH); Windows has no sh.
  it.skipIf(process.platform === 'win32')('resolves a switch without Orca and keeps the JSON contract', () => {
    const { mainDir, agentDir } = setupRepo();
    const created = runCli(mainDir, ['worktree', 'add', 'switch-feat', '--agent-dir', agentDir, '--yes', '--json']);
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
    // On Linux the observation gate can refuse before the Orca check runs;
    // both are valid reasons a preview must not launch anything.
    expect(handoff.stdout + handoff.stderr).toMatch(/Orca|agent_observation_unavailable/i);
  }, 30_000);

  // These simulate POSIX host CLIs (sh scripts on PATH); Windows has no sh.
  it.skipIf(process.platform === 'win32')('hands the task to a visible Herdr Desktop terminal through the CLI', () => {
    const { mainDir, agentDir } = setupRepo();
    const created = runCli(mainDir, ['worktree', 'add', 'switch-feat', '--agent-dir', agentDir, '--yes', '--json']);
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
        '  ls) echo \'{"terminals":[]}\' ;;',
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

  // These simulate POSIX host CLIs (sh scripts on PATH); Windows has no sh.
  it.skipIf(process.platform === 'win32')('reports visible peers and their absence through worktree agents', () => {
    const { mainDir, agentDir } = setupRepo();
    const binDir = path.join(mainDir, 'fake-hc-bin');
    mkdirSync(binDir, { recursive: true });
    const hc = path.join(binDir, 'hc');
    writeFileSync(
      hc,
      [
        '#!/bin/sh',
        'case "$1" in',
        `  ls) echo '{"terminals":[{"address":"t9","agent":"codex","status":"working"}]}' ;;`,
        '  get) echo "{\\"address\\":\\"t9\\",\\"foreground\\":{\\"cwd\\":\\"$FAKE_PEER_CWD\\"}}" ;;',
        `  *) echo '{}' ;;`,
        'esac',
      ].join('\n')
    );
    chmodSync(hc, 0o755);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: binDir + path.delimiter + (process.env.PATH ?? ''),
      FAKE_PEER_CWD: mainDir,
    };
    // Isolate the observation from the developer's own host session.
    for (const key of [
      'HC_TERMINAL_ID',
      'HERDR_ENV',
      'HERDR_PANE_ID',
      'ORCA_CLI_COMMAND',
      'ORCA_STRUCTURED_SESSION',
      'ORCA_AGENT_SESSION_ID',
      'ORCA_TERMINAL_HANDLE',
    ]) {
      delete env[key];
    }

    const full = runCli(mainDir, ['worktree', 'agents', '--json'], env);
    expect(full.code, full.stdout + full.stderr).toBe(0);
    const payload = JSON.parse(full.stdout);
    // The Orca source reports partial with no Orca session, so the combined
    // state is partial even though Herdr answered completely.
    expect(['observed', 'partial']).toContain(payload.observation.state);
    expect(payload.peerCount).toBe(1);
    expect(payload.peers[0]).toMatchObject({ agent: 'codex', relation: 'same-worktree' });

    const selfOnly = runCli(mainDir, ['worktree', 'agents', '--json', '--self-address', 't9'], env);
    expect(selfOnly.code, selfOnly.stdout + selfOnly.stderr).toBe(0);
    expect(JSON.parse(selfOnly.stdout).peerCount).toBe(0);

    const brief = runCli(mainDir, ['worktree', 'agents', '--brief'], env);
    expect(brief.code, brief.stderr).toBe(0);
    expect(brief.stdout.trim().split('\n')).toHaveLength(1);
    expect(brief.stdout).toContain('1');

    // Without a host CLI the observation cannot be made and that is an error, not silence.
    const blindEnv: NodeJS.ProcessEnv = { ...env, PATH: '/usr/bin:/bin' };
    const blind = runCli(mainDir, ['worktree', 'agents', '--json'], blindEnv);
    expect(blind.code).not.toBe(0);
    const blindPayload = JSON.parse(blind.stdout);
    expect(blindPayload.observation.state).toBe('unknown');
    expect(blindPayload.status[0].code).toBe('agent_observation_unavailable');
  }, 30_000);

  // These simulate POSIX host CLIs (sh scripts on PATH); Windows has no sh.
  it.skipIf(process.platform === 'win32')('refuses to hand off into an occupied worktree unless explicitly allowed', () => {
    const { mainDir, agentDir } = setupRepo();
    const created = runCli(mainDir, ['worktree', 'add', 'busy-feat', '--agent-dir', agentDir, '--yes', '--json']);
    expect(created.code, created.stdout + created.stderr).toBe(0);
    const linkedRoot = JSON.parse(created.stdout).created.root as string;

    const binDir = path.join(mainDir, 'fake-busy-bin');
    mkdirSync(binDir, { recursive: true });
    const hc = path.join(binDir, 'hc');
    writeFileSync(
      hc,
      [
        '#!/bin/sh',
        'case "$1" in',
        `  ls) echo '{"terminals":[{"address":"t9","agent":"codex","status":"working"}]}' ;;`,
        '  get)',
        '    if [ "$2" = "t9" ]; then',
        `      echo "{\\"address\\":\\"t9\\",\\"foreground\\":{\\"cwd\\":\\"$FAKE_PEER_CWD\\"}}"`,
        '    elif [ "$2" = "t1" ]; then',
        `      echo '{"address":"t1","state":"live","labels":{"herdr.space":"sp-caller"},"status":{"app":"pi"}}'`,
        '    else',
        `      echo "{\\"address\\":\\"t2\\",\\"state\\":\\"live\\",\\"cwd\\":\\"$FAKE_TARGET\\",\\"keep\\":true,\\"die_with_parent\\":false,\\"labels\\":{\\"where\\":\\"openspec / wt\\"},\\"first_message\\":{\\"sent\\":true}}"`,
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
      FAKE_PEER_CWD: linkedRoot,
      FAKE_TARGET: linkedRoot,
    };
    for (const key of ['HERDR_ENV', 'HERDR_PANE_ID', 'ORCA_CLI_COMMAND', 'ORCA_STRUCTURED_SESSION', 'ORCA_AGENT_SESSION_ID', 'ORCA_TERMINAL_HANDLE']) {
      delete env[key];
    }

    const blocked = runCli(
      mainDir,
      ['worktree', 'switch', 'feat/busy-feat', '--handoff', '--handoff-host', 'herdr-desktop', '--handoff-agent', 'sh', '--yes', '--json'],
      env
    );
    expect(blocked.code).not.toBe(0);
    const blockedPayload = JSON.parse(blocked.stdout);
    expect(blockedPayload.status[0].code).toBe('shared_directory_busy');
    expect(blockedPayload.status[0].message).toContain('codex');

    const allowed = runCli(
      mainDir,
      ['worktree', 'switch', 'feat/busy-feat', '--handoff', '--handoff-host', 'herdr-desktop', '--handoff-agent', 'sh', '--allow-busy', '--yes', '--json'],
      env
    );
    expect(allowed.code, allowed.stdout + allowed.stderr).toBe(0);
    expect(JSON.parse(allowed.stdout).handoff.peers).toBe(1);

    const blindEnv: NodeJS.ProcessEnv = { ...env, PATH: '/usr/bin:/bin' };
    const blind = runCli(
      mainDir,
      ['worktree', 'switch', 'feat/busy-feat', '--handoff', '--handoff-host', 'herdr-desktop', '--handoff-agent', 'sh', '--yes', '--json'],
      blindEnv
    );
    expect(blind.code).not.toBe(0);
    expect(JSON.parse(blind.stdout).status[0].code).toBe('agent_observation_unavailable');
  }, 60_000);
});
