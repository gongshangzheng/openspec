export type LocalCommand = 'git' | 'openspec';

export interface CommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Return nonzero exit codes; throw on launch failure, signal or timeout. */
export type RunLocalCommand = (
  command: LocalCommand,
  argv: readonly string[],
  options: {
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly maxBuffer: number;
    readonly env?: Readonly<Record<string, string>>;
  }
) => CommandResult;

export interface WorktreeCheckout {
  readonly path: string;
  readonly branch: string | null;
  readonly head: string | null;
  readonly main: boolean;
  readonly bare: boolean;
  readonly detached: boolean;
  readonly locked: boolean;
  readonly prunable: boolean;
}

export interface WorktreeTarget {
  readonly source: string;
  readonly path: string;
  readonly repository: string;
  readonly directory: string;
  readonly record: WorktreeCheckout;
}

export interface WorktreeIdentity {
  readonly worktree: string;
  readonly mainCheckout: string;
  readonly commonDir: string;
  readonly branch: string;
  readonly sha: string;
  readonly repository: string;
  readonly task: string;
}

export interface PlatformPaths {
  /** Relative path from canonical paths on the same platform; refuse paths outside root. */
  relativeWithin(root: string, target: string): string;
  /** Throw for unsafe or unverifiable directory ownership/access. */
  assertPrivateDirectory(path: string): void;
}

export type Confirmation = 'approved' | 'cancelled' | 'unavailable';

export interface WorkspaceBinding {
  readonly root: string;
  /** Opaque token used by the host to detect session or workspace changes. */
  readonly generation: string;
}

export interface ReviewRequest {
  readonly title: string;
  readonly target: string;
  readonly detail: string;
}

export type Confirm = (review: ReviewRequest, signal?: AbortSignal) => Promise<Confirmation>;

export interface ToolPresentation<Details = unknown> {
  readonly state: 'ok' | 'preview' | 'blocked' | 'unknown' | 'cancelled';
  /** The only default model-visible result. */
  readonly summary: string;
  /** Explicit detail views or machine consumers only. */
  readonly details?: Details;
}
