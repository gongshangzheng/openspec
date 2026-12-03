/** Sent on initialize so every MCP host sees the shared-directory rule once. */
export const MCP_INSTRUCTIONS =
  'Before changing files, check who else is working in this checkout: call the openspec_workspace tool, or run `openspec worktree agents --brief`. ' +
  'If it reports other visible assistants in the same worktree, tell the user before editing. ' +
  'Visibility is not proof that nobody is writing; an unavailable observation is not a clean directory.';

import { createRequire } from 'node:module';
import { HostAdapterProtocolError, type HostAdapterCliExecutor } from '../../core/host-adapters/protocol.js';
import { getMcpTool, listMcpTools, type McpToolContext, type McpToolDefinition } from './tools.js';

export type JsonRpcId = string | number | null;

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export interface McpToolCallResult {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: Record<string, unknown>;
  isError: boolean;
}

export interface McpServerOptions {
  defaultCwd?: string;
  executor?: HostAdapterCliExecutor;
  env?: NodeJS.ProcessEnv;
  serverVersion?: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

export const JSON_RPC_ERROR = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
] as const;

const DEFAULT_MCP_PROTOCOL_VERSION = '2025-03-26';

function loadPackageVersion(): string {
  try {
    const require = createRequire(import.meta.url);
    const pkg = require('../../../package.json') as { version?: string };
    return typeof pkg.version === 'string' && pkg.version.length > 0 ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidJsonRpcId(value: unknown): value is JsonRpcId {
  return (
    value === null ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function jsonRpcResult(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

function jsonRpcError(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function negotiateProtocolVersion(params: unknown): string {
  if (isPlainRecord(params) && typeof params.protocolVersion === 'string') {
    const requested = params.protocolVersion;
    if ((SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
      return requested;
    }
  }
  return DEFAULT_MCP_PROTOCOL_VERSION;
}

function toToolErrorResult(error: unknown): McpToolCallResult {
  if (error instanceof HostAdapterProtocolError) {
    const payload: Record<string, unknown> = {
      error: {
        code: error.code,
        message: error.message,
        ...(error.fix !== undefined ? { fix: error.fix } : {}),
        ...(error.target !== undefined ? { target: error.target } : {}),
        ...(error.exitCode !== undefined ? { exitCode: error.exitCode } : {}),
      },
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
      isError: true,
    };
  }

  const message = error instanceof Error ? error.message : String(error);
  const payload: Record<string, unknown> = {
    error: {
      code: 'internal_error',
      message,
    },
  };
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: true,
  };
}

/** Create a JSON-RPC 2.0 request/notification handler for OpenSpec's MCP tool surface. */
export function createMcpRequestHandler(options: {
  defaultCwd?: string;
  executor?: HostAdapterCliExecutor;
  env?: NodeJS.ProcessEnv;
  serverVersion?: string;
} = {}): {
  handleMessage: (message: unknown) => Promise<JsonRpcResponse | null>;
  tools: McpToolDefinition[];
} {
  const serverVersion = options.serverVersion ?? loadPackageVersion();
  const context: McpToolContext = {
    defaultCwd: options.defaultCwd ?? process.cwd(),
    executor: options.executor,
    env: options.env,
  };
  const tools = listMcpTools();

  const handleMessage = async (message: unknown): Promise<JsonRpcResponse | null> => {
    if (!isPlainRecord(message)) {
      return jsonRpcError(null, JSON_RPC_ERROR.INVALID_REQUEST, 'Invalid Request: expected a JSON object.');
    }

    const hasId = Object.prototype.hasOwnProperty.call(message, 'id') && message.id !== undefined;
    if (hasId && !isValidJsonRpcId(message.id)) {
      return jsonRpcError(null, JSON_RPC_ERROR.INVALID_REQUEST, 'Invalid Request: invalid id.');
    }
    const id: JsonRpcId | undefined = hasId ? (message.id as JsonRpcId) : undefined;

    if (message.jsonrpc !== '2.0' || typeof message.method !== 'string' || message.method.length === 0) {
      return jsonRpcError(id ?? null, JSON_RPC_ERROR.INVALID_REQUEST, 'Invalid Request.');
    }

    const { method, params } = message;

    if (id === undefined) {
      // Notifications must never receive a JSON-RPC response.
      return null;
    }

    switch (method) {
      case 'initialize': {
        if (params !== undefined && !isPlainRecord(params)) {
          return jsonRpcError(id, JSON_RPC_ERROR.INVALID_PARAMS, 'Invalid params for initialize.');
        }
        return jsonRpcResult(id, {
          protocolVersion: negotiateProtocolVersion(params),
          capabilities: {
            tools: {
              listChanged: false,
            },
          },
          serverInfo: {
            name: 'openspec',
            version: serverVersion,
          },
          instructions: MCP_INSTRUCTIONS,
        });
      }

      case 'ping':
        return jsonRpcResult(id, {});

      case 'tools/list':
        return jsonRpcResult(id, { tools });

      case 'tools/call': {
        if (!isPlainRecord(params) || typeof params.name !== 'string' || params.name.length === 0) {
          return jsonRpcError(id, JSON_RPC_ERROR.INVALID_PARAMS, 'Invalid params: expected tool name.');
        }
        if (params.arguments !== undefined && !isPlainRecord(params.arguments)) {
          return jsonRpcError(
            id,
            JSON_RPC_ERROR.INVALID_PARAMS,
            'Invalid params: tool arguments must be a JSON object.'
          );
        }

        const tool = getMcpTool(params.name);
        if (!tool) {
          return jsonRpcError(id, JSON_RPC_ERROR.INVALID_PARAMS, `Unknown tool: ${params.name}`);
        }

        const parsedArgs = tool.schema.safeParse(params.arguments ?? {});
        if (!parsedArgs.success) {
          return jsonRpcError(
            id,
            JSON_RPC_ERROR.INVALID_PARAMS,
            `Invalid arguments for ${params.name}: ${parsedArgs.error.issues
              .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
              .join('; ')}`,
            { issues: parsedArgs.error.issues }
          );
        }

        try {
          const payload = await tool.execute(parsedArgs.data, context);
          const result: McpToolCallResult = {
            content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
            structuredContent: payload,
            isError: false,
          };
          return jsonRpcResult(id, result);
        } catch (error) {
          return jsonRpcResult(id, toToolErrorResult(error));
        }
      }

      default:
        return jsonRpcError(id, JSON_RPC_ERROR.METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  };

  return { handleMessage, tools };
}

/**
 * Run the newline-delimited JSON-RPC 2.0 MCP server over stdio until `input` closes
 * and all in-flight tool calls have flushed their responses to `output`.
 */
export async function serveMcpStdio(options: McpServerOptions = {}): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const { handleMessage } = createMcpRequestHandler(options);

  const inFlight = new Set<Promise<void>>();
  let writeChain = Promise.resolve();
  let buffer = '';
  let ended = false;
  let settled = false;

  const enqueueWrite = (payload: unknown): Promise<void> => {
    const line = `${JSON.stringify(payload)}\n`;
    writeChain = writeChain.then(
      () =>
        new Promise<void>((resolve) => {
          const writableStream = output as NodeJS.WritableStream & { destroyed?: boolean };
          if (writableStream.destroyed || !output.writable) {
            resolve();
            return;
          }
          output.write(line, 'utf-8', () => resolve());
        })
    );
    return writeChain;
  };

  const processLine = (rawLine: string): void => {
    const trimmed = rawLine.replace(/\r$/u, '').trim();
    if (!trimmed) {
      return;
    }

    const task = (async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch (error) {
        await enqueueWrite(
          jsonRpcError(
            null,
            JSON_RPC_ERROR.PARSE_ERROR,
            `Parse error: ${error instanceof Error ? error.message : String(error)}`
          )
        );
        return;
      }

      if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
          await enqueueWrite(jsonRpcError(null, JSON_RPC_ERROR.INVALID_REQUEST, 'Invalid Request.'));
          return;
        }
        const responses = (await Promise.all(parsed.map((item) => handleMessage(item)))).filter(
          (item): item is JsonRpcResponse => item !== null
        );
        if (responses.length > 0) {
          await enqueueWrite(responses);
        }
        return;
      }

      const response = await handleMessage(parsed);
      if (response !== null) {
        await enqueueWrite(response);
      }
    })();

    inFlight.add(task);
    void task.finally(() => {
      inFlight.delete(task);
    });
  };

  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      input.off('data', onData);
      input.off('end', onEnd);
      input.off('close', onEnd);
      input.off('error', onError);
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const onData = (chunk: Buffer | string) => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf-8');
      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        processLine(line);
        newlineIndex = buffer.indexOf('\n');
      }
    };

    const onEnd = () => {
      if (ended) return;
      ended = true;
      if (buffer.trim().length > 0) {
        processLine(buffer);
        buffer = '';
      }
      Promise.all([...inFlight])
        .then(() => writeChain)
        .then(finish, (error) => {
          cleanup();
          reject(error);
        });
    };

    const onError = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    input.on('data', onData);
    input.on('end', onEnd);
    input.on('close', onEnd);
    input.on('error', onError);
    if ('resume' in input && typeof input.resume === 'function') {
      input.resume();
    }
  });
}
