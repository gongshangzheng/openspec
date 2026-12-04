import type { AgentObserver } from '../orca/agents.js';
import type { RunLocalCommand } from '../platform/contracts.js';
import {
  buildPreflight,
  canonicalTargetWithin,
  captureWorkspace,
  looksLikeProposal,
  proposalChange,
  type ProposalPreflight,
} from './workspace.js';

export const PROPOSAL_GUIDANCE =
  '提案工作区：读取提案 skill 或尝试写 proposal.org / proposal.md 都不构成继续意图。先在当前工作树调用 openspec_workspace intent=continuing 取得只读预检，才可写提案；独立工作区必须显式创建，并在另一个确认后切换。预检不授权实施。';

export interface ProposalGate {
  readonly block: boolean;
  readonly reason?: string;
  readonly preflight?: ProposalPreflight;
}

interface Approval {
  readonly generation: number;
  readonly root: string;
  readonly fingerprint: string;
  readonly intent: 'continuing' | 'independent';
}

/**
 * Session-scoped proposal state. An explicit tool assessment or trusted interactive
 * proposal entry establishes intent. A skill read can only refresh that assessment;
 * an attempted write never establishes intent.
 */
export class ProposalController {
  private generation = 0;
  private intent: Approval['intent'] | undefined;
  private approval: Approval | undefined;

  constructor(
    private readonly run: RunLocalCommand,
    private readonly agents: AgentObserver
  ) {}

  reset(): void {
    this.generation++;
    this.intent = undefined;
    this.approval = undefined;
  }

  /** Whether the current session explicitly selected continuing intent. */
  get continuing(): boolean {
    return this.intent === 'continuing';
  }

  /**
   * Record one explicit assessment. `continuing` establishes the automatic
   * preflight; a redundant `independent` assessment at the current checkout is
   * also usable, because the caller explicitly selected that workspace.
   */
  assess(
    cwd: string,
    intent: 'continuing' | 'independent',
    selfAddress?: string,
    selfLeaseSessionId?: string
  ): ProposalPreflight {
    this.intent = intent;
    const preflight = buildPreflight(this.run, cwd, this.agents, selfAddress, selfLeaseSessionId);
    this.approval =
      preflight.state === 'ready'
        ? {
            generation: this.generation,
            root: preflight.workspace.root,
            fingerprint: preflight.workspace.fingerprint,
            intent,
          }
        : undefined;
    return preflight;
  }

  /**
   * Refresh the automatic preflight before the next model decision. Without an
   * explicit continuing assessment this does not create approval.
   */
  refresh(cwd: string, selfAddress?: string, selfLeaseSessionId?: string): ProposalPreflight | undefined {
    if (!this.approval && this.intent !== 'continuing') return undefined;
    const preflight = buildPreflight(this.run, cwd, this.agents, selfAddress, selfLeaseSessionId);
    this.approval =
      preflight.state === 'ready'
        ? {
            generation: this.generation,
            root: preflight.workspace.root,
            fingerprint: preflight.workspace.fingerprint,
            intent: this.approval?.intent ?? 'continuing',
          }
        : undefined;
    return preflight;
  }

  /** Whether this session holds an approval for the current generation. */
  approved(): boolean {
    return this.approval !== undefined && this.approval.generation === this.generation;
  }

  /**
   * Gate a `write`/`edit` call on canonical target containment, the current
   * session/worktree and a freshly observed snapshot. Non-proposal targets are not
   * this controller's concern.
   */
  gateProposalWrite(
    cwd: string,
    input: string,
    selfAddress?: string,
    selfLeaseSessionId?: string
  ): ProposalGate {
    if (!looksLikeProposal(input)) return { block: false };
    const workspace = captureWorkspace(this.run, cwd);
    if (workspace.state !== 'observed') {
      return {
        block: true,
        reason: `无法确认当前工作树与 proposal.org / proposal.md 的包含关系；未写入。${workspace.error ? ` ${workspace.error}` : ''}`,
      };
    }
    let target;
    try {
      target = canonicalTargetWithin(workspace.root, cwd, input);
    } catch (error) {
      return {
        block: true,
        reason: `写入目标无法验证在当前工作树内：${error instanceof Error ? error.message : String(error)}。未写入。`,
      };
    }
    const change = proposalChange(target.relative);
    if (change === null) return { block: false };
    if (!this.approval || this.approval.generation !== this.generation) {
      return { block: true, reason: PROPOSAL_GUIDANCE };
    }
    if (this.intent === undefined) return { block: true, reason: PROPOSAL_GUIDANCE };
    const preflight = buildPreflight(this.run, cwd, this.agents, selfAddress, selfLeaseSessionId);
    if (preflight.state !== 'ready') {
      return {
        block: true,
        reason: `${preflight.summary} 目标为 ${change} 的提案文件；未写入。`,
        preflight,
      };
    }
    if (
      preflight.workspace.root !== this.approval.root ||
      preflight.workspace.fingerprint !== this.approval.fingerprint
    ) {
      this.approval = undefined;
      return {
        block: true,
        reason: '提案预检后工作树、分支、HEAD 或未提交状态已变化；请重新调用 openspec_workspace 评估后再写入。',
        preflight,
      };
    }
    return { block: false, preflight };
  }
}
