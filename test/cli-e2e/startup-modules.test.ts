import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cliProjectRoot, ensureCliBuilt, runCLI } from '../helpers/run-cli.js';

// Every CLI call pays for the modules it loads before the command runs, and
// callers such as editors and agents run the CLI many times. A command loads
// only the command definitions (names, options, help text) and its own
// implementation; everything else loads on demand.

const binPath = path.join(cliProjectRoot, 'bin', 'openspec.js');
const hookUrl = pathToFileURL(
  path.join(cliProjectRoot, 'test', 'helpers', 'record-loaded-modules.mjs')
).href;

// The module that implements each command, relative to dist/.
const COMMAND_IMPLEMENTATIONS: Record<string, string[]> = {
  init: ['core/init.js'],
  update: ['core/update.js'],
  list: ['core/list.js'],
  view: ['core/view.js'],
  archive: ['core/archive.js'],
  change: ['commands/change.js'],
  spec: ['commands/spec.js'],
  validate: ['commands/validate.js'],
  show: ['commands/show.js'],
  feedback: ['commands/feedback.js'],
  completion: ['commands/completion.js'],
  config: ['commands/config.js'],
  schema: ['commands/schema.js'],
  store: ['commands/store.js'],
  doctor: ['commands/doctor.js'],
  context: ['commands/context.js'],
  workset: ['commands/workset.js'],
  status: ['commands/workflow/status.js'],
  instructions: ['commands/workflow/instructions.js'],
  templates: ['commands/workflow/templates.js'],
  schemas: ['commands/workflow/schemas.js'],
  new: ['commands/workflow/new-change.js'],
};

const workDirs: string[] = [];

afterAll(() => {
  for (const dir of workDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function loadedModules(args: string[], withProject = false): {
  own: string[];
  packages: Set<string>;
  status: number | null;
} {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'openspec-startup-'));
  workDirs.push(workDir);
  if (withProject) {
    mkdirSync(path.join(workDir, 'openspec', 'changes'), { recursive: true });
    mkdirSync(path.join(workDir, 'openspec', 'specs'), { recursive: true });
  }
  const logFile = path.join(workDir, 'modules.log');
  const result = spawnSync(process.execPath, ['--import', hookUrl, binPath, ...args], {
    cwd: workDir,
    env: {
      ...process.env,
      OPENSPEC_TELEMETRY: '0',
      OPEN_SPEC_INTERACTIVE: '0',
      XDG_CONFIG_HOME: path.join(workDir, 'config'),
      XDG_DATA_HOME: path.join(workDir, 'data'),
      OPENSPEC_TEST_MODULE_LOG: logFile,
    },
    encoding: 'utf-8',
    timeout: 30_000,
    windowsHide: true,
  });
  expect(result.error).toBeUndefined();

  // Loaded module URLs use real paths, so compare against the real dist/ path
  // in case the checkout path goes through a symlink or a Windows short name.
  const distRoot = realpathSync.native(path.join(cliProjectRoot, 'dist'));

  const urls = readFileSync(logFile, 'utf-8').split('\n').filter(Boolean);
  const own: string[] = [];
  const packages = new Set<string>();
  for (const url of urls) {
    if (!url.startsWith('file:')) continue;
    const file = fileURLToPath(url);
    const segments = file.split(path.sep);
    const lastNodeModules = segments.lastIndexOf('node_modules');
    if (lastNodeModules !== -1) {
      const name = segments[lastNodeModules + 1];
      packages.add(name.startsWith('@') ? `${name}/${segments[lastNodeModules + 2]}` : name);
    } else if (file.startsWith(distRoot + path.sep)) {
      own.push(path.relative(distRoot, file).split(path.sep).join('/'));
    }
  }
  // An empty list means the paths didn't match, and every absence check
  // below would pass without checking anything.
  expect(own).not.toEqual([]);
  return { own, packages, status: result.status };
}

function implementationsLoaded(own: string[]): string[] {
  return Object.entries(COMMAND_IMPLEMENTATIONS)
    .filter(([, modules]) => modules.some((module) => own.includes(module)))
    .map(([command]) => command);
}

describe('CLI startup loads only what the command needs', () => {
  it.each(['--version', '--help', 'validate --help'])(
    '`openspec %s` loads the command definitions and nothing else',
    async (invocation) => {
      await ensureCliBuilt();
      const { own, packages, status } = loadedModules(invocation.split(' '));

      expect(status).toBe(0);
      expect([...packages]).toEqual(['commander']);
      expect(implementationsLoaded(own)).toEqual([]);
    }
  );

  // Shell completion scripts run `__complete` on every Tab press. It needs no
  // package beyond commander, and never telemetry: tracking would hold each
  // press open for the request.
  it.each(['changes', 'specs'])(
    '`openspec __complete %s` loads only commander and no telemetry',
    async (type) => {
      await ensureCliBuilt();
      const { own, packages, status } = loadedModules(['__complete', type]);

      expect(status).toBe(0);
      expect([...packages]).toEqual(['commander']);
      expect(implementationsLoaded(own)).toEqual(['completion']);
      expect(own).not.toContain('telemetry/index.js');
    }
  );

  it('`openspec __complete schemas` loads the schema reader but not tinyglobby or ora', async () => {
    await ensureCliBuilt();
    const { own, packages, status } = loadedModules(['__complete', 'schemas']);

    expect(status).toBe(0);
    expect([...packages]).not.toContain('fast-glob');
    expect([...packages]).not.toContain('tinyglobby');
    expect([...packages]).not.toContain('brace-expansion');
    expect([...packages]).not.toContain('ora');
    expect(own).not.toContain('telemetry/index.js');
    // The name promises a schema reader, so pin it: the resolver directly, not
    // the artifact-graph barrel, which re-exports it but also pulls outputs.js
    // and with it tinyglobby.
    expect(own).toContain('core/artifact-graph/resolver.js');
    expect(own).not.toContain('core/artifact-graph/index.js');
  });

  // Negative control for the two cases above. `isTabCompletionRun` matches the
  // command path exactly, unlike the adjacent `isCompletionRun`, which
  // prefix-matches `completion:*`. Widening one into the other would silently
  // stop tracking every user-facing command in that group, and every assertion
  // above would still pass.
  it.each([['list --json'], ['completion generate zsh']])(
    '`openspec %s` still reaches the telemetry hooks',
    async (invocation) => {
      await ensureCliBuilt();
      const { own } = loadedModules(invocation.split(' '));

      expect(own).toContain('telemetry/index.js');
      expect(own).toContain('core/completion-tip.js');
    }
  );

  // The module-count assertions above pin that telemetry is not LOADED. They do
  // not pin the user-visible consequence, which is the reason the skip exists:
  // the first-run disclosure goes to stderr, every generated completion script
  // sends `__complete` stderr to /dev/null, and `maybeShowTelemetryNotice` marks
  // `noticeSeen` before `trackCommand` re-reads it. So before this change a
  // user's first-ever interaction being a Tab press burned the disclosure where
  // nobody could read it and began collecting on that same press.
  //
  // Telemetry is deliberately left ENABLED here: the point is that an enabled
  // run still records nothing. HOME must be isolated as well as XDG_CONFIG_HOME,
  // or `migrateLegacyTelemetryConfig` imports the developer's real config from
  // ~/.config/openspec/config.json and the test passes vacuously.
  it('`openspec __complete` leaves the first-run telemetry notice unconsumed', async () => {
    await ensureCliBuilt();
    const home = mkdtempSync(path.join(os.tmpdir(), 'openspec-notice-'));
    workDirs.push(home);
    const configHome = path.join(home, 'config');

    // These have to be DELETED, not blanked. Both opt-outs read as "set to
    // anything that is not an explicit on-value", so `OPENSPEC_TELEMETRY: ''`
    // and `DO_NOT_TRACK: ''` would switch telemetry OFF and the assertions
    // below would hold on any build, passing vacuously.
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: configHome,
      XDG_DATA_HOME: path.join(home, 'data'),
    };
    delete env.OPENSPEC_TELEMETRY;
    delete env.DO_NOT_TRACK;
    delete env.CI;

    const result = spawnSync(process.execPath, [binPath, '__complete', 'changes'], {
      cwd: home,
      env,
      encoding: 'utf-8',
      timeout: 30_000,
      windowsHide: true,
    });

    expect(result.status).toBe(0);
    // No disclosure written to a stream the completion scripts discard.
    expect(result.stderr).toBe('');
    // And no config file, so neither noticeSeen nor an anonymousId was minted.
    expect(existsSync(path.join(configHome, 'openspec', 'config.json'))).toBe(false);
  });

  it.each([
    ['config list --json', 'config'],
    ['config path', 'config'],
    ['store list --json', 'store'],
    ['doctor --json', 'doctor'],
    ['schemas --json', 'schemas'],
    ['list --json', 'list'],
  ])('`openspec %s` loads only the %s implementation', async (invocation, command) => {
    await ensureCliBuilt();
    const { own } = loadedModules(invocation.split(' '));

    expect(implementationsLoaded(own)).toEqual([command]);
  });

  it.each([
    ['status --json', 'status'],
    ['validate --all --json', 'validate'],
    ['templates --json', 'templates'],
    ['new change probe --json', 'new'],
  ])('`openspec %s` does not load ora', async (invocation, command) => {
    await ensureCliBuilt();
    const { own, packages, status } = loadedModules(invocation.split(' '), true);

    expect(status).toBe(0);
    expect(implementationsLoaded(own)).toEqual([command]);
    expect([...packages]).not.toContain('ora');
  });
});

// Telemetry must never buy itself a place on the CLI's exit path.
//
// Two things follow. Telemetry is opt-in, so a run with no explicit opt-in may
// not attempt a request at all; and postAction releases the flush instead of
// awaiting it, so no request's timeout can be added to a command's exit.
//
// The empty-fetch-log assertions are only worth anything next to a positive
// control proving the recorder actually sees requests, hence the opted-in case
// below. The "endpoint never answers" case is deliberately not asserted on
// timing: any stub that keeps the event loop alive keeps it alive whether or
// not the hook awaits it, so such a test would pass on both designs.
const NETWORK_PROBE_HOOK = `// Preloaded with --import by startup-modules.test.ts.
import { appendFileSync, writeFileSync } from 'node:fs';
const log = process.env.OPENSPEC_TEST_FETCH_LOG;
writeFileSync(log, '');
globalThis.fetch = (input) => {
  appendFileSync(log, String(input) + '\\n');
  return Promise.resolve(new Response(null, { status: 204 }));
};
`;

const TELEMETRY_ENDPOINT = 'https://edge.openspec.dev/batch/';
// A global config that has already consented: the notice has been shown, so an
// opted-in run reaches the point where it actually sends the event.
const SEEDED_TELEMETRY_CONFIG = `${JSON.stringify(
  {
    telemetry: {
      enabled: true,
      noticeSeen: true,
      anonymousId: '0e249867-af5d-445b-92c7-722fbec024f1',
    },
  },
  null,
  2
)}\n`;

interface NetworkProbe {
  status: number | null;
  signal: NodeJS.Signals | null;
  elapsedMs: number;
  fetchUrls: string[];
  stderr: string;
}

/**
 * Run the built CLI with a home of its own and a fetch that never leaves the
 * process. Anything the CLI tries to send is recorded and answered locally, so
 * the assertions can distinguish "did not request" from "requested".
 */
function probeNetwork(
  args: string[],
  cwd: string,
  options: { env?: Record<string, string | undefined>; seedTelemetryConfig?: string } = {}
): NetworkProbe {
  const home = mkdtempSync(path.join(os.tmpdir(), 'openspec-network-probe-'));
  workDirs.push(home);
  const fetchLog = path.join(home, 'fetch.log');
  const hookFile = path.join(home, 'record-fetch.mjs');
  writeFileSync(hookFile, NETWORK_PROBE_HOOK);

  const configHome = path.join(home, 'config');
  if (options.seedTelemetryConfig) {
    mkdirSync(path.join(configHome, 'openspec'), { recursive: true });
    writeFileSync(path.join(configHome, 'openspec', 'config.json'), options.seedTelemetryConfig);
  }

  // An isolated home and config directory: a developer machine with telemetry
  // opted in (or a legacy config to migrate) must not decide the outcome.
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: configHome,
    XDG_DATA_HOME: path.join(home, 'data'),
    APPDATA: path.join(home, 'appdata'),
    OPEN_SPEC_INTERACTIVE: '0',
    OPENSPEC_TEST_FETCH_LOG: fetchLog,
  };
  // Deleted, not blanked: a blank value is an explicit off-value, which would
  // make the "default" run pass for the wrong reason.
  delete env.OPENSPEC_TELEMETRY;
  delete env.DO_NOT_TRACK;
  delete env.CI;
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }

  const startedAt = performance.now();
  const result = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(hookFile).href, binPath, ...args],
    { cwd, env, encoding: 'utf-8', timeout: 30_000, windowsHide: true }
  );
  const elapsedMs = performance.now() - startedAt;
  expect(result.error).toBeUndefined();

  return {
    status: result.status,
    signal: result.signal,
    elapsedMs,
    fetchUrls: existsSync(fetchLog)
      ? readFileSync(fetchLog, 'utf-8').split('\n').filter(Boolean)
      : [],
    stderr: result.stderr,
  };
}

describe('telemetry never makes a CLI exit wait', () => {
  let fixtureRoot: string;

  const tasksOrg = [
    '#+TITLE: Tasks',
    '#+STARTUP: num',
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED ABORTED',
    '',
    '* DOING Parent',
    ':PROPERTIES:',
    ':ID: parent',
    ':END:',
    'Deliver the probe.',
    '** TODO Runnable leaf',
    ':PROPERTIES:',
    ':ID: leaf',
    ':END:',
    'Do the thing.',
    '*** Acceptance Criteria',
    '1. The thing is done.',
    '',
  ].join('\n');

  beforeAll(async () => {
    await ensureCliBuilt();
    fixtureRoot = mkdtempSync(path.join(os.tmpdir(), 'openspec-exit-fixture-'));
    workDirs.push(fixtureRoot);

    const init = await runCLI(['init', '--tools', 'none'], { cwd: fixtureRoot });
    expect(init.exitCode, init.stderr).toBe(0);
    const created = await runCLI(
      ['new', 'change', 'probe', '--schema', 'spec-driven-org', '--json'],
      { cwd: fixtureRoot }
    );
    expect(created.exitCode, created.stderr).toBe(0);
    writeFileSync(
      path.join(fixtureRoot, 'openspec', 'changes', 'probe', 'tasks.org'),
      tasksOrg
    );
  }, 60_000);

  it.each<[string, string[]]>([
    ['list --json', ['list', '--json']],
    ['task next --runnable --json', ['task', 'next', '--runnable', '--change', 'probe', '--json']],
  ])(
    '`openspec %s` makes no request without opt-in and exits as fast as the opted-out baseline',
    async (_label, args) => {
      // The baseline first: it absorbs the cold-start cost, so the default run
      // is never the slow one for a reason that is not the one under test.
      const optedOut = probeNetwork(args, fixtureRoot, { env: { OPENSPEC_TELEMETRY: '0' } });
      const byDefault = probeNetwork(args, fixtureRoot);

      for (const probe of [optedOut, byDefault]) {
        expect(probe.status, probe.stderr).toBe(0);
        expect(probe.signal).toBeNull();
        // Neither state may reach the network: one opted out explicitly, the
        // other never opted in at all.
        expect(probe.fetchUrls).toEqual([]);
      }

      // The 1000ms telemetry timeout used to be able to land here. Staying
      // within noise of the explicit opt-out is the user-visible promise.
      expect(byDefault.elapsedMs).toBeLessThan(optedOut.elapsedMs + 500);
    },
    60_000
  );

  it('records an opted-in request, so the empty logs above mean something', async () => {
    const probe = probeNetwork(['list', '--json'], fixtureRoot, {
      env: { OPENSPEC_TELEMETRY: '1' },
      seedTelemetryConfig: SEEDED_TELEMETRY_CONFIG,
    });

    expect(probe.status, probe.stderr).toBe(0);
    // Exactly one command_executed event, to the endpoint and nowhere else.
    expect(probe.fetchUrls).toEqual([TELEMETRY_ENDPOINT]);
  }, 60_000);
});
