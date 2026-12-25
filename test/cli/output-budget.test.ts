import { describe, expect, it } from 'vitest';
import {
  countOutputBudgetUnits,
  findInstructionBudgetViolations,
  formatInstructionBudgetWarning,
  type InstructionBudgetEntry,
} from '../../src/core/instruction-guidance.js';
import { applyOutputBudgetExceptions } from '../../src/core/output-budget-exceptions.js';
import { ensureCliBuilt } from '../helpers/run-cli.js';

const source = { root: process.cwd(), file: 'test/cli/output-budget.test.ts', line: 1 };

function entry(key: string, text: string): InstructionBudgetEntry {
  return { key, command: `tspec test ${key}`, source, segments: [text] };
}

describe('output budget', () => {
  it('scans rendered root help and requires source lines on dynamic warnings', async () => {
    await ensureCliBuilt();
    const { collectDefaultOutputBudgetEntries } = await import('../../dist/core/output-budget-registry.js');
    const { entries } = await collectDefaultOutputBudgetEntries();
    const rootHelp = entries.find((entry) => entry.key === 'help.root');
    expect(rootHelp?.command).toBe('tspec --help');
    expect(rootHelp?.segments.join('')).toContain('Usage: tspec [options] [command]');
    expect(entries.some((entry) => entry.key === 'help.task.tree')).toBe(true);

    const violations = findInstructionBudgetViolations(entries.filter((entry) => entry.dynamic === true));
    expect(violations.length).toBeGreaterThan(0);
    for (const warning of violations.map(formatInstructionBudgetWarning)) {
      expect(warning).toMatch(/at [^:]+:\d+:/u);
    }
  }, 60_000);

  it('measures a mixed entry without allowing line breaks to reset the budget', () => {
    expect(countOutputBudgetUnits('必须保留\npermissions\n必须保留\tpermissions')).toBe(10);
    const violation = findInstructionBudgetViolations([entry('mixed', '必须保留 permissions 必须保留 permissions')], 7);
    expect(violation).toHaveLength(1);
    expect(violation[0]).toMatchObject({
      units: 10,
      characters: '必须保留 permissions 必须保留 permissions'.length,
      bytes: Buffer.byteLength('必须保留 permissions 必须保留 permissions', 'utf8'),
      budget: 7,
    });
    const warning = formatInstructionBudgetWarning(violation[0]);
    expect(warning).toContain('test/cli/output-budget.test.ts:1');
    expect(warning).toContain('10 units');
    expect(warning).toContain('no text was truncated');
  });

  it('exempts only a matching exception at or below its explicit cap and rejects malformed tables', () => {
    const budgetEntry = entry('exception', 'one two three four');
    const violation = { entry: budgetEntry, units: 4, characters: 19, bytes: 19, budget: 3 };
    const application = applyOutputBudgetExceptions([violation], [
      { version: 1, key: 'exception', command: budgetEntry.command, maxUnits: 4, reason: 'verified contract wording', owner: 'owner' },
    ]);
    expect(application.exemptViolations).toEqual([violation]);
    expect(application.unregisteredViolations).toEqual([]);

    const overCap = applyOutputBudgetExceptions([violation], [
      { version: 1, key: 'exception', command: budgetEntry.command, maxUnits: 3, reason: 'too low', owner: 'owner' },
    ]);
    expect(overCap.unregisteredViolations).toEqual([violation]);

    const malformed = applyOutputBudgetExceptions([violation], [
      { version: 2, key: '', command: budgetEntry.command, maxUnits: 0, reason: '', owner: '' },
    ]);
    expect(malformed.invalidExceptions).toEqual([
      'OUTPUT_BUDGET_EXCEPTIONS[0].key must be a non-empty string.',
    ]);
    expect(malformed.invalidExceptions).toHaveLength(1);
    expect(malformed.invalidExceptions[0]).toContain('OUTPUT_BUDGET_EXCEPTIONS[0].');
  });
});
