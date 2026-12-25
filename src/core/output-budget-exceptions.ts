import type { InstructionBudgetEntry, InstructionBudgetViolation } from './instruction-guidance.js';

export const OUTPUT_BUDGET_EXCEPTIONS_VERSION = 1;

export interface OutputBudgetException {
  readonly version: 1;
  readonly key: string;
  readonly command: string;
  readonly maxUnits: number;
  readonly reason: string;
  readonly owner: string;
}

export interface OutputBudgetExceptionApplication {
  readonly unregisteredViolations: readonly InstructionBudgetViolation[];
  readonly exemptViolations: readonly InstructionBudgetViolation[];
  readonly invalidExceptions: readonly string[];
}

export const OUTPUT_BUDGET_EXCEPTIONS: readonly OutputBudgetException[] = [];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateOutputBudgetException(value: unknown, index: number): string | null {
  if (!isRecord(value)) return `OUTPUT_BUDGET_EXCEPTIONS[${index}] must be an object.`;
  const stringFields = ['key', 'command', 'reason', 'owner'] as const;
  for (const field of stringFields) {
    if (typeof value[field] !== 'string' || value[field].trim().length === 0) {
      return `OUTPUT_BUDGET_EXCEPTIONS[${index}].${field} must be a non-empty string.`;
    }
  }
  if (value.version !== OUTPUT_BUDGET_EXCEPTIONS_VERSION) {
    return `OUTPUT_BUDGET_EXCEPTIONS[${index}].version must be ${OUTPUT_BUDGET_EXCEPTIONS_VERSION}.`;
  }
  if (typeof value.maxUnits !== 'number' || !Number.isInteger(value.maxUnits) || value.maxUnits < 1) {
    return `OUTPUT_BUDGET_EXCEPTIONS[${index}].maxUnits must be a positive integer.`;
  }
  return null;
}

function exceptionKey(entry: InstructionBudgetEntry): string {
  return `${entry.command}\u0000${entry.key}`;
}

export function applyOutputBudgetExceptions(
  violations: readonly InstructionBudgetViolation[],
  exceptions: readonly unknown[] = OUTPUT_BUDGET_EXCEPTIONS
): OutputBudgetExceptionApplication {
  const exceptionsByKey = new Map<string, OutputBudgetException>();
  const invalidExceptions: string[] = [];
  for (const [index, exception] of exceptions.entries()) {
    const error = validateOutputBudgetException(exception, index);
    if (error) {
      invalidExceptions.push(error);
      continue;
    }
    const valid = exception as OutputBudgetException;
    const key = `${valid.command}\u0000${valid.key}`;
    if (exceptionsByKey.has(key)) {
      invalidExceptions.push(`OUTPUT_BUDGET_EXCEPTIONS declares '${valid.key}' for '${valid.command}' more than once.`);
      continue;
    }
    exceptionsByKey.set(key, valid);
  }

  const unregisteredViolations: InstructionBudgetViolation[] = [];
  const exemptViolations: InstructionBudgetViolation[] = [];
  for (const violation of violations) {
    const exception = exceptionsByKey.get(exceptionKey(violation.entry));
    if (exception && violation.units <= exception.maxUnits) {
      exemptViolations.push(violation);
    } else {
      unregisteredViolations.push(violation);
    }
  }
  return { unregisteredViolations, exemptViolations, invalidExceptions };
}
