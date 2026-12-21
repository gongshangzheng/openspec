import { z } from 'zod';

/** Built-in host/editor adapter identifiers governed by project-level switches. */
export const HOST_ADAPTER_IDS = ['pi', 'emacs'] as const;
export type HostAdapterId = (typeof HOST_ADAPTER_IDS)[number];

/** Configuration for a binary-switch host adapter (e.g., Pi or Emacs). */
export interface SimpleHostAdapterConfig {
  enabled?: boolean;
}

/** Project-level host adapter enablement switches declared in `tspec/config.yaml`. */
export interface HostAdaptersConfig {
  pi?: SimpleHostAdapterConfig;
  emacs?: SimpleHostAdapterConfig;
}

/** Resolved switch decision returned by {@link resolveHostAdapterSwitch}. */
export interface ResolvedHostAdapterSwitch {
  enabled: boolean;
  source: 'explicit' | 'default';
}

const SimpleHostAdapterConfigSchema = z.object({
  enabled: z.boolean().optional(),
});

/** Zod schema documenting and validating `tspec/config.yaml` `adapters` settings. */
export const HostAdaptersConfigSchema = z.object({
  pi: SimpleHostAdapterConfigSchema.optional(),
  emacs: SimpleHostAdapterConfigSchema.optional(),
});

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSimpleAdapter(
  adapterId: 'pi' | 'emacs',
  raw: unknown
): SimpleHostAdapterConfig | undefined {
  if (!isPlainRecord(raw)) {
    console.warn(`Invalid 'adapters.${adapterId}' field in config (must be object), ignoring`);
    return undefined;
  }

  const unknownFields = Object.keys(raw).filter((field) => field !== 'enabled');
  if (unknownFields.length > 0) {
    console.warn(
      `Unknown field(s) in 'adapters.${adapterId}': ${unknownFields.join(', ')}. Supported fields: enabled`
    );
  }

  if (raw.enabled === undefined) {
    return undefined;
  }
  if (typeof raw.enabled !== 'boolean') {
    console.warn(
      `Invalid 'adapters.${adapterId}.enabled' field in config (must be a boolean)`
    );
    return undefined;
  }
  return { enabled: raw.enabled };
}

/**
 * Parse the optional `adapters` block from `tspec/config.yaml` with field-level
 * resilience: malformed adapter entries or unknown keys emit warnings and are dropped
 * individually without discarding sibling settings.
 */
export function parseHostAdaptersConfig(raw: unknown): HostAdaptersConfig | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainRecord(raw)) {
    console.warn(`Invalid 'adapters' field in config (must be object)`);
    return undefined;
  }

  const supported = new Set<string>(HOST_ADAPTER_IDS);
  const parsed: HostAdaptersConfig = {};

  for (const [adapterId, value] of Object.entries(raw)) {
    if (!supported.has(adapterId)) {
      console.warn(
        `Unknown adapter ID '${adapterId}' in config. Supported adapter IDs: ${HOST_ADAPTER_IDS.join(', ')}`
      );
      continue;
    }
    const typedId = adapterId as 'pi' | 'emacs';
    const simple = parseSimpleAdapter(typedId, value);
    if (simple) {
      parsed[typedId] = simple;
    }
  }

  return Object.keys(parsed).length > 0 ? parsed : undefined;
}

/**
 * Evaluate whether a project-scoped adapter is enabled.
 * Omitted switches default to enabled (`true`).
 */
export function resolveHostAdapterSwitch(
  projectConfig: { readonly adapters?: HostAdaptersConfig } | null | undefined,
  adapterId: HostAdapterId
): ResolvedHostAdapterSwitch {
  const simpleEnabled = projectConfig?.adapters?.[adapterId]?.enabled;
  if (typeof simpleEnabled === 'boolean') {
    return { enabled: simpleEnabled, source: 'explicit' };
  }
  return { enabled: true, source: 'default' };
}
