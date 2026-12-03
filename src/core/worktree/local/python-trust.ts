import { createHash } from 'node:crypto';
import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import * as nodePath from 'node:path';
import type { Confirmation } from '../platform/contracts.js';
import { runBoundedProcess } from '../platform/launch.js';
import { serializeConfig, validateConfig, type WorktreeConfig } from './config.js';

declare const pythonTrustBrand: unique symbol;

/** Opaque proof that the user approved this interpreter for this configuration. */
export type PythonTrust = { readonly [pythonTrustBrand]: true };

export interface PythonVerification {
  readonly executable: string;
  readonly prefix: string;
  readonly version: string;
  readonly modules: Readonly<Record<string, string>>;
}

interface TrustRecord {
  readonly configDigest: string;
  readonly executable: string;
  readonly fingerprint: string;
}

const trusted = new WeakMap<PythonTrust, TrustRecord>();
const PROBE_TIMEOUT_MS = 10_000;
const PROBE_MAX_BUFFER = 1024 * 1024;
const INTERPRETER_PROBE = 'import json,sys; print(json.dumps({"prefix":sys.prefix,"version":sys.version}))';
const MODULE_PROBE =
  'from importlib.machinery import PathFinder\n' +
  'import json,sys\n' +
  'def origin(name):\n' +
  "    parts = name.split('.')\n" +
  '    search = None\n' +
  '    for i in range(len(parts)):\n' +
  "        spec = PathFinder.find_spec('.'.join(parts[:i+1]), search)\n" +
  '        if spec is None: return None\n' +
  '        if i == len(parts)-1: return spec.origin\n' +
  '        search = spec.submodule_search_locations\n' +
  '        if search is None: return None\n' +
  'print(json.dumps({n:origin(n) for n in json.loads(sys.argv[1])}))';

function configDigest(config: WorktreeConfig): string {
  return createHash('sha256').update(serializeConfig(config)).digest('hex');
}

function interpreterFingerprint(targetPath: string): string {
  const stat = statSync(targetPath, { bigint: true });
  return createHash('sha256')
    .update(readFileSync(targetPath))
    .update(`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`)
    .digest('hex');
}

/** The configured interpreter, or null when the configuration declares none. */
export function pythonCandidate(value: WorktreeConfig): string | null {
  return validateConfig(value).local.python;
}

/**
 * Bind interpreter trust to the exact configuration, real executable and file bytes.
 * A later configuration edit or interpreter replacement makes the token stale.
 */
export function confirmPython(value: WorktreeConfig, confirmation: Confirmation): PythonTrust {
  if (confirmation !== 'approved') throw new Error('interpreter trust not confirmed');
  const config = validateConfig(value);
  const candidate = pythonCandidate(config);
  if (candidate === null) throw new Error('Python is not configured');
  accessSync(candidate, constants.X_OK);
  const token = {} as PythonTrust;
  trusted.set(token, {
    configDigest: configDigest(config),
    executable: realpathSync.native(candidate),
    fingerprint: interpreterFingerprint(candidate),
  });
  return token;
}

function assertTrustCurrent(config: WorktreeConfig, candidate: string, trust: PythonTrust): TrustRecord {
  const authorization = trusted.get(trust);
  if (
    !authorization ||
    authorization.configDigest !== configDigest(config) ||
    authorization.executable !== realpathSync.native(candidate) ||
    authorization.fingerprint !== interpreterFingerprint(candidate)
  ) {
    throw new Error('interpreter trust is stale');
  }
  return authorization;
}

function probe<T>(executable: string, argv: readonly string[], cwd: string, label: string): T {
  const result = runBoundedProcess(executable, argv, {
    cwd,
    timeoutMs: PROBE_TIMEOUT_MS,
    maxBuffer: PROBE_MAX_BUFFER,
  });
  if (result.code !== 0) throw new Error(`${label} failed: ${result.stderr.trim() || `exit code ${result.code}`}`);
  try {
    return JSON.parse(result.stdout) as T;
  } catch (error) {
    throw new Error(`invalid ${label} response`, { cause: error });
  }
}

/**
 * Re-verify the approved interpreter before any use: trust, dependency bytes,
 * environment keys, fixed probes and module containment. Module lookup walks package
 * paths without importing parent packages. Normal interpreter startup still applies.
 */
export function verifyPython(value: WorktreeConfig, trust: PythonTrust): PythonVerification {
  const config = validateConfig(value);
  const candidate = pythonCandidate(config);
  if (candidate === null) throw new Error('Python is not configured');
  const missing = config.checks.requiredEnvNames.filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`missing environment variables: ${missing.join(', ')}`);
  const authorization = assertTrustCurrent(config, candidate, trust);
  for (const file of config.checks.dependencyFiles) {
    const main = readFileSync(nodePath.join(config.local.mainCheckout, file));
    const worktree = readFileSync(nodePath.join(config.local.worktree, file));
    if (!main.equals(worktree)) throw new Error(`dependency mismatch: ${file}`);
  }

  const interpreter = probe<{ prefix?: unknown; version?: unknown }>(
    candidate,
    ['-c', INTERPRETER_PROBE],
    config.local.worktree,
    'interpreter probe'
  );
  if (
    typeof interpreter.prefix !== 'string' ||
    !nodePath.isAbsolute(interpreter.prefix) ||
    typeof interpreter.version !== 'string'
  ) {
    throw new Error('invalid interpreter probe response');
  }

  const reported = probe<unknown>(
    candidate,
    ['-c', MODULE_PROBE, JSON.stringify(config.checks.projectModules)],
    config.local.worktree,
    'module probe'
  );
  if (!reported || typeof reported !== 'object' || Array.isArray(reported)) {
    throw new Error('invalid module probe response');
  }
  const requested = new Set(config.checks.projectModules);
  const entries = Object.entries(reported);
  if (entries.length !== requested.size || entries.some(([name]) => !requested.has(name))) {
    throw new Error('module probe response does not cover the requested modules');
  }
  const root = realpathSync.native(config.local.worktree);
  const modules: [string, string][] = [];
  for (const [name, origin] of entries) {
    if (typeof origin !== 'string' || !nodePath.isAbsolute(origin)) {
      throw new Error(`module origin unavailable: ${name}`);
    }
    const actual = realpathSync.native(origin);
    if (actual !== root && !actual.startsWith(root + nodePath.sep)) {
      throw new Error(`module outside worktree: ${name}: ${actual}`);
    }
    modules.push([name, actual]);
  }

  assertTrustCurrent(config, candidate, trust);
  return {
    executable: authorization.executable,
    prefix: interpreter.prefix,
    version: interpreter.version,
    modules: Object.fromEntries(modules),
  };
}
