import { readdirSync, readlinkSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { runBoundedProcess } from '../platform/launch.js';

export interface ProcessScanDependencies {
  readonly platform?: NodeJS.Platform;
  readonly procRoot?: string;
  readonly lsof?: typeof runBoundedProcess;
  readonly readdir?: (path: string) => readonly string[];
  readonly readlink?: (path: string) => string;
}

function isInside(root: string, candidate: string): boolean {
  const delta = posix.relative(root, candidate);
  return delta === '' || (!posix.isAbsolute(delta) && delta !== '..' && !delta.startsWith('../'));
}

function scanWithLsof(root: string, lsof: typeof runBoundedProcess): void {
  let scan;
  try {
    scan = lsof('/usr/sbin/lsof', ['-n', '-P', '-F', 'pcn', '+D', root], {
      cwd: '/',
      timeoutMs: 15_000,
      maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    throw new Error(
      `external process check unknown: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
  if ((scan.code !== 0 && scan.code !== 1) || scan.stderr.trim()) {
    throw new Error(`external process check unknown: ${scan.stderr.trim() || `exit code ${scan.code}`}`);
  }
  let pid = 0;
  let command = '';
  for (const line of scan.stdout.split('\n')) {
    if (line.startsWith('p')) {
      pid = Number(line.slice(1));
      command = '';
    } else if (line.startsWith('c')) {
      command = line.slice(1);
    } else if (line.startsWith('n') && pid !== process.pid) {
      throw new Error(`worktree has an external process: ${pid}${command ? ` (${command})` : ''}`);
    }
  }
}

function scanWithProc(
  root: string,
  procRoot: string,
  readdir: (path: string) => readonly string[],
  readlink: (path: string) => string
): readonly string[] {
  const pids = readdir(procRoot);
  let incomplete = 0;
  for (const name of pids) {
    // PID 1 is the container init or system init. Unprivileged Linux commonly
    // cannot read its cwd, and init does not hold a user's worktree as cwd.
    if (!/^\d+$/u.test(name) || Number(name) === process.pid || Number(name) === 1) continue;
    const base = posix.join(procRoot, name);
    let uninspected = false;
    let cwd: string | undefined;
    try {
      cwd = readlink(posix.join(base, 'cwd'));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        cwd = undefined;
      } else if (code === 'EACCES' || code === 'EPERM') {
        // Shared Linux hosts expose root and non-dumpable processes whose cwd
        // cannot be read even by their owner. Continue with fd inspection.
        cwd = undefined;
        uninspected = true;
      } else {
        throw new Error(`external process check unknown: cannot read ${posix.join(base, 'cwd')}`, { cause: error });
      }
    }
    if (cwd && posix.isAbsolute(cwd) && isInside(root, posix.resolve(cwd))) {
      throw new Error(`worktree has an external process: ${name}`);
    }
    let descriptors: readonly string[];
    try {
      descriptors = readdir(posix.join(base, 'fd'));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        if (uninspected) incomplete++;
        continue;
      }
      if (code === 'EACCES' || code === 'EPERM') {
        incomplete++;
        continue;
      }
      throw new Error(`external process check unknown: cannot scan PID ${name}`, { cause: error });
    }
    for (const descriptor of descriptors) {
      let target: string | undefined;
      try {
        target = readlink(posix.join(base, 'fd', descriptor));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') continue;
        if (code === 'EACCES' || code === 'EPERM') {
          uninspected = true;
          continue;
        }
        throw new Error(`external process check unknown: cannot read ${posix.join(base, 'fd', descriptor)}`, { cause: error });
      }
      if (target && posix.isAbsolute(target) && isInside(root, posix.resolve(target))) {
        throw new Error(`worktree has an external process: ${name}`);
      }
    }
    if (uninspected) incomplete++;
  }
  return incomplete === 0
    ? []
    : [`${incomplete} process(es) could not be fully inspected; cwd or file descriptors were unreadable.`];
}

/** Refuse removal when a process has the worktree as cwd or keeps one of its files open. */
export function assertNoExternalProcesses(
  root: string,
  dependencies: ProcessScanDependencies = {}
): readonly string[] {
  const platform = dependencies.platform ?? process.platform;
  if (platform === 'darwin') {
    scanWithLsof(resolve(root), dependencies.lsof ?? runBoundedProcess);
    return [];
  }
  if (platform === 'linux') {
    const canonicalRoot = posix.resolve(root);
    const readdir = dependencies.readdir ?? readdirSync;
    const readlink = dependencies.readlink ?? readlinkSync;
    return scanWithProc(canonicalRoot, dependencies.procRoot ?? '/proc', readdir, readlink);
  }
  throw new Error(`external process check is unsupported on ${platform}`);
}
