import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  formatAutomationIssues,
  isValidAutomationId,
  listAutomations,
  loadAutomation,
  parseAutomationDefinition,
  parseAutomationTrigger,
  resolveAutomationDir,
  resolveAutomationsHome,
} from '../../src/core/automation.js';

const ROOT_ID = '11111111-1111-4111-8111-111111111111';
const COMMAND_NODE_ID = '22222222-2222-4222-8222-222222222222';
const AGENT_NODE_ID = '33333333-3333-4333-8333-333333333333';

function autoOrg(lines: string[]): string {
  return [...lines, ''].join('\n');
}

const CRON_AUTO = autoOrg([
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
]);

function withRootProperties(
  overrides: { replace?: [string, string]; drop?: string[] } = {}
): string {
  const lines = [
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
    ':END:',
  ];
  const nodeStart = lines.indexOf('** TODO Run check script');
  const rootLines = lines
    .slice(0, nodeStart)
    .filter((line) => !(overrides.drop ?? []).some((key) => line.startsWith(`:${key}:`)));
  const replacedRoot = overrides.replace
    ? rootLines.map((line) =>
        line.startsWith(`:${overrides.replace![0]}:`) ? overrides.replace![1] : line
      )
    : rootLines;
  return autoOrg([...replacedRoot, ...lines.slice(nodeStart)]);
}

describe('automation-v1 definition parsing', () => {
  it('parses a cron root heading with :TRIGGER: and :ENABLED: and child nodes', () => {
    const { definition, issues } = parseAutomationDefinition(CRON_AUTO, 'auto.org');
    expect(issues).toEqual([]);
    expect(definition).toMatchObject({
      definitionId: ROOT_ID,
      title: 'Nightly Check',
      line: 4,
      trigger: { kind: 'cron', expression: '0 2 * * *' },
      enabled: true,
    });
    expect(definition?.nodes).toEqual([
      {
        id: COMMAND_NODE_ID,
        keyword: 'TODO',
        title: 'Run check script',
        line: 11,
        properties: {
          ID: COMMAND_NODE_ID,
          KIND: 'command',
          CMD: 'scripts/check.sh',
        },
      },
      {
        id: AGENT_NODE_ID,
        keyword: 'TODO',
        title: 'Summarize failures',
        line: 18,
        properties: { ID: AGENT_NODE_ID, KIND: 'agent' },
      },
    ]);
  });

  it('parses an event trigger and a disabled automation', () => {
    const content = autoOrg([
      '* Archive Watcher',
      ':PROPERTIES:',
      `:ID: ${ROOT_ID}`,
      ':TRIGGER: event change.archived',
      ':ENABLED: false',
      ':END:',
    ]);
    const { definition, issues } = parseAutomationDefinition(content, 'auto.org');
    expect(issues).toEqual([]);
    expect(definition?.trigger).toEqual({ kind: 'event', event: 'change.archived' });
    expect(definition?.enabled).toBe(false);
    expect(definition?.nodes).toEqual([]);
  });

  it('accepts only "cron <5 fields>" and "event <name>" triggers', () => {
    expect(parseAutomationTrigger('cron 0 2 * * *')).toEqual({ kind: 'cron', expression: '0 2 * * *' });
    expect(parseAutomationTrigger('cron */5 0-6 1,15 * 1-5')).toEqual({
      kind: 'cron',
      expression: '*/5 0-6 1,15 * 1-5',
    });
    expect(parseAutomationTrigger('event change.archived')).toEqual({
      kind: 'event',
      event: 'change.archived',
    });
    for (const invalid of ['every day', 'cron 0 2 * *', 'cron 0 2 * * * *', 'event', 'event a b', '']) {
      expect(parseAutomationTrigger(invalid)).toBeUndefined();
    }
  });

  it('reports the file path, line, and property name for invalid or missing root properties', () => {
    const cases: Array<{
      content: string;
      line: number;
      message: string;
    }> = [
      {
        content: withRootProperties({ replace: ['TRIGGER', ':TRIGGER: every day'] }),
        line: 4,
        message: 'invalid :TRIGGER: value "every day"',
      },
      {
        content: withRootProperties({ replace: ['ENABLED', ':ENABLED: yes'] }),
        line: 5,
        message: 'invalid :ENABLED: value "yes": expected true or false',
      },
      {
        content: withRootProperties({ drop: ['TRIGGER'] }),
        line: 1,
        message: 'root heading is missing :TRIGGER:',
      },
      {
        content: withRootProperties({ drop: ['ENABLED'] }),
        line: 1,
        message: 'root heading is missing :ENABLED:',
      },
      {
        content: withRootProperties({ drop: ['ID'] }),
        line: 1,
        message: 'root heading is missing :ID:',
      },
    ];

    for (const testCase of cases) {
      const { definition, issues } = parseAutomationDefinition(
        testCase.content,
        'tspec/automations/nightly-check/auto.org'
      );
      expect(definition).toBeUndefined();
      expect(issues).toEqual([
        {
          level: 'ERROR',
          path: 'tspec/automations/nightly-check/auto.org',
          line: testCase.line,
          message: expect.stringContaining(testCase.message),
        },
      ]);
      expect(formatAutomationIssues(issues)).toContain(
        `tspec/automations/nightly-check/auto.org:${testCase.line}: `
      );
    }
  });

  it('rejects :TRIGGER: and :ENABLED: on child nodes with the property line', () => {
    const content = autoOrg([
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
      ':TRIGGER: cron 0 3 * * *',
      ':ENABLED: false',
      ':END:',
    ]);
    const { definition, issues } = parseAutomationDefinition(content, 'auto.org');
    expect(definition).toBeUndefined();
    expect(issues).toEqual([
      expect.objectContaining({ line: 11, message: ':TRIGGER: is only allowed on the root heading' }),
      expect.objectContaining({ line: 12, message: ':ENABLED: is only allowed on the root heading' }),
    ]);
  });

  it('requires stable :ID: properties on nodes and rejects duplicates', () => {
    const missingNodeId = autoOrg([
      '* Nightly Check',
      ':PROPERTIES:',
      `:ID: ${ROOT_ID}`,
      ':TRIGGER: cron 0 2 * * *',
      ':ENABLED: true',
      ':END:',
      '',
      '** TODO Run check script',
      ':PROPERTIES:',
      ':KIND: command',
      ':END:',
    ]);
    const missing = parseAutomationDefinition(missingNodeId, 'auto.org');
    expect(missing.definition).toBeUndefined();
    expect(missing.issues).toEqual([
      expect.objectContaining({ line: 8, message: 'node heading is missing :ID:' }),
    ]);

    const duplicateId = autoOrg([
      '* Nightly Check',
      ':PROPERTIES:',
      `:ID: ${ROOT_ID}`,
      ':TRIGGER: cron 0 2 * * *',
      ':ENABLED: true',
      ':END:',
      '',
      '** TODO Run check script',
      ':PROPERTIES:',
      `:ID: ${ROOT_ID}`,
      ':END:',
    ]);
    const duplicate = parseAutomationDefinition(duplicateId, 'auto.org');
    expect(duplicate.definition).toBeUndefined();
    expect(duplicate.issues).toEqual([
      expect.objectContaining({
        line: 10,
        message: `duplicate :ID: "${ROOT_ID}" (first defined at line 3)`,
      }),
    ]);
  });

  it('rejects a missing root heading and extra top-level headings', () => {
    const empty = parseAutomationDefinition('#+TITLE: Empty\n', 'auto.org');
    expect(empty.definition).toBeUndefined();
    expect(empty.issues).toEqual([
      expect.objectContaining({ line: 1, message: expect.stringContaining('missing root heading') }),
    ]);

    const extraRoot = autoOrg([
      '* Nightly Check',
      ':PROPERTIES:',
      `:ID: ${ROOT_ID}`,
      ':TRIGGER: cron 0 2 * * *',
      ':ENABLED: true',
      ':END:',
      '',
      '* Second Root',
      ':PROPERTIES:',
      `:ID: ${COMMAND_NODE_ID}`,
      ':END:',
    ]);
    const extra = parseAutomationDefinition(extraRoot, 'auto.org');
    expect(extra.definition).toBeUndefined();
    expect(extra.issues).toEqual([
      expect.objectContaining({ line: 8, message: expect.stringContaining('root heading must be unique') }),
    ]);
  });
});

describe('automation directory resolution', () => {
  it('accepts lowercase kebab-case auto ids only', () => {
    expect(isValidAutomationId('nightly-check')).toBe(true);
    expect(isValidAutomationId('nightly2')).toBe(true);
    for (const invalid of ['Nightly', 'nightly_check', 'a/b', 'a\\b', '..', '.hidden', 'nightly/..', '']) {
      expect(isValidAutomationId(invalid)).toBe(false);
    }
  });

  it('resolves automation directories with path.join and path.resolve', () => {
    const automationsDir = path.join(path.sep, 'repo', 'tspec', 'automations');
    expect(resolveAutomationDir(automationsDir, 'nightly-check')).toBe(
      path.join(path.resolve(automationsDir), 'nightly-check')
    );
    expect(() => resolveAutomationDir(automationsDir, 'Nightly-Check')).toThrow(
      /Invalid automation id/
    );
    expect(() => resolveAutomationDir(automationsDir, '../outside')).toThrow(
      /Invalid automation id/
    );
  });

  it('resolves the default tspec/ planning root and loads automations from it', async () => {
    const checkout = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-automation-home-'));
    try {
      const autoFile = path.join(checkout, 'tspec', 'automations', 'nightly-check', 'auto.org');
      await fs.mkdir(path.dirname(autoFile), { recursive: true });
      await fs.writeFile(autoFile, CRON_AUTO, 'utf-8');

      expect(resolveAutomationsHome(checkout)).toEqual({
        planningRoot: path.join(checkout, 'tspec'),
        automationsDir: path.join(checkout, 'tspec', 'automations'),
      });
      const loaded = await loadAutomation(checkout, 'nightly-check');
      expect(loaded.relativePath).toBe('tspec/automations/nightly-check/auto.org');
      expect(loaded.definition.trigger).toEqual({ kind: 'cron', expression: '0 2 * * *' });
      const listed = await listAutomations(checkout);
      expect(listed.issues).toEqual([]);
      expect(listed.automations.map((item) => item.id)).toEqual(['nightly-check']);
    } finally {
      await fs.rm(checkout, { recursive: true, force: true });
    }
  });

  it('honours TSPEC_DIR and project planningDir overrides for .torcho/tspec', async () => {
    const checkout = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-automation-override-'));
    const previousSpecDir = process.env.TSPEC_DIR;
    try {
      const torchoRoot = path.join(checkout, '.torcho', 'tspec');
      const torchoFile = path.join(torchoRoot, 'automations', 'archive-watch', 'auto.org');
      await fs.mkdir(path.dirname(torchoFile), { recursive: true });
      await fs.writeFile(
        torchoFile,
        autoOrg([
          '* Archive Watch',
          ':PROPERTIES:',
          `:ID: ${ROOT_ID}`,
          ':TRIGGER: event change.archived',
          ':ENABLED: false',
          ':END:',
        ]),
        'utf-8'
      );

      delete process.env.TSPEC_DIR;
      expect(resolveAutomationsHome(checkout)).toEqual({
        planningRoot: path.join(checkout, 'tspec'),
        automationsDir: path.join(checkout, 'tspec', 'automations'),
      });
      expect((await listAutomations(checkout)).automations).toEqual([]);
      await expect(loadAutomation(checkout, 'archive-watch')).rejects.toThrow(
        'tspec/automations/archive-watch/auto.org'
      );

      process.env.TSPEC_DIR = '.torcho/tspec';
      expect(resolveAutomationsHome(checkout)).toEqual({
        planningRoot: torchoRoot,
        automationsDir: path.join(torchoRoot, 'automations'),
      });
      const envLoaded = await loadAutomation(checkout, 'archive-watch');
      expect(envLoaded.relativePath).toBe('.torcho/tspec/automations/archive-watch/auto.org');
      expect(envLoaded.definition.enabled).toBe(false);

      delete process.env.TSPEC_DIR;
      await fs.mkdir(path.join(checkout, 'tspec'), { recursive: true });
      await fs.writeFile(
        path.join(checkout, 'tspec', 'config.yaml'),
        'planningDir: .torcho/tspec\n',
        'utf-8'
      );
      expect(resolveAutomationsHome(checkout)).toEqual({
        planningRoot: torchoRoot,
        automationsDir: path.join(torchoRoot, 'automations'),
      });
      expect((await listAutomations(checkout)).automations.map((item) => item.id)).toEqual([
        'archive-watch',
      ]);
      const configLoaded = await loadAutomation(checkout, 'archive-watch');
      expect(configLoaded.relativePath).toBe('.torcho/tspec/automations/archive-watch/auto.org');
    } finally {
      if (previousSpecDir === undefined) {
        delete process.env.TSPEC_DIR;
      } else {
        process.env.TSPEC_DIR = previousSpecDir;
      }
      await fs.rm(checkout, { recursive: true, force: true });
    }
  });

  it('rejects auto.org symlinks resolving outside automations/ for load and list', async () => {
    const checkout = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-automation-file-link-'));
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-automation-file-outside-'));
    try {
      const autoFile = path.join(checkout, 'tspec', 'automations', 'nightly-check', 'auto.org');
      const outsideFile = path.join(outside, 'auto.org');
      await fs.mkdir(path.dirname(autoFile), { recursive: true });
      await fs.writeFile(outsideFile, CRON_AUTO, 'utf-8');
      await fs.symlink(outsideFile, autoFile);

      await expect(loadAutomation(checkout, 'nightly-check')).rejects.toThrow(
        'Path is outside the allowed directory'
      );
      await expect(listAutomations(checkout)).rejects.toThrow(
        'Path is outside the allowed directory'
      );
    } finally {
      await fs.rm(checkout, { recursive: true, force: true });
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it('resolves Windows paths without case or separator leakage', () => {
    const winAutomationsDir = 'C:\\repo\\tspec\\automations';
    expect(resolveAutomationDir(winAutomationsDir, 'nightly-check', path.win32)).toBe(
      path.win32.join(winAutomationsDir, 'nightly-check')
    );
    expect(() => resolveAutomationDir(winAutomationsDir, '..\\outside', path.win32)).toThrow();
    expect(() => resolveAutomationDir(winAutomationsDir, 'D:\\outside', path.win32)).toThrow();
    expect(() => resolveAutomationDir(winAutomationsDir, 'Nightly-Check', path.win32)).toThrow();
  });
});
