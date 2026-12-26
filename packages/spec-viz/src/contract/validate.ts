import type { ChangeIdentity, GraphSnapshot } from './snapshot.js';
import { SNAPSHOT_SCHEMA_VERSION } from './snapshot.js';
import type { GraphOverlay, MergedGraphSnapshot } from './overlay.js';
import { OVERLAY_SCHEMA_VERSION } from './overlay.js';
import { validateResearchGraphsPayload } from './research.js';

export type ValidationErrorCode =
  | 'unsupported-version'
  | 'missing-field'
  | 'invalid-type'
  | 'duplicate-id'
  | 'dangling-reference'
  | 'layout-field'
  | 'local-path'
  | 'change-mismatch'
  | 'revision-mismatch';

export interface ValidationError {
  readonly code: ValidationErrorCode;
  readonly path: string;
  readonly message: string;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ValidationError };

const layoutKeys = new Set([
  'layout',
  'position',
  'positions',
  'coordinates',
  'x',
  'y',
  'width',
  'height',
  'zoom',
  'viewport',
  'pinned',
  'pinnedNodes',
  'collapsed',
  'collapsedNodes',
  'filters',
  'filter',
  'selection',
  'selected',
  'selectedNodes',
  'theme',
  'themeMode',
  'view',
  'viewState'
]);

function fail<T>(error: ValidationError): ValidationResult<T> {
  return { ok: false, error };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredStringError(record: Record<string, unknown>, key: string, path: string): ValidationError | undefined {
  const value = record[key];
  if (value === undefined) {
    return { code: 'missing-field', path: `${path}.${key}`, message: `${key} is required` };
  }
  if (typeof value !== 'string') {
    return { code: 'invalid-type', path: `${path}.${key}`, message: `${key} must be a string` };
  }
  if (value.length === 0) {
    return { code: 'invalid-type', path: `${path}.${key}`, message: `${key} must not be empty` };
  }
  return undefined;
}

function optionalStringError(record: Record<string, unknown>, key: string, path: string): ValidationError | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    return { code: 'invalid-type', path: `${path}.${key}`, message: `${key} must be a string` };
  }
  return undefined;
}

function optionalRecordError(record: Record<string, unknown>, key: string, path: string): ValidationError | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) {
    return { code: 'invalid-type', path: `${path}.${key}`, message: `${key} must be an object` };
  }
  return undefined;
}

function optionalStringArrayError(record: Record<string, unknown>, key: string, path: string): ValidationError | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    return { code: 'invalid-type', path: `${path}.${key}`, message: `${key} must be an array` };
  }
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string') {
      return { code: 'invalid-type', path: `${path}.${key}[${index}]`, message: `${key} entries must be strings` };
    }
  }
  return undefined;
}

function layoutFieldError(record: Record<string, unknown>, path: string): ValidationError | undefined {
  for (const key of layoutKeys) {
    if (Object.hasOwn(record, key)) {
      return {
        code: 'layout-field',
        path: `${path}.${key}`,
        message: `snapshot must not contain layout or view state: ${key}`
      };
    }
  }
  return undefined;
}

function looksLikeLocalAbsolutePath(value: string): boolean {
  return value.startsWith('/') || value.startsWith('~/') || /^[A-Za-z]:[\\/]/.test(value);
}

function validateChange(value: unknown, path: string): ValidationResult<ChangeIdentity> {
  if (value === undefined) return fail({ code: 'missing-field', path, message: 'change is required' });
  if (!isPlainObject(value)) return fail({ code: 'invalid-type', path, message: 'change must be an object' });
  for (const key of ['id', 'title'] as const) {
    const error = requiredStringError(value, key, path);
    if (error) return fail(error);
    const fieldValue = value[key];
    if (typeof fieldValue === 'string' && looksLikeLocalAbsolutePath(fieldValue)) {
      return fail({ code: 'local-path', path: `${path}.${key}`, message: 'change must not contain a local absolute path' });
    }
  }
  return { ok: true, value: value as unknown as ChangeIdentity };
}

function validateNode(record: Record<string, unknown>, path: string): ValidationError | undefined {
  for (const key of ['id', 'kind', 'title'] as const) {
    const error = requiredStringError(record, key, path);
    if (error) return error;
  }
  for (const key of ['parentId', 'status'] as const) {
    const error = optionalStringError(record, key, path);
    if (error) return error;
  }
  const dataError = optionalRecordError(record, 'data', path);
  if (dataError) return dataError;
  return layoutFieldError(record, path);
}

function validateEdge(record: Record<string, unknown>, path: string): ValidationError | undefined {
  for (const key of ['id', 'from', 'to', 'kind'] as const) {
    const error = requiredStringError(record, key, path);
    if (error) return error;
  }
  for (const key of ['label', 'status'] as const) {
    const error = optionalStringError(record, key, path);
    if (error) return error;
  }
  return layoutFieldError(record, path);
}

function validateModelGraph(record: Record<string, unknown>, path: string): ValidationError | undefined {
  for (const key of ['id', 'kind'] as const) {
    const error = requiredStringError(record, key, path);
    if (error) return error;
  }
  const titleError = optionalStringError(record, 'title', path);
  if (titleError) return titleError;
  const graphLayoutError = layoutFieldError(record, path);
  if (graphLayoutError) return graphLayoutError;

  const nodesValue = record.nodes;
  if (nodesValue === undefined) return { code: 'missing-field', path: `${path}.nodes`, message: 'nodes is required' };
  if (!Array.isArray(nodesValue)) return { code: 'invalid-type', path: `${path}.nodes`, message: 'nodes must be an array' };
  const nodeIds = new Set<string>();
  for (const [index, nodeValue] of nodesValue.entries()) {
    const nodePath = `${path}.nodes[${index}]`;
    if (!isPlainObject(nodeValue)) return { code: 'invalid-type', path: nodePath, message: 'graph node must be an object' };
    for (const key of ['id', 'label'] as const) {
      const error = requiredStringError(nodeValue, key, nodePath);
      if (error) return error;
    }
    for (const key of ['kind', 'text'] as const) {
      const error = optionalStringError(nodeValue, key, nodePath);
      if (error) return error;
    }
    const dataError = optionalRecordError(nodeValue, 'data', nodePath);
    if (dataError) return dataError;
    const nodeLayoutError = layoutFieldError(nodeValue, nodePath);
    if (nodeLayoutError) return nodeLayoutError;
    const id = nodeValue.id as string;
    if (nodeIds.has(id)) return { code: 'duplicate-id', path: `${nodePath}.id`, message: `duplicate graph node id: ${id}` };
    nodeIds.add(id);
  }

  const edgesValue = record.edges;
  if (edgesValue === undefined) return { code: 'missing-field', path: `${path}.edges`, message: 'edges is required' };
  if (!Array.isArray(edgesValue)) return { code: 'invalid-type', path: `${path}.edges`, message: 'edges must be an array' };
  const edgeIds = new Set<string>();
  for (const [index, edgeValue] of edgesValue.entries()) {
    const edgePath = `${path}.edges[${index}]`;
    if (!isPlainObject(edgeValue)) return { code: 'invalid-type', path: edgePath, message: 'graph edge must be an object' };
    for (const key of ['id', 'from', 'to'] as const) {
      const error = requiredStringError(edgeValue, key, edgePath);
      if (error) return error;
    }
    for (const key of ['kind', 'label'] as const) {
      const error = optionalStringError(edgeValue, key, edgePath);
      if (error) return error;
    }
    const edgeLayoutError = layoutFieldError(edgeValue, edgePath);
    if (edgeLayoutError) return edgeLayoutError;
    const id = edgeValue.id as string;
    if (edgeIds.has(id)) return { code: 'duplicate-id', path: `${edgePath}.id`, message: `duplicate graph edge id: ${id}` };
    edgeIds.add(id);
    for (const endpoint of ['from', 'to'] as const) {
      const target = edgeValue[endpoint] as string;
      if (!nodeIds.has(target)) {
        return { code: 'dangling-reference', path: `${edgePath}.${endpoint}`, message: `graph edge references unknown node: ${target}` };
      }
    }
  }
  return undefined;
}

export function validateSnapshot(input: unknown): ValidationResult<GraphSnapshot> {
  if (!isPlainObject(input)) return fail({ code: 'invalid-type', path: '$', message: 'snapshot must be an object' });
  if (input.schemaVersion === undefined) {
    return fail({ code: 'missing-field', path: '$.schemaVersion', message: 'schemaVersion is required' });
  }
  if (input.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) {
    return fail({
      code: 'unsupported-version',
      path: '$.schemaVersion',
      message: `unsupported schemaVersion: ${String(input.schemaVersion)}`
    });
  }
  const rootLayoutError = layoutFieldError(input, '$');
  if (rootLayoutError) return fail(rootLayoutError);

  const changeResult = validateChange(input.change, '$.change');
  if (!changeResult.ok) return fail(changeResult.error);

  const revisionError = requiredStringError(input, 'revision', '$');
  if (revisionError) return fail(revisionError);

  const nodesValue = input.nodes;
  if (nodesValue === undefined) return fail({ code: 'missing-field', path: '$.nodes', message: 'nodes is required' });
  if (!Array.isArray(nodesValue)) return fail({ code: 'invalid-type', path: '$.nodes', message: 'nodes must be an array' });
  const nodeRecords: Record<string, unknown>[] = [];
  const nodeIds = new Set<string>();
  for (const [index, nodeValue] of nodesValue.entries()) {
    const path = `$.nodes[${index}]`;
    if (!isPlainObject(nodeValue)) return fail({ code: 'invalid-type', path, message: 'node must be an object' });
    const nodeError = validateNode(nodeValue, path);
    if (nodeError) return fail(nodeError);
    const id = nodeValue.id as string;
    if (nodeIds.has(id)) return fail({ code: 'duplicate-id', path: `${path}.id`, message: `duplicate node id: ${id}` });
    nodeIds.add(id);
    nodeRecords.push(nodeValue);
  }
  for (const [index, record] of nodeRecords.entries()) {
    const parentId = record.parentId;
    if (typeof parentId === 'string' && !nodeIds.has(parentId)) {
      return fail({ code: 'dangling-reference', path: `$.nodes[${index}].parentId`, message: `unknown parent node: ${parentId}` });
    }
  }

  const edgesValue = input.edges;
  if (edgesValue === undefined) return fail({ code: 'missing-field', path: '$.edges', message: 'edges is required' });
  if (!Array.isArray(edgesValue)) return fail({ code: 'invalid-type', path: '$.edges', message: 'edges must be an array' });
  const edgeIds = new Set<string>();
  for (const [index, edgeValue] of edgesValue.entries()) {
    const path = `$.edges[${index}]`;
    if (!isPlainObject(edgeValue)) return fail({ code: 'invalid-type', path, message: 'edge must be an object' });
    const edgeError = validateEdge(edgeValue, path);
    if (edgeError) return fail(edgeError);
    const id = edgeValue.id as string;
    if (edgeIds.has(id)) return fail({ code: 'duplicate-id', path: `${path}.id`, message: `duplicate edge id: ${id}` });
    edgeIds.add(id);
    for (const endpoint of ['from', 'to'] as const) {
      const target = edgeValue[endpoint] as string;
      if (!nodeIds.has(target)) {
        return fail({ code: 'dangling-reference', path: `${path}.${endpoint}`, message: `edge references unknown node: ${target}` });
      }
    }
  }

  if (input.graphs !== undefined) {
    if (!Array.isArray(input.graphs)) {
      return fail({ code: 'invalid-type', path: '$.graphs', message: 'graphs must be an array' });
    }
    const graphIds = new Set<string>();
    for (const [index, graphValue] of input.graphs.entries()) {
      const path = `$.graphs[${index}]`;
      if (!isPlainObject(graphValue)) return fail({ code: 'invalid-type', path, message: 'graph must be an object' });
      const graphError = validateModelGraph(graphValue, path);
      if (graphError) return fail(graphError);
      const id = graphValue.id as string;
      if (graphIds.has(id)) return fail({ code: 'duplicate-id', path: `${path}.id`, message: `duplicate graph id: ${id}` });
      graphIds.add(id);
    }
  }

  if (input.research !== undefined) {
    const researchResult = validateResearchGraphsPayload(input.research, '$.research');
    if (!researchResult.ok) return fail(researchResult.error);
  }

  return { ok: true, value: input as unknown as GraphSnapshot };
}

function validateRuntimeFacts(record: Record<string, unknown>, path: string): ValidationError | undefined {
  for (const key of ['state', 'waitReason', 'admissionBlock', 'assignment'] as const) {
    const error = optionalStringError(record, key, path);
    if (error) return error;
  }
  for (const key of ['evidence', 'conflicts'] as const) {
    const error = optionalStringArrayError(record, key, path);
    if (error) return error;
  }
  const timeline = record.timeline;
  if (timeline !== undefined) {
    if (!Array.isArray(timeline)) {
      return { code: 'invalid-type', path: `${path}.timeline`, message: 'timeline must be an array' };
    }
    for (const [index, eventValue] of timeline.entries()) {
      const eventPath = `${path}.timeline[${index}]`;
      if (!isPlainObject(eventValue)) {
        return { code: 'invalid-type', path: eventPath, message: 'timeline event must be an object' };
      }
      for (const key of ['at', 'kind'] as const) {
        const error = requiredStringError(eventValue, key, eventPath);
        if (error) return error;
      }
      const messageError = optionalStringError(eventValue, 'message', eventPath);
      if (messageError) return messageError;
    }
  }
  return undefined;
}

export function validateOverlay(input: unknown): ValidationResult<GraphOverlay> {
  if (!isPlainObject(input)) return fail({ code: 'invalid-type', path: '$', message: 'overlay must be an object' });
  if (input.schemaVersion === undefined) {
    return fail({ code: 'missing-field', path: '$.schemaVersion', message: 'schemaVersion is required' });
  }
  if (input.schemaVersion !== OVERLAY_SCHEMA_VERSION) {
    return fail({
      code: 'unsupported-version',
      path: '$.schemaVersion',
      message: `unsupported schemaVersion: ${String(input.schemaVersion)}`
    });
  }
  const rootLayoutError = layoutFieldError(input, '$');
  if (rootLayoutError) return fail(rootLayoutError);

  const changeResult = validateChange(input.change, '$.change');
  if (!changeResult.ok) return fail(changeResult.error);

  for (const key of ['baseRevision', 'producedAt'] as const) {
    const error = requiredStringError(input, key, '$');
    if (error) return fail(error);
  }

  const nodesValue = input.nodes;
  if (nodesValue === undefined) return fail({ code: 'missing-field', path: '$.nodes', message: 'nodes is required' });
  if (!isPlainObject(nodesValue)) return fail({ code: 'invalid-type', path: '$.nodes', message: 'nodes must be an object keyed by node id' });
  for (const [nodeId, factsValue] of Object.entries(nodesValue)) {
    if (nodeId.length === 0) {
      return fail({ code: 'invalid-type', path: '$.nodes', message: 'overlay node id must not be empty' });
    }
    const path = `$.nodes[${JSON.stringify(nodeId)}]`;
    if (!isPlainObject(factsValue)) return fail({ code: 'invalid-type', path, message: 'node runtime facts must be an object' });
    const factsError = validateRuntimeFacts(factsValue, path);
    if (factsError) return fail(factsError);
  }
  return { ok: true, value: input as unknown as GraphOverlay };
}

export function mergeOverlay(
  snapshot: GraphSnapshot,
  overlay?: GraphOverlay
): ValidationResult<MergedGraphSnapshot> {
  if (overlay === undefined) return { ok: true, value: snapshot };
  if (overlay.change.id !== snapshot.change.id || overlay.change.title !== snapshot.change.title) {
    return fail({ code: 'change-mismatch', path: '$.change', message: 'overlay change does not match snapshot change' });
  }
  if (overlay.baseRevision !== snapshot.revision) {
    return fail({ code: 'revision-mismatch', path: '$.baseRevision', message: 'overlay baseRevision does not match snapshot revision' });
  }
  const nodeIds = new Set(snapshot.nodes.map((node) => node.id));
  for (const nodeId of Object.keys(overlay.nodes)) {
    if (!nodeIds.has(nodeId)) {
      return fail({ code: 'dangling-reference', path: `$.nodes[${JSON.stringify(nodeId)}]`, message: `overlay references unknown node: ${nodeId}` });
    }
  }
  return {
    ok: true,
    value: {
      ...snapshot,
      nodes: snapshot.nodes.map((node) => {
        const runtime = overlay.nodes[node.id];
        return runtime === undefined ? node : { ...node, runtime };
      })
    }
  };
}
