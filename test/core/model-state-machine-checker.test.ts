import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import {
  MODEL_VIEW_SIDECAR_FILENAME,
  checkForbiddenModelViewSidecar,
  checkStateMachineModel,
  checkStateMachineModelFile,
  isLegacyModelPath,
  isValidFsmSlug,
  parseStateMachineModel,
  resolveFsmPath,
} from '../../src/core/model/index.js';
import {
  checkFsmDeltaContent,
  checkFsmDeltaEntries,
} from '../../src/core/model/state-machine-checker.js';

describe('fsms/<slug>.mmd state machine parser and checker', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-model-test-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('valid stateDiagram-v2 syntax and lightweight transition labels', () => {
    it('passes strict validation for a complete lifecycle state machine with 4-part labels', async () => {
      const modelPath = path.join(tempDir, 'change-lifecycle.mmd');
      const content = [
        '%% tspec-fsm: mode=full slug=change-lifecycle lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Proposed : new_change [valid_kebab_id] / create_change_dir # 仅写入基础目录与元数据',
        '    Proposed --> Specified : author_specs [has_delta_or_skip_specs] / write_spec_deltas # 必需层：外部契约',
        '    Specified --> Modeled : author_model [state_machine_needed] / write_model_mmd # 可选层',
        '    Specified --> Planned : author_tasks [specs_ready] / generate_tasks # 跳过可选层',
        '    Modeled --> Planned : author_tasks [model_valid] / derive_leaf_tasks # 从模型派生任务',
        '    Planned --> Executing : run_validate [clean] / unlock_waves # 启动执行',
        '    Executing --> Executing : run_wave [disjoint_files] / record_evidence # 循环波次',
        '    Executing --> Archived : request_archive [model_persistent] / promote_model # 长期提升',
        '    Archived --> [*] : move_completed [verified] / release_claim # 收尾',
      ].join('\n');
      await fs.writeFile(modelPath, content, 'utf-8');

      const result = await checkStateMachineModelFile(modelPath, { strict: true });

      expect(result.valid).toBe(true);
      expect(result.summary).toEqual({ errors: 0, warnings: 0, info: 0 });
      expect(result.model.metadata).toEqual({
        mode: 'full',
        slug: 'change-lifecycle',
        lifecycle: 'terminating',
        line: 1,
        explicit: true,
      });
      expect(result.model.transitions).toHaveLength(9);
      expect(result.model.transitions[0]).toMatchObject({
        from: '[*]',
        to: 'Proposed',
        event: 'new_change',
        guard: 'valid_kebab_id',
        effect: 'create_change_dir',
        note: '仅写入基础目录与元数据',
        line: 3,
      });
    });

    it('parses all optional combinations of event [guard] / effect # note and CRLF/BOM', () => {
      const content =
        '\uFEFF%% tspec-fsm: mode=full slug=crlf lifecycle=terminating\r\nstateDiagram-v2\r\n' +
        '    [*] --> A\r\n' +
        '    A --> B : start\r\n' +
        '    B --> C : check [ratio / base > 1 && (ok || force)]\r\n' +
        '    C --> D : proceed / emit_log\r\n' +
        '    D --> E : [auto_ready] / run_hook # 自动跳转\r\n' +
        '    E --> F : / cleanup_only # 仅副作用\r\n' +
        '    F --> [*] : finish # 仅事件与备注\r\n';

      const result = checkStateMachineModel(content, {
        filePath: path.join(tempDir, 'crlf.mmd'),
        strict: true,
      });

      expect(result.valid).toBe(true);
      expect(result.model.transitions[0]).toEqual({
        from: '[*]',
        to: 'A',
        line: 3,
      });
      expect(result.model.transitions[1]).toEqual({
        from: 'A',
        to: 'B',
        rawLabel: 'start',
        event: 'start',
        line: 4,
      });
      expect(result.model.transitions[2]).toMatchObject({
        event: 'check',
        guard: 'ratio / base > 1 && (ok || force)',
        line: 5,
      });
      expect(result.model.transitions[2].effect).toBeUndefined();
      expect(result.model.transitions[2].note).toBeUndefined();
      expect(result.model.transitions[3]).toMatchObject({
        event: 'proceed',
        effect: 'emit_log',
        line: 6,
      });
      expect(result.model.transitions[3].guard).toBeUndefined();
      expect(result.model.transitions[4]).toMatchObject({
        guard: 'auto_ready',
        effect: 'run_hook',
        note: '自动跳转',
        line: 7,
      });
      expect(result.model.transitions[4].event).toBeUndefined();
      expect(result.model.transitions[5]).toMatchObject({
        effect: 'cleanup_only',
        note: '仅副作用',
        line: 8,
      });
      expect(result.model.transitions[5].event).toBeUndefined();
      expect(result.model.transitions[5].guard).toBeUndefined();
      expect(result.model.transitions[6]).toMatchObject({
        event: 'finish',
        note: '仅事件与备注',
        line: 9,
      });
      expect(result.model.transitions[6].guard).toBeUndefined();
      expect(result.model.transitions[6].effect).toBeUndefined();
    });

    it('keeps validation unchanged when only # notes, %% comments, or note descriptions change', () => {
      const base = [
        '%% tspec-fsm: mode=full slug=sample lifecycle=terminating',
        'stateDiagram-v2',
        '    state "等待" as Idle',
        '    state "完成" as Done',
        '    [*] --> Idle : init [ready] / boot # 原始备注',
        '    Idle --> Done : finish / seal # 原始结束',
        '    Done --> [*]',
      ].join('\n');

      const edited = [
        '%% 新增顶部注释',
        '%% tspec-fsm: mode=full slug=sample lifecycle=terminating',
        'stateDiagram-v2',
        '    %% 内部注释 [未闭合括号不会报错',
        '    state "等待" as Idle',
        '    note right of Idle',
        '      节点描述包含 [未闭合 和 [] 与 Ghost --> Nowhere 以及 # 井号',
        '    end note',
        '    state "完成" as Done',
        '    [*] --> Idle : init [ready] / boot # 修改后的备注 [未闭合也不影响]',
        '    Idle --> Done : finish / seal # 另一段备注 []',
        '    Done --> [*]',
      ].join('\n');

      const first = checkStateMachineModel(base, { strict: true });
      const second = checkStateMachineModel(edited, { strict: true });

      expect(first.valid).toBe(true);
      expect(second.valid).toBe(true);
      expect(second.issues).toEqual([]);
    });
  });

  describe('node ID/label separation and native Mermaid notes', () => {
    it('parses both `state "标题" as ID` and `ID : 标题` into { id, label } and extracts note descriptions', () => {
      const content = [
        '%% tspec-fsm: mode=full slug=sample lifecycle=terminating',
        'stateDiagram-v2',
        '    state "待提案" as Proposed',
        '    Specified : 规格已定',
        '    [*] --> Proposed : create',
        '    Proposed --> Specified : specify',
        '    Specified --> Done : complete',
        '    Done --> [*]',
        '    note right of Proposed',
        '      记录需求动机与边界。',
        '        - 不包含实现细节',
        '    end note',
        '    note left of Specified : 外部可观测契约说明',
      ].join('\n');

      const result = checkStateMachineModel(content, { strict: true });

      expect(result.valid).toBe(true);
      const byId = new Map(result.model.states.map((state) => [state.id, state]));
      expect(byId.get('Proposed')).toMatchObject({
        id: 'Proposed',
        label: '待提案',
        description: '记录需求动机与边界。\n  - 不包含实现细节',
      });
      expect(byId.get('Specified')).toMatchObject({
        id: 'Specified',
        label: '规格已定',
        description: '外部可观测契约说明',
      });
      expect(byId.get('Done')).toMatchObject({
        id: 'Done',
        label: 'Done',
      });
      expect(byId.get('Done')?.description).toBeUndefined();
    });

    it('updates implicit node label when label declaration appears after transitions', () => {
      const content = [
        '%% tspec-fsm: mode=full slug=sample lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Review : submit',
        '    Review --> [*] : approve',
        '    Review : 人工复核',
      ].join('\n');

      const parsed = parseStateMachineModel(content);
      expect(parsed.issues).toEqual([]);
      expect(parsed.model.states).toEqual([
        expect.objectContaining({
          id: 'Review',
          label: '人工复核',
        }),
      ]);
    });

    it('reports ERROR for unclosed note blocks or notes targeting unknown states', () => {
      const unclosed = [
        '%% tspec-fsm: mode=full slug=unclosed-note lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Ready',
        '    Ready --> [*]',
        '    note right of Ready',
        '      忘记写结束标记',
      ].join('\n');

      const unclosedResult = checkStateMachineModel(unclosed, {
        filePath: path.join(tempDir, 'unclosed-note.mmd'),
      });
      expect(unclosedResult.valid).toBe(false);
      expect(unclosedResult.issues).toContainEqual(
        expect.objectContaining({
          level: 'ERROR',
          path: path.join(tempDir, 'unclosed-note.mmd'),
          line: 5,
        }),
      );

      const unknownTarget = [
        '%% tspec-fsm: mode=full slug=unknown-note lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Ready',
        '    Ready --> [*]',
        '    note left of Ghost',
        '      不存在的状态',
        '    end note',
      ].join('\n');

      const unknownResult = checkStateMachineModel(unknownTarget, {
        filePath: path.join(tempDir, 'unknown-note.mmd'),
      });
      expect(unknownResult.valid).toBe(false);
      expect(unknownResult.issues).toContainEqual(
        expect.objectContaining({
          level: 'ERROR',
          path: path.join(tempDir, 'unknown-note.mmd'),
          line: 5,
        }),
      );
    });
  });

  describe('guard syntax validation with file path and line number', () => {
    it('rejects empty [], unclosed [guard, multiple guards, unbalanced parens, and control chars', () => {
      const modelPath = path.join(tempDir, 'bad-guards.mmd');
      const content = [
        '%% tspec-fsm: mode=full slug=bad-guards lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> A : start [] / init',
        '    A --> B : step [unclosed / run',
        '    B --> C : step [g1] [g2] / run',
        '    C --> D : step [a && (b] / run',
        '    D --> E : step [bad\tguard] / run',
        '    E --> [*] : done / effect [misplaced]',
      ].join('\n');

      const result = checkStateMachineModel(content, { filePath: modelPath });

      expect(result.valid).toBe(false);
      const errorLines = result.issues
        .filter((issue) => issue.level === 'ERROR')
        .map((issue) => ({ path: issue.path, line: issue.line }));

      expect(errorLines).toEqual([
        { path: modelPath, line: 3 },
        { path: modelPath, line: 4 },
        { path: modelPath, line: 5 },
        { path: modelPath, line: 6 },
        { path: modelPath, line: 7 },
        { path: modelPath, line: 8 },
      ]);
    });

    it('rejects missing stateDiagram-v2 header', () => {
      const modelPath = path.join(tempDir, 'no-header.mmd');
      const result = checkStateMachineModel('flowchart TD\n    A --> B\n', {
        filePath: modelPath,
      });

      expect(result.valid).toBe(false);
      expect(result.issues[0]).toMatchObject({
        level: 'ERROR',
        path: modelPath,
        line: 1,
      });
    });
  });

  describe('structural graph checks (reachability, initial transition, deadlock, duplicates, composites)', () => {
    it('rejects disconnected machines but allows multiple entries into one machine', () => {
      const content = [
        '%% tspec-fsm: mode=full slug=order-flow lifecycle=persistent',
        'stateDiagram-v2',
        '    [*] --> Ready',
        '    [*] --> Waiting',
        '    Ready --> Ready : tick',
        '    Waiting --> Waiting : poll',
      ].join('\n');
      const separate = checkStateMachineModel(content, { strict: true });
      expect(separate.valid).toBe(false);
      expect(separate.issues).toContainEqual(expect.objectContaining({
        level: 'ERROR', line: 4, message: expect.stringMatching(/disconnected/i),
      }));
      const joined = checkStateMachineModel(`${content}\n    Waiting --> Ready : resume`, { strict: true });
      expect(joined.issues).toEqual([]);
      expect(joined.valid).toBe(true);
    });

    it('reports ERROR when initial [*] transition is missing', () => {
      const modelPath = path.join(tempDir, 'no-initial.mmd');
      const content = [
        '%% tspec-fsm: mode=full slug=no-initial lifecycle=terminating',
        'stateDiagram-v2',
        '    A --> B : move',
        '    B --> [*]',
      ].join('\n');

      const result = checkStateMachineModel(content, { filePath: modelPath });

      expect(result.valid).toBe(false);
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          level: 'ERROR',
          path: modelPath,
          message: expect.stringContaining('[*]'),
        }),
      );
    });

    it('reports ERROR naming unreachable isolated states with their declaration line', () => {
      const modelPath = path.join(tempDir, 'unreachable.mmd');
      const content = [
        '%% tspec-fsm: mode=full slug=unreachable lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Start : go',
        '    Start --> [*] : stop',
        '    state "孤立节点" as Orphan',
        '    GhostA --> GhostB : jump',
      ].join('\n');

      const result = checkStateMachineModel(content, { filePath: modelPath });

      expect(result.valid).toBe(false);
      const errors = result.issues.filter((issue) => issue.level === 'ERROR');
      expect(errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: modelPath,
            line: 5,
            message: expect.stringContaining('Orphan'),
          }),
          expect.objectContaining({
            path: modelPath,
            line: 6,
            message: expect.stringContaining('GhostA'),
          }),
          expect.objectContaining({
            path: modelPath,
            line: 6,
            message: expect.stringContaining('GhostB'),
          }),
        ]),
      );
    });

    it('reports ERROR for deadlock non-terminal states without outgoing transitions', () => {
      const modelPath = path.join(tempDir, 'deadlock.mmd');
      const content = [
        '%% tspec-fsm: mode=full slug=deadlock lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Active : start',
        '    Active --> Stuck : fail',
      ].join('\n');

      const relaxed = checkStateMachineModel(content, { filePath: modelPath, strict: false });
      expect(relaxed.valid).toBe(false);
      expect(relaxed.summary.errors).toBe(1);
      expect(relaxed.issues[0]).toMatchObject({
        level: 'ERROR',
        path: modelPath,
        message: expect.stringContaining('Stuck'),
      });

      const strict = checkStateMachineModel(content, { filePath: modelPath, strict: true });
      expect(strict.valid).toBe(false);
      expect(strict.summary.errors).toBe(1);
    });

    it('reports ERROR for pure cycles that cannot reach a terminal state', () => {
      const modelPath = path.join(tempDir, 'cycle.mmd');
      const content = [
        '%% tspec-fsm: mode=full slug=cycle lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> A : start',
        '    A --> B : step',
        '    B --> A : loop',
      ].join('\n');

      const result = checkStateMachineModel(content, { filePath: modelPath, strict: false });

      expect(result.valid).toBe(false);
      const errors = result.issues.filter((issue) => issue.level === 'ERROR');
      expect(errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: modelPath,
            line: 3,
            message: expect.stringContaining('Non-terminating state "A"'),
          }),
          expect.objectContaining({
            path: modelPath,
            line: 4,
            message: expect.stringContaining('Non-terminating state "B"'),
          }),
        ])
      );
    });

    it('reports ERROR when an unguarded transition shadows a guarded transition for the same state and event', () => {
      const modelPath = path.join(tempDir, 'ambiguous-event.mmd');
      const content = [
        '%% tspec-fsm: mode=full slug=ambiguous-event lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Open : init',
        '    Open --> Done : resolve',
        '    Open --> Failed : resolve [err]',
        '    Done --> [*]',
        '    Failed --> [*]',
      ].join('\n');

      const result = checkStateMachineModel(content, { filePath: modelPath, strict: false });

      expect(result.valid).toBe(false);
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          level: 'ERROR',
          path: modelPath,
          line: 5,
          message: expect.stringContaining('same state and event "resolve"'),
        })
      );
    });

    it('reports ERROR for duplicate competing labeled transitions sharing (from, event, guard)', () => {
      const modelPath = path.join(tempDir, 'duplicate.mmd');
      const content = [
        '%% tspec-fsm: mode=full slug=duplicate lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> A : init',
        '    A --> B : retry [allowed] / first_effect # 备注1',
        '    A --> B : retry [allowed] / second_effect # 备注2',
        '    B --> [*]',
      ].join('\n');

      const result = checkStateMachineModel(content, { filePath: modelPath, strict: false });

      expect(result.valid).toBe(false);
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          level: 'ERROR',
          path: modelPath,
          line: 5,
          message: expect.stringContaining('Duplicate competing transition'),
        }),
      );
    });

    it('reports WARNING for duplicate unlabeled transitions', () => {
      const modelPath = path.join(tempDir, 'duplicate-unlabeled.mmd');
      const content = [
        '%% tspec-fsm: mode=full slug=duplicate-unlabeled lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> A',
        '    A --> B',
        '    A --> B',
        '    B --> [*]',
      ].join('\n');

      const relaxed = checkStateMachineModel(content, { filePath: modelPath, strict: false });
      expect(relaxed.valid).toBe(true);
      expect(relaxed.issues).toContainEqual(
        expect.objectContaining({
          level: 'WARNING',
          path: modelPath,
          line: 5,
        }),
      );
    });

    it('reports ERROR for non-deterministic labeled transitions targeting different states', () => {
      const modelPath = path.join(tempDir, 'nondeterministic.mmd');
      const content = [
        '%% tspec-fsm: mode=full slug=nondeterministic lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Open : init',
        '    Open --> Done : go [ready]',
        '    Open --> Failed : go [ready]',
        '    Done --> [*]',
        '    Failed --> [*]',
      ].join('\n');

      const result = checkStateMachineModel(content, { filePath: modelPath, strict: false });

      expect(result.valid).toBe(false);
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          level: 'ERROR',
          path: modelPath,
          line: 5,
          message: expect.stringContaining('Non-deterministic transition'),
        }),
      );
    });

    it('reports WARNING (non-blocking) for parallel transitions sharing (from, to) with distinct events or guards', () => {
      const modelPath = path.join(tempDir, 'parallel.mmd');
      const content = [
        '%% tspec-fsm: mode=full slug=parallel lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Executing : start',
        '    Executing --> Archived : request_archive [model_persistent] / promote',
        '    Executing --> Archived : request_archive [model_ephemeral] / archive_only',
        '    Executing --> Archived : force_close / seal',
        '    Archived --> [*]',
      ].join('\n');

      const relaxed = checkStateMachineModel(content, { filePath: modelPath, strict: false });
      expect(relaxed.valid).toBe(true);
      expect(relaxed.summary).toEqual({ errors: 0, warnings: 2, info: 0 });
      expect(relaxed.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            level: 'WARNING',
            path: modelPath,
            line: 5,
            message: expect.stringContaining('Parallel transition'),
          }),
          expect.objectContaining({
            level: 'WARNING',
            path: modelPath,
            line: 6,
            message: expect.stringContaining('Parallel transition'),
          }),
        ]),
      );

      const strict = checkStateMachineModel(content, { filePath: modelPath, strict: true });
      expect(strict.valid).toBe(false);
      expect(strict.summary.warnings).toBe(2);
    });

    it('allows same event with distinct guards and unlabeled fan-out transitions', () => {
      const guarded = [
        '%% tspec-fsm: mode=full slug=sample lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Open',
        '    Open --> Done : resolve [ok]',
        '    Open --> Failed : resolve [err]',
        '    Done --> [*]',
        '    Failed --> [*]',
      ].join('\n');
      expect(checkStateMachineModel(guarded, { strict: true }).valid).toBe(true);

      const unlabeled = [
        '%% tspec-fsm: mode=full slug=sample lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Open',
        '    Open --> BranchA',
        '    Open --> BranchB',
        '    BranchA --> [*]',
        '    BranchB --> [*]',
      ].join('\n');
      expect(checkStateMachineModel(unlabeled, { strict: true }).valid).toBe(true);
    });

    it('supports simple composite state blocks and checks inner reachability', () => {
      const validComposite = [
        '%% tspec-fsm: mode=full slug=sample lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Active : boot',
        '    state "运行中" as Active {',
        '        [*] --> Running : enter',
        '        Running --> Paused : pause',
        '        Paused --> Running : resume',
        '        Running --> [*] : finish',
        '    }',
        '    Active --> [*] : shutdown',
      ].join('\n');

      const validResult = checkStateMachineModel(validComposite, { strict: true });
      expect(validResult.valid).toBe(true);
      expect(validResult.model.states).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'Active', label: '运行中', isComposite: true }),
          expect.objectContaining({ id: 'Running', parentId: 'Active' }),
          expect.objectContaining({ id: 'Paused', parentId: 'Active' }),
        ]),
      );

      const unclosedComposite = [
        '%% tspec-fsm: mode=full slug=sample lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Active',
        '    state Active {',
        '        [*] --> Running',
        '        Running --> [*]',
      ].join('\n');

      const unclosedResult = checkStateMachineModel(unclosedComposite);
      expect(unclosedResult.valid).toBe(false);
      expect(unclosedResult.issues).toContainEqual(
        expect.objectContaining({ level: 'ERROR', line: 4 }),
      );
    });
  });

  describe('tspec-fsm header metadata, legacy rejection, and cross-platform path containment', () => {
    it('requires mode, slug, and lifecycle before the diagram', () => {
      const content = [
        'stateDiagram-v2',
        '    [*] --> Ready : start',
        '    Ready --> [*] : done',
      ].join('\n');

      const result = checkStateMachineModel(content, { strict: true });
      expect(result.valid).toBe(false);
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          level: 'ERROR',
          line: 1,
          message: expect.stringMatching(/header.*mode.*slug.*lifecycle/i),
        }),
      );
    });

    it('rejects the old target header and any missing required field', () => {
      const bodies = [
        '%% tspec-fsm: mode=full slug=order-flow lifecycle=terminating target=order-flow',
        '%% tspec-fsm: mode=full slug=order-flow',
        '%% tspec-fsm: mode=full lifecycle=terminating',
        '%% tspec-fsm: slug=order-flow lifecycle=terminating',
        '%% tspec-fsm: mode=full slug=order-flow lifecycle=optional',
      ];

      for (const header of bodies) {
        const result = checkStateMachineModel(
          [header, 'stateDiagram-v2', '    [*] --> Ready', '    Ready --> [*]'].join('\n'),
          { filePath: 'fsms/order-flow.mmd' },
        );
        expect(result.valid).toBe(false);
        expect(result.issues[0]).toMatchObject({ level: 'ERROR', line: 1 });
        if (header.includes('target=')) {
          expect(result.issues[0].message).toMatch(/target.*no longer supported/i);
        } else {
          expect(result.issues[0].message).toMatch(/Missing|Invalid/);
        }
      }
    });

    it('rejects a slug that differs from the file basename', () => {
      const result = checkStateMachineModel(
        [
          '%% tspec-fsm: mode=full slug=other-flow lifecycle=terminating',
          'stateDiagram-v2',
          '    [*] --> Ready',
          '    Ready --> [*]',
        ].join('\n'),
        { filePath: 'fsms/order-flow.mmd' },
      );

      expect(result.valid).toBe(false);
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          level: 'ERROR',
          line: 1,
          message: expect.stringMatching(/slug "other-flow".*"order-flow"/i),
        }),
      );
    });

    it('applies terminal reachability only to terminating machines', () => {
      const body = [
        'stateDiagram-v2',
        '    [*] --> Running : start',
        '    Running --> Running : tick',
      ].join('\n');

      const persistent = checkStateMachineModel(
        ['%% tspec-fsm: mode=full slug=order-flow lifecycle=persistent', body].join('\n'),
        { filePath: 'fsms/order-flow.mmd', strict: true },
      );
      expect(persistent.valid).toBe(true);
      expect(persistent.model.metadata).toEqual({
        mode: 'full',
        slug: 'order-flow',
        lifecycle: 'persistent',
        line: 1,
        explicit: true,
      });

      const terminating = checkStateMachineModel(
        ['%% tspec-fsm: mode=full slug=order-flow lifecycle=terminating', body].join('\n'),
        { filePath: 'fsms/order-flow.mmd', strict: true },
      );
      expect(terminating.valid).toBe(false);
      expect(terminating.issues).toContainEqual(
        expect.objectContaining({
          level: 'ERROR',
          message: expect.stringMatching(/cannot reach a terminal/i),
        }),
      );
    });

    it('checks unreachable states, deadlocks, and ambiguity even for persistent machines', () => {
      const cases = [
        {
          body: [
            '    [*] --> Running : start',
            '    Isolated : unused',
            '    Running --> [*] : stop',
          ],
          message: /Unreachable isolated state "Isolated"/,
        },
        {
          body: [
            '    [*] --> Running : start',
            '    Stopped : stuck',
            '    Running --> Stopped : stop',
            '    Running --> [*] : terminate',
          ],
          message: /Deadlock non-terminal state "Stopped"/,
        },
        {
          body: [
            '    [*] --> Running : start',
            '    Running --> Paused : tick',
            '    Running --> Stopped : tick',
            '    Paused --> [*] : resume',
            '    Stopped --> [*] : finish',
          ],
          message: /Non-deterministic transition/,
        },
      ];

      for (const { body, message } of cases) {
        const result = checkStateMachineModel(
          [
            '%% tspec-fsm: mode=full slug=order-flow lifecycle=persistent',
            'stateDiagram-v2',
            ...body,
          ].join('\n'),
          { filePath: 'fsms/order-flow.mmd', strict: true },
        );
        expect(result.valid).toBe(false);
        expect(result.issues).toContainEqual(
          expect.objectContaining({ level: 'ERROR', message: expect.stringMatching(message) }),
        );
      }
    });

    it('rejects legacy %% openspec-model header, models/ directory, and model.mmd filename', () => {
      const legacyHeader = [
        '%% openspec-model: scope=persistent target=change-lifecycle',
        'stateDiagram-v2',
        '    [*] --> Ready',
        '    Ready --> [*]',
      ].join('\n');
      const headerRes = checkStateMachineModel(legacyHeader, { filePath: 'fsms/change-lifecycle.mmd' });
      expect(headerRes.valid).toBe(false);
      expect(headerRes.issues[0]).toMatchObject({ level: 'ERROR', line: 1 });

      expect(isLegacyModelPath('openspec/models/auth.mmd')).toBe('models-dir');
      expect(isLegacyModelPath('C:\\repo\\tspec\\models\\auth.mmd')).toBe('models-dir');
      expect(isLegacyModelPath('changes/c1/model.mmd')).toBe('model-file');
      expect(isLegacyModelPath('C:\\repo\\changes\\c1\\model.mmd')).toBe('model-file');
      expect(isLegacyModelPath('tspec/fsms/auth.mmd')).toBeNull();
      expect(isLegacyModelPath('C:\\repo\\tspec\\fsms\\auth.mmd')).toBeNull();

      const legacyFileParsed = parseStateMachineModel('stateDiagram-v2\n', {
        filePath: 'changes/c1/model.mmd',
      });
      expect(legacyFileParsed.issues[0]).toMatchObject({ level: 'ERROR' });

      const legacyDirParsed = parseStateMachineModel('stateDiagram-v2\n', {
        filePath: 'tspec/models/auth.mmd',
      });
      expect(legacyDirParsed.issues[0]).toMatchObject({ level: 'ERROR' });
    });

    it('rejects delta mode without a slug and invalid/traversal slugs', () => {
      const missingSlug = [
        '%% tspec-fsm: mode=delta lifecycle=terminating',
        'stateDiagram-v2',
        '%% ADDED',
        '    state Ready',
      ].join('\n');
      const missingRes = checkStateMachineModel(missingSlug);
      expect(missingRes.valid).toBe(false);
      expect(missingRes.issues[0]).toMatchObject({ level: 'ERROR', line: 1 });

      for (const badSlug of [
        '../escape',
        '..\\escape',
        'nested/model',
        'nested\\model',
        'C:\\evil',
        'UpperCase',
        'bad_underscore',
        'model.mmd',
      ]) {
        expect(isValidFsmSlug(badSlug)).toBe(false);
        const content = [
          `%% tspec-fsm: mode=full slug=${badSlug} lifecycle=terminating`,
          'stateDiagram-v2',
          '    [*] --> Ready',
          '    Ready --> [*]',
        ].join('\n');
        const res = checkStateMachineModel(content);
        expect(res.valid).toBe(false);
        expect(res.issues[0]).toMatchObject({ level: 'ERROR', line: 1 });
      }
    });

    it('enforces slug containment on both native paths and Windows backslash/drive paths', async () => {
      const fsmsDir = path.join(tempDir, 'tspec', 'fsms');
      await fs.mkdir(fsmsDir, { recursive: true });

      const resolvedNative = resolveFsmPath(fsmsDir, 'change-lifecycle');
      expect(resolvedNative).toBe(path.join(fsmsDir, 'change-lifecycle.mmd'));

      const winFsmsDir = 'C:\\workspace\\repo\\tspec\\fsms';
      const resolvedWin = resolveFsmPath(winFsmsDir, 'change-lifecycle', path.win32);
      expect(resolvedWin).toBe('C:\\workspace\\repo\\tspec\\fsms\\change-lifecycle.mmd');

      expect(() => resolveFsmPath(winFsmsDir, '..\\outside', path.win32)).toThrow();
      expect(() => resolveFsmPath(winFsmsDir, 'D:\\outside', path.win32)).toThrow();
      expect(() => resolveFsmPath('C:\\workspace\\repo\\tspec\\models', 'auth', path.win32)).toThrow(
        /models\//i,
      );
      expect(() => resolveFsmPath(fsmsDir, 'model')).toThrow(/model\.mmd/i);

      // Verify symlink escape inside real fsmsDir is rejected
      const outsideFile = path.join(tempDir, 'outside.mmd');
      await fs.writeFile(outsideFile, 'stateDiagram-v2\n', 'utf-8');
      const linkPath = path.join(fsmsDir, 'linked-escape.mmd');
      await fs.symlink(outsideFile, linkPath);

      expect(() => resolveFsmPath(fsmsDir, 'linked-escape')).toThrow();

      const symlinkModel = [
        '%% tspec-fsm: mode=full slug=linked-escape lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Ready',
        '    Ready --> [*]',
      ].join('\n');
      const symlinkCheck = checkStateMachineModel(symlinkModel, {
        filePath: path.join(tempDir, 'fsms', 'linked-escape.mmd'),
        modelsDir: fsmsDir,
      });
      expect(symlinkCheck.valid).toBe(false);
      expect(symlinkCheck.issues[0]).toMatchObject({
        level: 'ERROR',
        path: path.join(tempDir, 'fsms', 'linked-escape.mmd'),
        line: 1,
      });
    });
  });

  describe('declarative FSM delta set validation', () => {
    const baseContent = [
      '%% tspec-fsm: mode=full slug=order-flow lifecycle=terminating',
      'stateDiagram-v2',
      '    [*] --> Draft : create',
      '    Draft --> Active : submit [valid] / lock',
      '    Active --> [*]',
    ].join('\n');

    it('accepts valid ADDED/MODIFIED/REMOVED delta entries against a baseline', () => {
      const delta = [
        '%% tspec-fsm: mode=delta slug=order-flow lifecycle=terminating',
        'stateDiagram-v2',
        '%% ADDED',
        '    state Reviewing',
        '    Draft --> Reviewing : review [ready]',
        '%% MODIFIED',
        '    Draft --> Active : submit [valid] / notify',
        '%% REMOVED',
        '    Active --> [*]',
      ].join('\n');

      const report = checkFsmDeltaContent(delta, {
        filePath: 'fsms/order-flow.mmd',
        baseContent,
      });
      expect(report.valid).toBe(true);
      expect(report.issues).toEqual([]);
      expect(checkFsmDeltaContent(delta, { baseContent }).issues).toEqual([]);
      expect(checkStateMachineModel(delta, { baseContent }).issues).toEqual([]);
    });

    it('rejects duplicate targets, cancelling ADDED/REMOVED, ADDED conflicts, and missing MODIFIED/REMOVED targets', () => {
      const issues = checkFsmDeltaEntries(
        [
          { kind: 'state', id: 'Draft', section: 'ADDED', line: 3 },
          { kind: 'state', id: 'Review', section: 'ADDED', line: 4 },
          { kind: 'state', id: 'Review', section: 'REMOVED', line: 5 },
          { kind: 'state', id: 'Ghost', section: 'MODIFIED', line: 6 },
          { kind: 'state', id: 'Missing', section: 'REMOVED', line: 7 },
          { kind: 'transition', from: 'Draft', to: 'Active', event: 'submit', guard: 'valid', section: 'ADDED', line: 8 },
          { kind: 'transition', from: 'Draft', to: 'Active', event: 'submit', guard: 'valid', section: 'ADDED', line: 9 },
        ],
        {
          filePath: 'fsms/order-flow.mmd',
          baseModel: parseStateMachineModel(baseContent, { filePath: 'order-flow.mmd' }).model,
        },
      );

      expect(issues.every((issue) => issue.level === 'ERROR')).toBe(true);
      expect(issues.map((issue) => issue.line)).toEqual([3, 5, 6, 7, 8, 9]);
      expect(issues.some((issue) => /cancelling|both "%% ADDED"/i.test(issue.message))).toBe(true);
      expect(issues.some((issue) => /already exists/i.test(issue.message))).toBe(true);
      expect(issues.some((issue) => /does not exist/i.test(issue.message))).toBe(true);
    });

    it('rejects delta entries placed outside %% ADDED/MODIFIED/REMOVED headers', () => {
      const delta = [
        '%% tspec-fsm: mode=delta slug=order-flow lifecycle=terminating',
        'stateDiagram-v2',
        '    Draft --> Review : submit',
        '%% ADDED',
        '    state Review',
      ].join('\n');

      const report = checkFsmDeltaContent(delta, {
        filePath: 'fsms/order-flow.mmd',
        baseContent,
      });
      expect(report.valid).toBe(false);
      expect(report.issues).toContainEqual(
        expect.objectContaining({
          level: 'ERROR',
          line: 3,
          message: expect.stringMatching(/must appear under/i),
        }),
      );
    });
  });

  describe('file-isolated namespaces and forbidden model.view.json sidecar', () => {
    it('validates two independent FSM files sharing identical state names without global registry', async () => {
      const fsmsDir = path.join(tempDir, 'tspec', 'fsms');
      await fs.mkdir(fsmsDir, { recursive: true });

      const authPath = path.join(fsmsDir, 'auth-flow.mmd');
      const syncPath = path.join(fsmsDir, 'sync-flow.mmd');

      const sharedBody = [
        'stateDiagram-v2',
        '    state "空闲" as Idle',
        '    state "失败" as Failed',
        '    [*] --> Idle : boot',
        '    Idle --> Failed : fail [retry_exhausted]',
        '    Failed --> [*] : reset',
        '    Idle --> [*] : shutdown',
      ].join('\n');

      await fs.writeFile(authPath, `%% tspec-fsm: mode=full slug=auth-flow lifecycle=terminating\n${sharedBody}`, 'utf-8');
      await fs.writeFile(syncPath, `%% tspec-fsm: mode=full slug=sync-flow lifecycle=terminating\n${sharedBody}`, 'utf-8');

      const authResult = await checkStateMachineModelFile(authPath, { strict: true });
      const syncResult = await checkStateMachineModelFile(syncPath, { strict: true });

      expect(authResult.valid).toBe(true);
      expect(syncResult.valid).toBe(true);

      const entries = await fs.readdir(fsmsDir);
      expect(entries.sort()).toEqual(['auth-flow.mmd', 'sync-flow.mmd']);
    });

    it('warns when model.view.json exists in a change directory and never creates one', async () => {
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'sample-change');
      const fsmsDir = path.join(changeDir, 'fsms');
      await fs.mkdir(fsmsDir, { recursive: true });
      const modelPath = path.join(fsmsDir, 'sample-flow.mmd');
      await fs.writeFile(
        modelPath,
        '%% tspec-fsm: mode=full slug=sample-flow lifecycle=terminating\nstateDiagram-v2\n    [*] --> Ready\n    Ready --> [*]\n',
        'utf-8',
      );

      expect(checkForbiddenModelViewSidecar(changeDir)).toBeNull();

      await checkStateMachineModelFile(modelPath, { strict: true });
      const entriesAfterCheck = await fs.readdir(changeDir);
      expect(entriesAfterCheck).not.toContain(MODEL_VIEW_SIDECAR_FILENAME);

      const sidecarPath = path.join(changeDir, MODEL_VIEW_SIDECAR_FILENAME);
      await fs.writeFile(sidecarPath, '{"zoom": 1}\n', 'utf-8');

      const issue = checkForbiddenModelViewSidecar(changeDir);
      expect(issue).toMatchObject({
        level: 'WARNING',
        path: sidecarPath,
      });
    });
  });
});
