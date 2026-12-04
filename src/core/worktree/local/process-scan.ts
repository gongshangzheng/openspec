import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { runBoundedProcess } from '../platform/launch.js';

export interface ProcessScanDependencies {
  readonly platform?: NodeJS.Platform;
  readonly procRoot?: string;
  readonly lsof?: typeof runBoundedProcess;
  readonly readdir?: (path: string) => readonly string[];
  readonly readlink?: (path: string) => string;
  readonly readFile?: (path: string) => string;
  readonly uid?: number;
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

function readLink(
  target: string,
  readlink: (path: string) => string
): string | undefined {
  try {
    return readlink(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    if (code === 'EACCES' || code === 'EPERM') {
      throw new Error(`external process check unknown: permission denied while reading ${target}`, { cause: error });
    }
    throw new Error(`external process check unknown: cannot read ${target}`, { cause: error });
  }
}

function scanWithProc(
  root: string,
  procRoot: string,
  readdir: (path: string) => readonly string[],
  readlink: (path: string) => string,
  readFile: (path: string) => string,
  uid: number | undefined
): void {
  const pids = readdir(procRoot);
  for (const name of pids) {
    // PID 1 is the container init or system init. Unprivileged Linux commonly
    // cannot read its cwd, and init does not hold a user's worktree as cwd.
    if (!/^\d+$/u.test(name) || Number(name) === process.pid || Number(name) === 1) continue;
    const base = posix.join(procRoot, name);
    let cwd: string | undefined;
    try {
      cwd = readlink(posix.join(base, 'cwd'));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') continue;
      if (code === 'EACCES' || code === 'EPERM') {
        // Other users' processes are outside this checkout's control. Their
        // unreadable cwd is not evidence that they hold this worktree.
        let owner: string;
        try {
          owner = readFile(posix.join(base, 'status'));
        } catch (statusError) {
          const statusCode = (statusError as NodeJS.ErrnoException).code;
          if (statusCode === 'ENOENT' || statusCode === 'ENOTDIR') continue;
          throw new Error(`external process check unknown: cannot read owner of PID ${name}`, { cause: statusError });
        }
        const ownerUid = /^Uid:\s+(\d+)/mu.exec(owner)?.[1];
        if (ownerUid !== undefined && uid !== undefined && Number(ownerUid) !== uid) continue;
        throw new Error(`external process check unknown: permission denied while reading ${posix.join(base, 'cwd')}`, { cause: error });
      }
      throw new Error(`external process check unknown: cannot read ${posix.join(base, 'cwd')}`, { cause: error });
    }
    if (cwd && posix.isAbsolute(cwd) && isInside(root, posix.resolve(cwd))) {
      throw new Error(`worktree has an external process: ${name}`);
    }
    let descriptors: readonly string[];
    try {
      descriptors = readdir(posix.join(base, 'fd'));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') continue;
      if (code === 'EACCES' || code === 'EPERM') {
        throw new Error(`external process check unknown: permission denied while scanning PID ${name}`, { cause: error });
      }
      throw new Error(`external process check unknown: cannot scan PID ${name}`, { cause: error });
    }
    for (const descriptor of descriptors) {
      const target = readLink(posix.join(base, 'fd', descriptor), readlink);
      if (target && posix.isAbsolute(target) && isInside(root, posix.resolve(target))) {
        throw new Error(`worktree has an external process: ${name}`);
      }
    }
  }
}

/** Refuse removal when a process has the worktree as cwd or keeps one of its files open. */
export function assertNoExternalProcesses(
  root: string,
  dependencies: ProcessScanDependencies = {}
): void {
  const platform = dependencies.platform ?? process.platform;
  if (platform === 'darwin') {
    scanWithLsof(resolve(root), dependencies.lsof ?? runBoundedProcess);
    return;
  }
  if (platform === 'linux') {
    const canonicalRoot = posix.resolve(root);
    const readdir = dependencies.readdir ?? readdirSync;
    const readlink = dependencies.readlink ?? readlinkSync;
    const readFile = dependencies.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
    const uid = dependencies.uid ?? process.getuid?.();
    scanWithProc(canonicalRoot, dependencies.procRoot ?? '/proc', readdir, readlink, readFile, uid);
    return;
  }
  throw new Error(`external process check is unsupported on ${platform}`);
}
