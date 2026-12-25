import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureCliBuilt, runCLI } from '../helpers/run-cli.js';
import { snapshotDirectory } from '../helpers/fs-snapshot.js';

const ROOT_ID = '11111111-1111-4111-8111-111111111111';
const COMMAND_NODE_ID = '22222222-2222-4222-8222-222222222222';
const AGENT_NODE_ID = '33333333-3333-4333-8333-333333333333';

const NIGHTLY_AUTO = [
  '#+TITLE: Nightly Check',
  '#+TODO: TODO DOING | DONE CANCELLED',
  '',
  '* Nightly Check',
  ':PROPERTIES:',
  `:ID: ${ROOT_ID}`,
  ':TRIGGER: cron 0 2 * * *',
  ':ENABLED: true',
  ':END:',
  '',
  '** TODO Run check script',
  ':PROPERTIES:',
  `:ID: ${COMMAND_NODE_ID}`,
  ':KIND: command',
  ':CMD: scripts/check.sh',
  ':END:',
  '',
  '** TODO Summarize failures',
  ':PROPERTIES:',
  `:ID: ${AGENT_NODE_ID}`,
  ':KIND: agent',
  ':END:',
  '',
].join('\n');

describe('tspec automation CLI', () => {
  let cwd: string;
  let autoFile: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-automation-cli-'));
    await fs.mkdir(path.join(cwd, 'tspec', 'specs'), { recursive: true });
    await fs.mkdir(path.join(cwd, 'tspec', 'automations', 'nightly-check', 'scripts'), {
      recursive: true,
    });
    autoFile = path.join(cwd, 'tspec', 'automations', 'nightly-check', 'auto.org');
    await fs.writeFile(autoFile, NIGHTLY_AUTO, 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('lists automations in human and JSON modes', async () => {
    const before = snapshotDirectory(path.join(cwd, 'tspec'));
    const json = await runCLI(['automation', 'list', '--json'], { cwd });
    expect(json.exitCode, json.stderr).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual([
      {
        id: 'nightly-check',
        path: 'tspec/automations/nightly-check/auto.org',
        title: 'Nightly Check',
        trigger: { kind: 'cron', expression: '0 2 * * *' },
        enabled: true,
        nodeCount: 2,
      },
    ]);

    const text = await runCLI(['automation', 'list'], { cwd });
    expect(text.exitCode, text.stderr).toBe(0);
    expect(text.stdout).toContain(
      'nightly-check: Nightly Check (cron 0 2 * * *, enabled, 2 nodes)'
    );
    expect(snapshotDirectory(path.join(cwd, 'tspec'))).toEqual(before);
  });

  it('returns empty structures for an absent automations directory and a node-less automation', async () => {
    await fs.rm(path.join(cwd, 'tspec', 'automations'), { recursive: true, force: true });
    const text = await runCLI(['automation', 'list'], { cwd });
    expect(text.exitCode, text.stderr).toBe(0);
    expect(text.stdout).toBe('No automations found\n');

    const json = await runCLI(['automation', 'list', '--json'], { cwd });
    expect(json.exitCode, json.stderr).toBe(0);
    expect(json.stdout).toBe('[]\n');

    const idleAuto = path.join(cwd, 'tspec', 'automations', 'idle-check', 'auto.org');
    await fs.mkdir(path.dirname(idleAuto), { recursive: true });
    await fs.writeFile(
      idleAuto,
      [
        '* Idle Check',
        ':PROPERTIES:',
        `:ID: ${ROOT_ID}`,
        ':TRIGGER: event change.archived',
        ':ENABLED: false',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );

    const idleList = await runCLI(['automation', 'list', '--json'], { cwd });
    expect(idleList.exitCode, idleList.stderr).toBe(0);
    expect(JSON.parse(idleList.stdout)).toEqual([
      {
        id: 'idle-check',
        path: 'tspec/automations/idle-check/auto.org',
        title: 'Idle Check',
        trigger: { kind: 'event', event: 'change.archived' },
        enabled: false,
        nodeCount: 0,
      },
    ]);

    const idleShow = await runCLI(['automation', 'show', 'idle-check', '--json'], { cwd });
    expect(idleShow.exitCode, idleShow.stderr).toBe(0);
    const idlePayload = JSON.parse(idleShow.stdout);
    expect(Object.keys(idlePayload)).toEqual([
      'id',
      'path',
      'definitionId',
      'title',
      'trigger',
      'enabled',
      'nodeCount',
      'nodes',
    ]);
    expect(idlePayload).toMatchObject({ nodeCount: 0, nodes: [] });

    const idleText = await runCLI(['automation', 'show', 'idle-check'], { cwd });
    expect(idleText.exitCode, idleText.stderr).toBe(0);
    expect(idleText.stdout).toContain('Nodes (0):\n  (none)\n');
  });

  it('shows a compact automation by default and expands properties with --full', async () => {
    const compact = await runCLI(['automation', 'show', 'nightly-check', '--json'], { cwd });
    expect(compact.exitCode, compact.stderr).toBe(0);
    expect(JSON.parse(compact.stdout)).toEqual({
      id: 'nightly-check',
      path: 'tspec/automations/nightly-check/auto.org',
      definitionId: ROOT_ID,
      title: 'Nightly Check',
      trigger: { kind: 'cron', expression: '0 2 * * *' },
      enabled: true,
      nodeCount: 2,
      nodes: [
        { id: COMMAND_NODE_ID, title: 'Run check script', keyword: 'TODO', line: 11 },
        { id: AGENT_NODE_ID, title: 'Summarize failures', keyword: 'TODO', line: 18 },
      ],
    });

    const full = await runCLI(['automation', 'show', 'nightly-check', '--full', '--json'], { cwd });
    expect(full.exitCode, full.stderr).toBe(0);
    const fullPayload = JSON.parse(full.stdout);
    expect(fullPayload.properties).toEqual({
      ID: ROOT_ID,
      TRIGGER: 'cron 0 2 * * *',
      ENABLED: 'true',
    });
    expect(fullPayload.nodes[0].properties).toEqual({
      ID: COMMAND_NODE_ID,
      KIND: 'command',
      CMD: 'scripts/check.sh',
    });

    const compactText = await runCLI(['automation', 'show', 'nightly-check'], { cwd });
    expect(compactText.exitCode, compactText.stderr).toBe(0);
    expect(compactText.stdout).toContain('Trigger: cron 0 2 * * *');
    expect(compactText.stdout).toContain('Enabled: true');
    expect(compactText.stdout).toContain(`  ${COMMAND_NODE_ID}: Run check script`);
    expect(compactText.stdout).not.toContain(':CMD:');

    const fullText = await runCLI(['automation', 'show', 'nightly-check', '--full'], { cwd });
    expect(fullText.exitCode, fullText.stderr).toBe(0);
    expect(fullText.stdout).toContain('  :TRIGGER: cron 0 2 * * *');
    expect(fullText.stdout).toContain('    :CMD: scripts/check.sh');
  });

  it('reports property path, line, and property name for invalid definitions', async () => {
    const broken = NIGHTLY_AUTO.replace(':TRIGGER: cron 0 2 * * *', ':TRIGGER: every day');
    await fs.writeFile(autoFile, broken, 'utf-8');
    const expectedMessage =
      'tspec/automations/nightly-check/auto.org:7: invalid :TRIGGER: value "every day": expected "cron <5 fields>" or "event <event-name>"';

    const text = await runCLI(['automation', 'show', 'nightly-check'], { cwd });
    expect(text.exitCode).toBe(1);
    expect(text.stdout).toBe('');
    expect(text.stderr).toBe(`✖ Error: ${expectedMessage}\n`);

    const json = await runCLI(['automation', 'show', 'nightly-check', '--json'], { cwd });
    expect(json.exitCode).toBe(1);
    expect(json.stderr).toBe('');
    const payload = JSON.parse(json.stdout);
    expect(Object.keys(payload)).toEqual(['automation', 'status']);
    expect(payload.automation).toBeNull();
    expect(payload.status).toEqual([
      { severity: 'error', code: 'automation_error', message: expectedMessage },
    ]);

    const list = await runCLI(['automation', 'list', '--json'], { cwd });
    expect(list.exitCode).toBe(1);
    const listPayload = JSON.parse(list.stdout);
    expect(Object.keys(listPayload)).toEqual(['automations', 'root', 'status']);
    expect(listPayload.automations).toEqual([]);
    expect(listPayload.root).toBeNull();
    expect(listPayload.status).toEqual([
      { severity: 'error', code: 'automation_error', message: expectedMessage },
    ]);
  });

  it('rejects child :ENABLED: declarations and non-boolean switches', async () => {
    const childEnabled = NIGHTLY_AUTO.replace(':KIND: command', ':KIND: command\n:ENABLED: false');
    await fs.writeFile(autoFile, childEnabled, 'utf-8');
    const child = await runCLI(['automation', 'show', 'nightly-check'], { cwd });
    expect(child.exitCode).toBe(1);
    expect(child.stderr).toContain('auto.org:15:');
    expect(child.stderr).toContain(':ENABLED: is only allowed on the root heading');

    const nonBoolean = NIGHTLY_AUTO.replace(':ENABLED: true', ':ENABLED: yes');
    await fs.writeFile(autoFile, nonBoolean, 'utf-8');
    const enabled = await runCLI(['automation', 'show', 'nightly-check'], { cwd });
    expect(enabled.exitCode).toBe(1);
    expect(enabled.stderr).toContain('auto.org:8:');
    expect(enabled.stderr).toContain('invalid :ENABLED: value "yes"');
  });

  it('rejects invalid auto ids with the reason only', async () => {
    const invalidId = await runCLI(['automation', 'show', 'Nightly-Check', '--json'], { cwd });
    expect(invalidId.exitCode).toBe(1);
    expect(invalidId.stderr).toBe('');
    const invalidIdPayload = JSON.parse(invalidId.stdout);
    expect(Object.keys(invalidIdPayload)).toEqual(['automation', 'status']);
    expect(invalidIdPayload.automation).toBeNull();
    expect(invalidIdPayload.status).toEqual([
      {
        severity: 'error',
        code: 'automation_error',
        message:
          'Invalid automation id "Nightly-Check": must be lowercase kebab-case without path separators or traversal segments.',
      },
    ]);

    const traversal = await runCLI(['automation', 'show', '../outside'], { cwd });
    expect(traversal.exitCode).toBe(1);
    expect(traversal.stdout).toBe('');
    expect(traversal.stderr).toBe(
      '✖ Error: Invalid automation id "../outside": must be lowercase kebab-case without path separators or traversal segments.\n'
    );

    await fs.mkdir(path.join(cwd, 'tspec', 'automations', 'Nightly'), { recursive: true });
    await fs.writeFile(
      path.join(cwd, 'tspec', 'automations', 'Nightly', 'auto.org'),
      NIGHTLY_AUTO,
      'utf-8'
    );
    const onDisk = await runCLI(['automation', 'show', 'Nightly', '--json'], { cwd });
    expect(onDisk.exitCode).toBe(1);
    expect(onDisk.stderr).toBe('');
    const onDiskPayload = JSON.parse(onDisk.stdout);
    expect(Object.keys(onDiskPayload)).toEqual(['automation', 'status']);
    expect(onDiskPayload.status).toEqual([
      {
        severity: 'error',
        code: 'automation_error',
        message:
          'Invalid automation id "Nightly": must be lowercase kebab-case without path separators or traversal segments.',
      },
    ]);
    expect(onDiskPayload.status[0].message).not.toContain('tspec/automations/Nightly');
    expect(onDiskPayload.status[0].message).not.toMatch(/:\d+: /);

    const onDiskHuman = await runCLI(['automation', 'show', 'Nightly'], { cwd });
    expect(onDiskHuman.exitCode).toBe(1);
    expect(onDiskHuman.stdout).toBe('');
    expect(onDiskHuman.stderr).toBe(
      '✖ Error: Invalid automation id "Nightly": must be lowercase kebab-case without path separators or traversal segments.\n'
    );

    const scanned = await runCLI(['automation', 'list', '--json'], { cwd });
    expect(scanned.exitCode).toBe(1);
    expect(JSON.parse(scanned.stdout).status).toEqual([
      {
        severity: 'error',
        code: 'automation_error',
        message:
          'tspec/automations/Nightly: invalid automation directory name "Nightly": must be lowercase kebab-case without path separators or traversal segments',
      },
    ]);
  });

  it('reports directory and missing-file errors with a path and reason but no line number', async () => {
    await fs.mkdir(path.join(cwd, 'tspec', 'automations', 'Nightly'), { recursive: true });
    const invalidDir = await runCLI(['automation', 'list', '--json'], { cwd });
    expect(invalidDir.exitCode).toBe(1);
    const invalidDirPayload = JSON.parse(invalidDir.stdout);
    expect(Object.keys(invalidDirPayload)).toEqual(['automations', 'root', 'status']);
    expect(invalidDirPayload.automations).toEqual([]);
    expect(invalidDirPayload.root).toBeNull();
    const invalidDirMessage =
      'tspec/automations/Nightly: invalid automation directory name "Nightly": must be lowercase kebab-case without path separators or traversal segments';
    expect(invalidDirPayload.status).toEqual([
      { severity: 'error', code: 'automation_error', message: invalidDirMessage },
    ]);
    expect(invalidDirMessage).not.toMatch(/:\d+: /);
    await fs.rm(path.join(cwd, 'tspec', 'automations', 'Nightly'), { recursive: true });

    await fs.rm(autoFile);
    const missingList = await runCLI(['automation', 'list', '--json'], { cwd });
    expect(missingList.exitCode).toBe(1);
    const missingMessage =
      "tspec/automations/nightly-check/auto.org: automation 'nightly-check' is missing auto.org";
    expect(JSON.parse(missingList.stdout).status).toEqual([
      { severity: 'error', code: 'automation_error', message: missingMessage },
    ]);
    expect(missingMessage).not.toMatch(/:\d+: /);

    const missingShow = await runCLI(['automation', 'show', 'nightly-check', '--json'], { cwd });
    expect(missingShow.exitCode).toBe(1);
    const missingShowPayload = JSON.parse(missingShow.stdout);
    expect(Object.keys(missingShowPayload)).toEqual(['automation', 'status']);
    expect(missingShowPayload.automation).toBeNull();
    expect(missingShowPayload.status).toEqual([
      { severity: 'error', code: 'automation_error', message: missingMessage },
    ]);

    const missingHuman = await runCLI(['automation', 'show', 'nightly-check'], { cwd });
    expect(missingHuman.exitCode).toBe(1);
    expect(missingHuman.stdout).toBe('');
    expect(missingHuman.stderr).toBe(`✖ Error: ${missingMessage}\n`);
  });

  it('reports a non-directory entry with the same relative path for list and show, including the built loader', async () => {
    await fs.writeFile(path.join(cwd, 'tspec', 'automations', 'notes'), 'x\n', 'utf-8');
    const expectedMessage =
      'tspec/automations/notes: unexpected entry "notes": automations are directories containing auto.org';

    const listText = await runCLI(['automation', 'list'], { cwd });
    expect(listText.exitCode).toBe(1);
    expect(listText.stdout).toBe('');
    expect(listText.stderr).toBe(`✖ Error: ${expectedMessage}\n`);

    const showText = await runCLI(['automation', 'show', 'notes'], { cwd });
    expect(showText.exitCode).toBe(1);
    expect(showText.stdout).toBe('');
    expect(showText.stderr).toBe(`✖ Error: ${expectedMessage}\n`);

    const listJson = await runCLI(['automation', 'list', '--json'], { cwd });
    expect(listJson.exitCode).toBe(1);
    expect(listJson.stderr).toBe('');
    const listPayload = JSON.parse(listJson.stdout);
    expect(Object.keys(listPayload)).toEqual(['automations', 'root', 'status']);
    expect(listPayload.automations).toEqual([]);
    expect(listPayload.root).toBeNull();
    expect(listPayload.status).toEqual([
      { severity: 'error', code: 'automation_error', message: expectedMessage },
    ]);

    const showJson = await runCLI(['automation', 'show', 'notes', '--json'], { cwd });
    expect(showJson.exitCode).toBe(1);
    expect(showJson.stderr).toBe('');
    const showPayload = JSON.parse(showJson.stdout);
    expect(Object.keys(showPayload)).toEqual(['automation', 'status']);
    expect(showPayload.automation).toBeNull();
    expect(showPayload.status).toEqual([
      { severity: 'error', code: 'automation_error', message: expectedMessage },
    ]);

    for (const message of [expectedMessage, listPayload.status[0].message, showPayload.status[0].message]) {
      expect(message).not.toMatch(/:\d+: /);
      expect(message).not.toContain(cwd);
      expect(message).not.toContain('ENOTDIR');
      expect(message).not.toContain('is missing auto.org');
    }

    await ensureCliBuilt();
    const modulePath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '..',
      '..',
      'dist',
      'core',
      'automation.js'
    );
    const distModule = (await import(pathToFileURL(modulePath).href)) as {
      listAutomations: (checkoutRoot: string) => Promise<{
        automations: Array<{ id: string }>;
        issues: Array<{ level: string; path: string; message: string }>;
      }>;
      loadAutomation: (checkoutRoot: string, autoId: string) => Promise<unknown>;
    };

    const listed = await distModule.listAutomations(cwd);
    expect(listed.automations.map((item) => item.id)).toEqual(['nightly-check']);
    expect(listed.issues).toEqual([
      {
        level: 'ERROR',
        path: 'tspec/automations/notes',
        message: 'unexpected entry "notes": automations are directories containing auto.org',
      },
    ]);
    await expect(distModule.loadAutomation(cwd, 'notes')).rejects.toThrow(expectedMessage);
    const loadError = await distModule.loadAutomation(cwd, 'notes').catch(
      (error: Error) => error
    );
    expect(loadError.message).toBe(expectedMessage);
    expect(loadError.message).not.toContain(cwd);
  });

  it('surfaces other I/O errors from the loader instead of contract messages', async () => {
    const unreadableAuto = path.join(cwd, 'tspec', 'automations', 'broken-io', 'auto.org');
    await fs.mkdir(unreadableAuto, { recursive: true });

    await ensureCliBuilt();
    const modulePath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '..',
      '..',
      'dist',
      'core',
      'automation.js'
    );
    const distModule = (await import(pathToFileURL(modulePath).href)) as {
      loadAutomation: (checkoutRoot: string, autoId: string) => Promise<unknown>;
    };

    const error = await distModule.loadAutomation(cwd, 'broken-io').catch(
      (caught: NodeJS.ErrnoException) => caught
    );
    expect(error.code).toBe('EISDIR');
    expect(error.message).not.toContain('is missing auto.org');
    expect(error.message).not.toContain('unexpected entry');

    const cli = await runCLI(['automation', 'show', 'broken-io', '--json'], { cwd });
    expect(cli.exitCode).toBe(1);
    expect(cli.stderr).toBe('');
    const message = JSON.parse(cli.stdout).status[0].message as string;
    expect(message).toMatch(/EISDIR|directory/);
    expect(message).not.toContain('is missing auto.org');
    expect(message).not.toContain('unexpected entry');
    expect(message).not.toContain('Invalid automation id');
  });

  it('reports dangling symbolic links as unexpected entries and keeps valid and escaping link rules', async () => {
    const automationsDir = path.join(cwd, 'tspec', 'automations');
    await fs.symlink(
      path.join(automationsDir, 'missing-target'),
      path.join(automationsDir, 'broken')
    );
    const expectedMessage =
      'tspec/automations/broken: unexpected entry "broken": automations are directories containing auto.org';

    const listText = await runCLI(['automation', 'list'], { cwd });
    expect(listText.exitCode).toBe(1);
    expect(listText.stdout).toBe('');
    expect(listText.stderr).toBe(`✖ Error: ${expectedMessage}\n`);
    expect(listText.stderr).not.toContain(cwd);
    expect(listText.stderr).not.toContain('Cannot verify dangling symbolic link');
    expect(listText.stderr).not.toContain('ENOENT');

    const showText = await runCLI(['automation', 'show', 'broken'], { cwd });
    expect(showText.exitCode).toBe(1);
    expect(showText.stdout).toBe('');
    expect(showText.stderr).toBe(`✖ Error: ${expectedMessage}\n`);

    const listJson = await runCLI(['automation', 'list', '--json'], { cwd });
    expect(listJson.exitCode).toBe(1);
    expect(listJson.stderr).toBe('');
    const listPayload = JSON.parse(listJson.stdout);
    expect(Object.keys(listPayload)).toEqual(['automations', 'root', 'status']);
    expect(listPayload.automations).toEqual([]);
    expect(listPayload.root).toBeNull();
    expect(listPayload.status).toEqual([
      { severity: 'error', code: 'automation_error', message: expectedMessage },
    ]);

    const showJson = await runCLI(['automation', 'show', 'broken', '--json'], { cwd });
    expect(showJson.exitCode).toBe(1);
    expect(showJson.stderr).toBe('');
    const showPayload = JSON.parse(showJson.stdout);
    expect(Object.keys(showPayload)).toEqual(['automation', 'status']);
    expect(showPayload.automation).toBeNull();
    expect(showPayload.status).toEqual([
      { severity: 'error', code: 'automation_error', message: expectedMessage },
    ]);

    for (const message of [listPayload.status[0].message, showPayload.status[0].message]) {
      expect(message).not.toContain(cwd);
      expect(message).not.toMatch(/:\d+: /);
    }

    await ensureCliBuilt();
    const modulePath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '..',
      '..',
      'dist',
      'core',
      'automation.js'
    );
    const distModule = (await import(pathToFileURL(modulePath).href)) as {
      listAutomations: (checkoutRoot: string) => Promise<{
        automations: Array<{ id: string }>;
        issues: Array<{ level: string; path: string; message: string }>;
      }>;
      loadAutomation: (checkoutRoot: string, autoId: string) => Promise<unknown>;
    };

    const listed = await distModule.listAutomations(cwd);
    expect(listed.automations.map((item) => item.id)).toEqual(['nightly-check']);
    expect(listed.issues).toEqual([
      {
        level: 'ERROR',
        path: 'tspec/automations/broken',
        message: 'unexpected entry "broken": automations are directories containing auto.org',
      },
    ]);
    const loadError = await distModule.loadAutomation(cwd, 'broken').catch(
      (error: Error) => error
    );
    expect(loadError.message).toBe(expectedMessage);
    expect(loadError.message).not.toContain(cwd);

    await fs.symlink(path.join(automationsDir, 'nightly-check'), path.join(automationsDir, 'nightly-alias'));
    const aliasShow = await runCLI(['automation', 'show', 'nightly-alias', '--json'], { cwd });
    expect(aliasShow.exitCode, aliasShow.stderr).toBe(0);
    expect(JSON.parse(aliasShow.stdout)).toMatchObject({
      id: 'nightly-alias',
      path: 'tspec/automations/nightly-alias/auto.org',
      definitionId: ROOT_ID,
      enabled: true,
    });
    await fs.rm(path.join(automationsDir, 'nightly-alias'));

    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-automation-outside-'));
    try {
      await fs.mkdir(path.join(outside, 'auto-dir'), { recursive: true });
      await fs.symlink(path.join(outside, 'auto-dir'), path.join(automationsDir, 'escape'));
      const escapeJson = await runCLI(['automation', 'show', 'escape', '--json'], { cwd });
      expect(escapeJson.exitCode).toBe(1);
      const escapeMessage = JSON.parse(escapeJson.stdout).status[0].message as string;
      expect(escapeMessage).toContain('Path is outside the allowed directory');
      expect(escapeMessage).not.toContain('unexpected entry');
      const escapeList = await runCLI(['automation', 'list', '--json'], { cwd });
      expect(escapeList.exitCode).toBe(1);
      expect(JSON.parse(escapeList.stdout).status[0].message).toContain(
        'Path is outside the allowed directory'
      );
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it('rejects auto.org symlinks resolving outside automations/ for list and show', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-automation-file-outside-'));
    try {
      const outsideFile = path.join(outside, 'auto.org');
      await fs.writeFile(outsideFile, NIGHTLY_AUTO, 'utf-8');
      await fs.rm(autoFile);
      await fs.symlink(outsideFile, autoFile);

      const show = await runCLI(['automation', 'show', 'nightly-check', '--json'], { cwd });
      expect(show.exitCode).toBe(1);
      expect(show.stderr).toBe('');
      const showMessage = JSON.parse(show.stdout).status[0].message as string;
      expect(showMessage).toContain('Path is outside the allowed directory');

      const list = await runCLI(['automation', 'list', '--json'], { cwd });
      expect(list.exitCode).toBe(1);
      expect(list.stderr).toBe('');
      const listMessage = JSON.parse(list.stdout).status[0].message as string;
      expect(listMessage).toContain('Path is outside the allowed directory');
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it('reports root heading line for missing properties and drawer line for an unclosed drawer', async () => {
    await fs.writeFile(
      autoFile,
      NIGHTLY_AUTO.replace(':ENABLED: true\n', ''),
      'utf-8'
    );
    const missingRoot = await runCLI(['automation', 'show', 'nightly-check', '--json'], { cwd });
    expect(missingRoot.exitCode).toBe(1);
    expect(JSON.parse(missingRoot.stdout).status).toEqual([
      {
        severity: 'error',
        code: 'automation_error',
        message: 'tspec/automations/nightly-check/auto.org:4: root heading is missing :ENABLED:',
      },
    ]);

    await fs.writeFile(
      autoFile,
      NIGHTLY_AUTO.replace(':ENABLED: true\n:END:\n', ':ENABLED: true\n'),
      'utf-8'
    );
    const unclosed = await runCLI(['automation', 'show', 'nightly-check', '--json'], { cwd });
    expect(unclosed.exitCode).toBe(1);
    expect(JSON.parse(unclosed.stdout).status).toEqual([
      {
        severity: 'error',
        code: 'automation_error',
        message: 'tspec/automations/nightly-check/auto.org:5: unclosed :PROPERTIES: drawer',
      },
    ]);
  });

  it('selects the project with -C/--cwd from another directory and rejects an invalid cwd', async () => {
    const elsewhere = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-automation-elsewhere-'));
    try {
      const list = await runCLI(['automation', 'list', '-C', cwd, '--json'], { cwd: elsewhere });
      expect(list.exitCode, list.stderr).toBe(0);
      expect(JSON.parse(list.stdout).map((item: { id: string }) => item.id)).toEqual([
        'nightly-check',
      ]);

      const show = await runCLI(['automation', 'show', 'nightly-check', '--cwd', cwd, '--json'], {
        cwd: elsewhere,
      });
      expect(show.exitCode, show.stderr).toBe(0);
      expect(JSON.parse(show.stdout)).toMatchObject({
        id: 'nightly-check',
        path: 'tspec/automations/nightly-check/auto.org',
        enabled: true,
      });

      const missingDir = path.join(elsewhere, 'missing-project');
      const invalidJson = await runCLI(['automation', 'list', '-C', missingDir, '--json'], {
        cwd: elsewhere,
      });
      expect(invalidJson.exitCode).toBe(1);
      expect(invalidJson.stderr).toBe('');
      const invalidPayload = JSON.parse(invalidJson.stdout);
      expect(Object.keys(invalidPayload)).toEqual(['status']);
      expect(invalidPayload.status).toEqual([
        {
          severity: 'error',
          code: 'invalid_cwd',
          message: `The --cwd path is not an existing directory: ${missingDir}`,
          target: 'openspec.root',
          fix: 'Rerun with -C <existing-directory>.',
        },
      ]);

      const invalidHuman = await runCLI(
        ['automation', 'show', 'nightly-check', '-C', missingDir],
        { cwd: elsewhere }
      );
      expect(invalidHuman.exitCode).toBe(1);
      expect(invalidHuman.stdout).toBe('');
      expect(invalidHuman.stderr).toBe(
        `Error: The --cwd path is not an existing directory: ${missingDir}\nFix: Rerun with -C <existing-directory>.\n`
      );

      const unknownOption = await runCLI(['automation', 'list', '--nope', '--json'], {
        cwd: elsewhere,
      });
      expect(unknownOption.exitCode).toBe(1);
      expect(unknownOption.stderr).toBe('');
      const unknownPayload = JSON.parse(unknownOption.stdout);
      expect(Object.keys(unknownPayload)).toEqual(['status']);
      expect(unknownPayload.status).toEqual([
        {
          severity: 'error',
          code: 'unknown_option',
          message: "unknown option '--nope'",
          fix: 'Run `tspec <command> --help` and use a registered option.',
        },
      ]);

      const unknownHuman = await runCLI(['automation', 'list', '--nope'], { cwd: elsewhere });
      expect(unknownHuman.exitCode).toBe(1);
      expect(unknownHuman.stdout).toBe('');
      expect(unknownHuman.stderr).toContain("unknown option '--nope'");
    } finally {
      await fs.rm(elsewhere, { recursive: true, force: true });
    }
  });

  it('keeps CLI list/show and the built dist module on the same planning root rules', async () => {
    await ensureCliBuilt();
    const modulePath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '..',
      '..',
      'dist',
      'core',
      'automation.js'
    );
    const distModule = (await import(pathToFileURL(modulePath).href)) as {
      listAutomations: (checkoutRoot: string) => Promise<{
        automations: Array<{
          id: string;
          relativePath: string;
          definition: {
            definitionId: string;
            title: string;
            trigger: unknown;
            enabled: boolean;
            properties: Record<string, string>;
            nodes: Array<{ id: string; line: number; properties: Record<string, string> }>;
          };
        }>;
        issues: unknown[];
      }>;
      loadAutomation: (checkoutRoot: string, autoId: string) => Promise<{
        id: string;
        relativePath: string;
        definition: {
          definitionId: string;
          title: string;
          trigger: unknown;
          enabled: boolean;
          properties: Record<string, string>;
          nodes: Array<{ id: string; line: number; properties: Record<string, string> }>;
        };
      }>;
    };

    const withSpecDir = async <T>(
      specDir: string | undefined,
      run: () => Promise<T>
    ): Promise<T> => {
      const previous = process.env.TSPEC_DIR;
      try {
        if (specDir === undefined) {
          delete process.env.TSPEC_DIR;
        } else {
          process.env.TSPEC_DIR = specDir;
        }
        return await run();
      } finally {
        if (previous === undefined) {
          delete process.env.TSPEC_DIR;
        } else {
          process.env.TSPEC_DIR = previous;
        }
      }
    };

    const compareProject = async (
      root: string,
      expectedIds: string[],
      options: { env?: NodeJS.ProcessEnv; showId?: string } = {}
    ): Promise<void> => {
      const cliList = await runCLI(['automation', 'list', '--json'], {
        cwd: root,
        ...(options.env ? { env: options.env } : {}),
      });
      expect(cliList.exitCode, cliList.stderr).toBe(0);
      const cliItems = JSON.parse(cliList.stdout) as Array<Record<string, unknown>>;

      await withSpecDir(options.env?.TSPEC_DIR, async () => {
        const listed = await distModule.listAutomations(root);
        expect(listed.issues).toEqual([]);
        expect(listed.automations.map((item) => item.id)).toEqual(expectedIds);
        expect(cliItems).toEqual(
          listed.automations.map((item) => ({
            id: item.id,
            path: item.relativePath,
            title: item.definition.title,
            trigger: item.definition.trigger,
            enabled: item.definition.enabled,
            nodeCount: item.definition.nodes.length,
          }))
        );

        const showId = options.showId ?? expectedIds[0];
        if (showId === undefined) {
          return;
        }
        const cliShow = await runCLI(['automation', 'show', showId, '--json', '--full'], {
          cwd: root,
          ...(options.env ? { env: options.env } : {}),
        });
        expect(cliShow.exitCode, cliShow.stderr).toBe(0);
        const payload = JSON.parse(cliShow.stdout);
        const loaded = await distModule.loadAutomation(root, showId);
        expect(payload).toMatchObject({
          id: loaded.id,
          path: loaded.relativePath,
          definitionId: loaded.definition.definitionId,
          title: loaded.definition.title,
          trigger: loaded.definition.trigger,
          enabled: loaded.definition.enabled,
          properties: loaded.definition.properties,
        });
        expect(
          payload.nodes.map((node: { id: string; line: number; properties: unknown }) => ({
            id: node.id,
            line: node.line,
            properties: node.properties,
          }))
        ).toEqual(
          loaded.definition.nodes.map((node) => ({
            id: node.id,
            line: node.line,
            properties: node.properties,
          }))
        );
      });
    };

    const archiveAuto = [
      '* Archive Watch',
      ':PROPERTIES:',
      `:ID: ${ROOT_ID}`,
      ':TRIGGER: event change.archived',
      ':ENABLED: false',
      ':END:',
      '',
    ].join('\n');

    const tempDirs: string[] = [];
    try {
      await compareProject(cwd, ['nightly-check']);

      const configured = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-automation-planning-dir-'));
      tempDirs.push(configured);
      await fs.mkdir(path.join(configured, 'tspec'), { recursive: true });
      await fs.writeFile(
        path.join(configured, 'tspec', 'config.yaml'),
        'planningDir: .torcho/tspec\n',
        'utf-8'
      );
      const configuredAuto = path.join(
        configured,
        '.torcho',
        'tspec',
        'automations',
        'archive-watch',
        'auto.org'
      );
      await fs.mkdir(path.dirname(configuredAuto), { recursive: true });
      await fs.writeFile(configuredAuto, archiveAuto, 'utf-8');
      await compareProject(configured, ['archive-watch']);

      const envProject = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-automation-env-dir-'));
      tempDirs.push(envProject);
      const envAuto = path.join(
        envProject,
        '.torcho',
        'tspec',
        'automations',
        'env-watch',
        'auto.org'
      );
      await fs.mkdir(path.dirname(envAuto), { recursive: true });
      await fs.writeFile(envAuto, archiveAuto, 'utf-8');
      await compareProject(envProject, ['env-watch'], { env: { TSPEC_DIR: '.torcho/tspec' } });

      const unconfigured = await fs.mkdtemp(
        path.join(os.tmpdir(), 'tspec-automation-unconfigured-')
      );
      tempDirs.push(unconfigured);
      const hiddenAuto = path.join(
        unconfigured,
        '.torcho',
        'tspec',
        'automations',
        'ghost',
        'auto.org'
      );
      await fs.mkdir(path.dirname(hiddenAuto), { recursive: true });
      await fs.writeFile(hiddenAuto, archiveAuto, 'utf-8');
      await compareProject(unconfigured, []);

      const cliMissing = await runCLI(['automation', 'show', 'ghost', '--json'], {
        cwd: unconfigured,
      });
      expect(cliMissing.exitCode).toBe(1);
      const cliMessage = JSON.parse(cliMissing.stdout).status[0].message as string;
      const moduleMessage = await withSpecDir(undefined, async () => {
        try {
          await distModule.loadAutomation(unconfigured, 'ghost');
          return '';
        } catch (error) {
          return (error as Error).message;
        }
      });
      expect(cliMessage).toBe(moduleMessage);
      expect(cliMessage).toContain('tspec/automations/ghost/auto.org');
    } finally {
      for (const dir of tempDirs) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });
});
