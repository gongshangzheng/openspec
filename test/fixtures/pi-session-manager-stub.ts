import { mkdirSync, readFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Test stand-in for Pi's `SessionManager`.
 *
 * The generated project extension imports `@earendil-works/pi-coding-agent`
 * directly, which is only resolvable inside a Pi process. Vitest aliases that
 * specifier here so tests can load the generated file without adding Pi as a
 * dependency. The stub keeps the observable contract the extension relies on:
 * a session file path per working directory, a header carrying that directory,
 * and leaf/node identity read back from the file.
 */

interface StubHeader {
  type: 'session';
  version: number;
  id: string;
  timestamp: string;
  cwd: string;
  parentSession?: string;
}

let counter = 0;

function defaultSessionDir(cwd: string): string {
  const base = process.env.PI_SESSION_STUB_DIR ?? path.join(os.tmpdir(), 'pi-session-stub');
  const safe = path.resolve(cwd).replace(/^[/\\]/, '').replace(/[/\\:]/g, '-');
  return path.join(base, '--' + safe + '--');
}

class StubSessionManager {
  private leafId: string | null = null;

  private constructor(
    private readonly sessionFile: string,
    private readonly header: StubHeader
  ) {}

  static create(
    cwd: string,
    sessionDir?: string,
    options?: { parentSession?: string }
  ): StubSessionManager {
    const dir = sessionDir ? path.resolve(sessionDir) : defaultSessionDir(cwd);
    mkdirSync(dir, { recursive: true });
    counter += 1;
    const header: StubHeader = {
      type: 'session',
      version: 1,
      id: 'stub-' + counter.toString(36) + '-' + Math.random().toString(36).slice(2, 8),
      timestamp: new Date().toISOString(),
      cwd: path.resolve(cwd),
      ...(options?.parentSession === undefined ? {} : { parentSession: options.parentSession }),
    };
    return new StubSessionManager(path.join(dir, header.id + '.jsonl'), header);
  }

  static open(file: string): StubSessionManager {
    const entries = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const header = entries.find((entry) => entry.type === 'session') as StubHeader | undefined;
    if (!header) throw new Error('stub session file has no header: ' + file);
    const manager = new StubSessionManager(path.resolve(file), header);
    const lastEntry = entries.filter((entry) => entry.type !== 'session').at(-1);
    manager.leafId = typeof lastEntry?.id === 'string' ? lastEntry.id : null;
    return manager;
  }

  getSessionFile(): string {
    return this.sessionFile;
  }

  getHeader(): StubHeader {
    return this.header;
  }

  getCwd(): string {
    return this.header.cwd;
  }

  getSessionId(): string {
    return this.header.id;
  }

  getLeafId(): string | null {
    return this.leafId;
  }

  getBranch(): Array<Record<string, unknown>> {
    return [];
  }
}

/**
 * Exported as a namespace with getters so a test can flip
 * `PI_SESSION_STUB=no-api` in the middle of a run and make the extension see a
 * Pi build without the session helpers.
 */
export const SessionManager = {
  get create() {
    if (process.env.PI_SESSION_STUB === 'no-api') return undefined;
    return StubSessionManager.create;
  },
  get open() {
    if (process.env.PI_SESSION_STUB === 'no-api') return undefined;
    return StubSessionManager.open;
  },
};
