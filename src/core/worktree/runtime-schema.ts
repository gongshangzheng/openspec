export const runtimeActions = [
  "inspect", "agents", "configure", "provision", "python", "server-enroll", "remote-sync",
  "remote-preserve", "remote-resources", "remote-python", "remote-observe", "closeout", "remove", "remote-remove",
] as const;

export const runtimeProperties = {
  action: { type: "string", enum: runtimeActions },
  previewOnly: { type: "boolean" },
  details: { type: "boolean" },
  closeout: { type: "object" },
  config: { type: "object" },
  budget: { type: "object" },
  argv: { type: "array", items: { type: "string" } },
  timeoutMs: { type: "integer", minimum: 1 },
  outputMaxBytes: { type: "integer", minimum: 1, maximum: 8192 },
  alias: { type: "string" },
  root: { type: "string" },
  change: { type: "string" },
  preset: { type: "string" },
  format: { type: "string", enum: ["bundle", "orca"] },
  adapter: { type: "string" },
  remote: { type: "string" },
  all: { type: "boolean" },
  commonCommit: { type: "string" },
  run: { type: "string" },
  task: { type: "string" },
  intent: { type: "string", enum: ["read-only", "continuing", "independent"] },
  isolationReason: { type: "string" },
  selfAddress: { type: "string" },
} as const;

export function validateRuntimeInput(args: Record<string, unknown>): void {
  if (!runtimeActions.some(action => action === args.action)) throw new Error("Unknown worktree_runtime action");
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(runtimeProperties, key)) throw new Error(`Unknown worktree_runtime argument: ${key}`);
    const type = runtimeProperties[key as keyof typeof runtimeProperties].type;
    if (type === "array" ? !Array.isArray(value) || value.some(v => typeof v !== "string" || v.includes("\0"))
      : type === "object" ? !value || typeof value !== "object" || Array.isArray(value)
      : type === "integer" ? !Number.isSafeInteger(value) || Number(value) < 1
      : typeof value !== type) throw new Error(`Invalid worktree_runtime argument: ${key}`);
  }
}
