/** One compute reservation that a remote check or run must satisfy. */
export interface DeviceBudget {
  readonly device: string;
  readonly memoryBytes: number;
}

export interface ResourceBudget {
  readonly cpu: number;
  readonly rssBytes: number;
  readonly timeoutMs: number;
  readonly diskBytes: number;
  readonly gpu?: DeviceBudget;
  readonly gpus?: readonly DeviceBudget[];
}

export interface GpuIdentity {
  readonly uuid: string;
  readonly index: string;
}

const BUDGET_KEYS = ["cpu", "rssBytes", "diskBytes", "timeoutMs", "gpu", "gpus"] as const;
const GPU_KEYS = ["device", "memoryBytes"] as const;
const GPUS = /^GPU-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;
const INDEX = /^(?:0|[1-9]\d*)$/u;
/** Adapter output is returned only when the caller asked for it and bound it. */
export const MAX_OUTPUT_BYTES = 8_192;

function positiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function positiveNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * Require one complete, positive resource budget. A partial or open-ended budget
 * cannot be enforced on the adapter, so it refuses instead of guessing a default.
 */
export function validateResourceBudget(value: unknown): ResourceBudget {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("complete positive resource budget is required");
  }
  const budget = value as Record<string, unknown>;
  if (Object.keys(budget).some(key => !BUDGET_KEYS.includes(key as (typeof BUDGET_KEYS)[number]))) {
    throw new Error("complete positive resource budget is required");
  }
  if (
    !positiveInteger(budget.cpu) ||
    !positiveInteger(budget.rssBytes) ||
    !positiveInteger(budget.diskBytes) ||
    !positiveInteger(budget.timeoutMs) ||
    (budget.timeoutMs as number) > 2_147_483_647
  ) {
    throw new Error("complete positive resource budget is required");
  }
  if (budget.gpus !== undefined && (budget.gpu !== undefined || !Array.isArray(budget.gpus) || !budget.gpus.length)) {
    throw new Error("use either gpu or a nonempty gpus array");
  }
  const devices = budget.gpus ?? (budget.gpu === undefined ? [] : [budget.gpu]);
  for (const device of devices as unknown[]) {
    if (!device || typeof device !== "object" || Array.isArray(device)) {
      throw new Error("GPU device and memory budget are required");
    }
    const entry = device as Record<string, unknown>;
    if (
      Object.keys(entry).some(key => !GPU_KEYS.includes(key as (typeof GPU_KEYS)[number])) ||
      typeof entry.device !== "string" ||
      !entry.device.trim() ||
      !positiveInteger(entry.memoryBytes)
    ) {
      throw new Error("GPU device and memory budget are required");
    }
  }
  return value as ResourceBudget;
}

/** Capture is optional, but when requested it is bounded so output cannot flood a result. */
export function validateOutputLimit(value: unknown): void {
  if (value === undefined) return;
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_OUTPUT_BYTES) {
    throw new Error(`outputMaxBytes must be an integer from 1 to ${MAX_OUTPUT_BYTES}`);
  }
}

/**
 * Validate the identity a capacity check reports for a reserved accelerators.
 * The adapter must name exactly the devices and count the caller asked for.
 */
export function validateGpuIdentity(value: unknown, budget: ResourceBudget): GpuIdentity | GpuIdentity[] | undefined {
  const multi = budget.gpus !== undefined;
  if (budget.gpu === undefined && !multi) {
    if (value !== undefined) throw new Error("unexpected GPU identity");
    return undefined;
  }
  const budgets = (multi ? budget.gpus : [budget.gpu]) as readonly DeviceBudget[];
  if (!budgets.length) throw new Error("GPU device and memory budget are required");
  if (Array.isArray(value) !== multi) throw new Error("invalid GPU identity");
  const devices = (multi ? (value as unknown[]) : [value]) as unknown[];
  if (devices.length !== budgets.length) throw new Error("invalid GPU identity");
  const identities = devices.map((device, index): GpuIdentity => {
    if (!device || typeof device !== "object" || Array.isArray(device)) throw new Error("invalid GPU identity");
    const entry = device as Record<string, unknown>;
    if (Object.keys(entry).length !== 2) throw new Error("invalid GPU identity");
    if (typeof entry.index !== "string" || !INDEX.test(entry.index)) throw new Error("invalid GPU identity");
    if (typeof entry.uuid !== "string" || !GPUS.test(entry.uuid)) throw new Error("invalid GPU identity");
    if (![entry.uuid, entry.index].includes(budgets[index].device)) throw new Error("invalid GPU identity");
    return { uuid: entry.uuid, index: entry.index };
  });
  if (new Set(identities.map(device => device.uuid)).size !== identities.length) {
    throw new Error("duplicate physical GPU requested");
  }
  return multi ? identities : identities[0];
}
