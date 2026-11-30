import { z } from 'zod';

/** Built-in host/editor adapter identifiers governed by project-level switches. */
export const HOST_ADAPTER_IDS = ['pi', 'mcp', 'emacs'] as const;
export type HostAdapterId = (typeof HOST_ADAPTER_IDS)[number];

/** Configuration for a binary-switch host adapter (e.g., Pi or Emacs). */
export interface SimpleHostAdapterConfig {
  enabled?: boolean;
}

/** Configuration for the shared stdio MCP server and optional per-host overrides. */
export interface McpHostAdapterConfig {
  enabled?: boolean;
  hosts?: Record<string, boolean>;
}

/** Project-level host adapter enablement switches declared in `openspec/config.yaml`. */
export interface HostAdaptersConfig {
  pi?: SimpleHostAdapterConfig;
  mcp?: McpHostAdapterConfig;
  emacs?: SimpleHostAdapterConfig;
}

/** Resolved switch decision returned by {@link resolveHostAdapterSwitch}. */
export interface ResolvedHostAdapterSwitch {
  enabled: boolean;
  source: 'explicit' | 'host-explicit' | 'default';
}

const SimpleHostAdapterConfigSchema = z.object({
  enabled: z.boolean().optional(),
});

const McpHostAdapterConfigSchema = z.object({
  enabled: z.boolean().optional(),
  hosts: z.record(z.string(), z.boolean()).optional(),
});

/** Zod schema documenting and validating `openspec/config.yaml` `adapters` settings. */
export const HostAdaptersConfigSchema = z.object({
  pi: SimpleHostAdapterConfigSchema.optional(),
  mcp: McpHostAdapterConfigSchema.optional(),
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

function parseMcpHosts(raw: unknown): Record<string, boolean> | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainRecord(raw)) {
    console.warn(`Invalid 'adapters.mcp.hosts' field in config (must be object), ignoring`);
    return undefined;
  }

  const hosts: Record<string, boolean> = Object.create(null);
  let hasHost = false;
  for (const [hostId, hostValue] of Object.entries(raw)) {
    if (typeof hostValue === 'boolean') {
      hosts[hostId] = hostValue;
      hasHost = true;
    } else {
      console.warn(
        `Invalid 'adapters.mcp.hosts.${hostId}' field in config (must be a boolean), ignoring`
      );
    }
  }
  return hasHost ? hosts : undefined;
}

function parseMcpAdapter(raw: unknown): McpHostAdapterConfig | undefined {
  if (!isPlainRecord(raw)) {
    console.warn(`Invalid 'adapters.mcp' field in config (must be object), ignoring`);
    return undefined;
  }

  const unknownFields = Object.keys(raw).filter(
    (field) => field !== 'enabled' && field !== 'hosts'
  );
  if (unknownFields.length > 0) {
    console.warn(
      `Unknown field(s) in 'adapters.mcp': ${unknownFields.join(', ')}. Supported fields: enabled, hosts`
    );
  }

  const parsed: McpHostAdapterConfig = {};
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled === 'boolean') {
      parsed.enabled = raw.enabled;
    } else {
      console.warn(`Invalid 'adapters.mcp.enabled' field in config (must be a boolean)`);
    }
  }

  const hosts = parseMcpHosts(raw.hosts);
  if (hosts) {
    parsed.hosts = hosts;
  }

  return Object.keys(parsed).length > 0 ? parsed : undefined;
}

/**
 * Parse the optional `adapters` block from `openspec/config.yaml` with field-level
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
    if (adapterId === 'mcp') {
      const mcp = parseMcpAdapter(value);
      if (mcp) {
        parsed.mcp = mcp;
      }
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
 * Evaluate whether a project-scoped adapter (and optional MCP host target) is enabled.
 * Omitted switches default to enabled (`true`); setting `adapters.mcp.enabled: false`
 * disables all MCP hosts regardless of per-host overrides.
 */
export function resolveHostAdapterSwitch(
  projectConfig: { readonly adapters?: HostAdaptersConfig } | null | undefined,
  adapterId: HostAdapterId,
  hostId?: string
): ResolvedHostAdapterSwitch {
  if (adapterId === 'mcp') {
    const mcp = projectConfig?.adapters?.mcp;
    if (mcp?.enabled === false) {
      return { enabled: false, source: 'explicit' };
    }
    if (hostId !== undefined && mcp?.hosts && Object.prototype.hasOwnProperty.call(mcp.hosts, hostId)) {
      return { enabled: mcp.hosts[hostId]!, source: 'host-explicit' };
    }
    if (typeof mcp?.enabled === 'boolean') {
      return { enabled: mcp.enabled, source: 'explicit' };
    }
    return { enabled: true, source: 'default' };
  }

  const simpleEnabled = projectConfig?.adapters?.[adapterId]?.enabled;
  if (typeof simpleEnabled === 'boolean') {
    return { enabled: simpleEnabled, source: 'explicit' };
  }
  return { enabled: true, source: 'default' };
}
