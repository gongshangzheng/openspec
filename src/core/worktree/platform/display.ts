import type { ToolPresentation } from './contracts.js';

export interface WorktreeListItemView {
  readonly path: string;
  readonly branch: string | null;
  readonly head: string | null;
  readonly current: boolean;
  readonly detached: boolean;
  readonly locked: boolean;
  readonly prunable: boolean;
  readonly state: string;
  readonly config?: {
    readonly change: string | null;
    readonly defaultRemote: string | null;
    readonly remotes: readonly string[];
  } | null;
  readonly error?: string;
}

export interface WorktreeListView {
  readonly worktrees: readonly WorktreeListItemView[];
}

/** Paths, branches and agent metadata are data; keep control characters visible. */
export function displayValue(value: string): string {
  return value.replace(
    /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

/** The model only receives `summary`; details stay in the host-rendered result. */
export function present<Details>(
  state: ToolPresentation<Details>['state'],
  summary: string,
  details?: Details
): ToolPresentation<Details> {
  return details === undefined ? { state, summary } : { state, summary, details };
}

export type ToolResult<Details> = {
  content: { type: 'text'; text: string }[];
  details: Details | undefined;
};

export function toolResult<Details>(presentation: ToolPresentation<Details>): ToolResult<Details> {
  return {
    content: [{ type: 'text', text: presentation.summary }],
    details: presentation.details,
  };
}

export function formatWorktreeList(view: WorktreeListView, detailed = false): string {
  if (!view.worktrees.length) return '没有已登记的 Git 工作树。';
  return view.worktrees
    .map((worktree) => {
      const branch =
        worktree.branch ??
        (worktree.detached ? `分离 HEAD${worktree.head ? ` (${worktree.head.slice(0, 8)})` : ''}` : '无分支');
      const state = worktree.prunable
        ? '登记失效'
        : worktree.state === 'dirty'
          ? '有改动'
          : worktree.state === 'clean'
            ? '干净'
            : '状态未知';
      const labels = [
        worktree.current && '当前',
        state,
        worktree.locked && '已锁定',
        worktree.config?.change && `变更 ${displayValue(worktree.config.change)}`,
      ]
        .filter(Boolean)
        .join(' · ');
      const line = `${worktree.current ? '●' : ' '} ${displayValue(branch)}  ${labels}`;
      if (!detailed) return line;
      return [
        line,
        `  路径：${displayValue(worktree.path)}`,
        ...(worktree.head ? [`  提交：${displayValue(worktree.head)}`] : []),
        ...(worktree.config?.defaultRemote
          ? [`  默认远端：${displayValue(worktree.config.defaultRemote)}`]
          : []),
        ...(worktree.config?.remotes.length
          ? [`  远端：${worktree.config.remotes.map(displayValue).join(', ')}`]
          : []),
        ...(worktree.error ? [`  诊断：${displayValue(worktree.error)}`] : []),
      ].join('\n');
    })
    .join(detailed ? '\n\n' : '\n');
}
