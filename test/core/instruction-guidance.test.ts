import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { WORKFLOW_ROLES, renderRoleContractText } from '../../src/commands/workflow/role-contract.js';
import {
  CLAIM_SCOPE_NEXT_HINT,
  INDEPENDENT_ACCEPTANCE_REMINDER,
} from '../../src/commands/task.js';
import { TASK_START_RECOMMENDATION } from '../../src/core/org-authoring-guidance.js';
import {
  OUTPUT_BUDGET_LIMIT,
  countEnglishWhitespaceWords,
  countOutputBudgetUnits,
  findInstructionBudgetViolations,
  formatInstructionBudgetWarning,
  instructionBudgetText,
  readInstructionGuidanceRegistry,
  type DynamicInstructionEntry,
} from '../../src/core/instruction-guidance.js';
import { buildDefaultDynamicInstructionEntries } from '../../src/core/instruction-guidance-registry.js';
import { formatTaskStartNextHint } from '../../src/commands/task.js';
import { SPLIT_DISPATCH_GUIDANCE, TASK_START_GUIDANCE } from '../../src/core/org-task-editor.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

describe('Instruction guidance registry', () => {
  it('registers production dynamic guidance without copying its text', () => {
    const entries = buildDefaultDynamicInstructionEntries();
    const byKey = new Map(entries.map((entry) => [entry.key, entry]));

    for (const role of WORKFLOW_ROLES) {
      expect(byKey.get(`role-contract.${role}`)?.segments).toEqual([
        TASK_START_GUIDANCE.message,
        renderRoleContractText(role),
      ]);
    }
    expect(byKey.get('task.submit')?.segments).toEqual([INDEPENDENT_ACCEPTANCE_REMINDER]);
    expect(byKey.get('task.next-runnable')?.segments).toEqual([CLAIM_SCOPE_NEXT_HINT]);
    expect(byKey.get('task.start')?.segments).toEqual([
      TASK_START_GUIDANCE.message,
      TASK_START_RECOMMENDATION,
      formatTaskStartNextHint('<change>'),
    ]);
    expect(byKey.get('task.reopen-continue')?.segments).toEqual([TASK_START_GUIDANCE.message]);
    expect(byKey.get('task.split')?.segments).toEqual([SPLIT_DISPATCH_GUIDANCE.message]);
  });

  it('requires every dynamic key to have a Markdown description page', async () => {
    const summary = await readInstructionGuidanceRegistry(
      repositoryRoot,
      buildDefaultDynamicInstructionEntries()
    );

    expect(summary.diagnostics).toEqual([]);
    const keyed = new Map(summary.budgetEntries.map((entry) => [entry.key, entry]));
    expect([...keyed.keys()].sort()).toEqual([
      'clarify',
      'role-contract.executor',
      'role-contract.planner',
      'role-contract.solo',
      'role-contract.verifier',
      'specs',
      'specs.review',
      'task.criterion.script',
      'task.dependency',
      'task.dependency.example1',
      'task.next-runnable',
      'task.reopen-continue',
      'task.split',
      'task.start',
      'task.submit',
    ]);
    expect(keyed.get('task.submit')?.dynamic).toBe(true);
    expect(keyed.get('task.dependency')?.dynamic).toBeUndefined();
  });

  it('includes the default description of static pages in the budget', async () => {
    const summary = await readInstructionGuidanceRegistry(
      repositoryRoot,
      buildDefaultDynamicInstructionEntries()
    );
    const staticKeys = summary.budgetEntries
      .filter((entry) => entry.dynamic !== true)
      .map((entry) => entry.key)
      .sort();

    expect(staticKeys).toEqual([
      'clarify',
      'specs',
      'specs.review',
      'task.criterion.script',
      'task.dependency',
      'task.dependency.example1',
    ]);
    const dependency = summary.budgetEntries.find((entry) => entry.key === 'task.dependency');
    expect(dependency?.command).toBe('tspec instructions task.dependency');
    expect(instructionBudgetText(dependency!)).toBe(
      'Define dependencies between existing tasks without editing the task body.'
    );
  });

  it('matches the budget fragments to production renderers', async () => {
    const entries = buildDefaultDynamicInstructionEntries();
    const summary = await readInstructionGuidanceRegistry(repositoryRoot, entries);
    const byKey = new Map(summary.budgetEntries.map((entry) => [entry.key, entry]));

    const startText = instructionBudgetText(byKey.get('task.start')!);
    expect(startText).toContain(TASK_START_GUIDANCE.message);
    expect(startText).toContain(TASK_START_RECOMMENDATION);
    expect(startText).toContain(formatTaskStartNextHint('<change>'));

    const soloText = instructionBudgetText(byKey.get('role-contract.solo')!);
    expect(soloText).toContain(renderRoleContractText('solo'));
  });

  it('keeps page validation diagnostics in their registry categories', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'instruction-guidance-diagnostics-'));
    const instructionRoot = path.join(root, 'instructions');
    await fs.mkdir(instructionRoot, { recursive: true });
    await fs.writeFile(
      path.join(instructionRoot, 'invalid-yaml.md'),
      '---\ndescription: [unclosed\n---\nBody.\n',
      'utf8'
    );
    try {
      const summary = await readInstructionGuidanceRegistry(root, []);
      expect(summary.diagnostics).toEqual([
        expect.objectContaining({ code: 'invalid_instruction_front_matter', path: 'invalid-yaml.md' }),
      ]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('reports duplicate and missing dynamic registrations precisely', async () => {
    const entries = buildDefaultDynamicInstructionEntries();
    const duplicated: DynamicInstructionEntry[] = [
      ...entries,
      { ...entries[0], command: `${entries[0].command} duplicate` },
    ];
    const summary = await readInstructionGuidanceRegistry(repositoryRoot, [
      ...duplicated,
      {
        key: 'task.unregistered',
        command: 'tspec task unregistered',
        source: { root: repositoryRoot, file: 'src/commands/task.ts', line: 269 },
        segments: ['Unregistered production guidance.'],
      },
    ]);

    expect(summary.diagnostics.map(({ code, message }) => ({ code, message })).sort())
      .toEqual([
        {
          code: 'dynamic_instruction_key_duplicate',
          message: `Dynamic Instruction key '${entries[0].key}' is registered more than once.`,
        },
        {
          code: 'dynamic_instruction_key_missing',
          message: "Dynamic Instruction key 'task.unregistered' has no Markdown description page.",
        },
      ]);
  });

  it('aggregates multi-line default fragments across an output', () => {
    const multiline = [
      'one two three four five six seven eight nine ten',
      'eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty',
      'twenty-one twenty-two',
    ].join('\n');
    const entry = {
      key: 'test.multiline',
      command: 'tspec test',
      source: { root: repositoryRoot, file: 'test/core/instruction-guidance.test.ts', line: 152 },
      segments: ['one two three', multiline],
    };

    expect(instructionBudgetText(entry)).toBe(`one two three\n${multiline}`);
    expect(countEnglishWhitespaceWords(instructionBudgetText(entry))).toBe(25);
    expect(findInstructionBudgetViolations([entry], 24)).toEqual([
      expect.objectContaining({ entry, units: 25, characters: 167, bytes: 167, budget: 24 }),
    ]);
    expect(findInstructionBudgetViolations([entry], 25)).toEqual([]);
  });

  it('measures CJK characters and non-CJK whitespace tokens as one whole entry', () => {
    expect(countOutputBudgetUnits('中文测试')).toBe(4);
    expect(countOutputBudgetUnits('中文 two three')).toBe(4);
    expect(countOutputBudgetUnits('中文\n中 文  four  five')).toBe(6);
    expect(countOutputBudgetUnits('split\tacross\nlines')).toBe(3);
  });

  it('formats the output budget warning without truncating text', () => {
    const entries = buildDefaultDynamicInstructionEntries();
    const expectedLines = new Map([
      ['role-contract.solo', 89],
      ['role-contract.planner', 89],
      ['role-contract.executor', 89],
      ['role-contract.verifier', 89],
      ['task.submit', 269],
      ['task.next-runnable', 389],
      ['task.start', 1985],
      ['task.reopen-continue', 1985],
      ['task.split', 1991],
    ]);
    for (const entry of entries) {
      expect(entry.source.line, entry.key).toBe(expectedLines.get(entry.key));
    }
    const violations = findInstructionBudgetViolations(entries);
    expect(violations.length).toBeGreaterThan(0);
    const reminder = violations.find((violation) => violation.entry.key === 'task.submit')!;
    const warning = formatInstructionBudgetWarning(reminder);

    expect(warning).toContain('task.submit (tspec task submit)');
    expect(warning).toContain('src/commands/task.ts:269');
    expect(warning).toContain(`${reminder.units} units`);
    expect(warning).toContain(`${reminder.characters} characters`);
    expect(warning).toContain(`${reminder.bytes} bytes`);
    expect(warning).toContain(`budget ${OUTPUT_BUDGET_LIMIT}`);
    expect(warning).toContain('no text was truncated');
    expect(instructionBudgetText(reminder.entry)).toBe(INDEPENDENT_ACCEPTANCE_REMINDER);
  });
});
