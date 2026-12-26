import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { readProjectConfig } from '../core/project-config.js';
import {
  researchEnablementDiagnostic,
  resolveResearchEnablement,
} from '../core/research/research-guidance.js';
import {
  parseReasoningEventsDocument,
  type ReasoningEvent,
} from '../core/research/reasoning-records.js';
import { parseResearchOrgDocument, type ResearchOrgDocument } from '../core/research/org-entity-model.js';
import { StoreError } from '../core/store/errors.js';
import { formatReasoningDiagnostics, queryReasoningDiagnostics } from '../core/research/reasoning-diagnostics.js';
import {
  formatResearchQueryDiagnostic,
  queryResearchEntities,
  type ResearchQueryResult,
} from '../core/research/query-guidance.js';
import { resolveRootForCommand } from '../core/root-selection.js';
import {
  researchDiagnosticsNullShape,
  researchQueryNullShape,
  type ResearchDiagnosticsOptions,
  type ResearchQueryOptions,
} from '../cli/commands/research.js';

interface EnabledResearchContext {
  documents: readonly ResearchOrgDocument[];
  events: ReasoningEvent[];
}

async function loadEnabledResearchContext(
  options: { store?: string; cwd?: string; json?: boolean },
  failurePayload: Record<string, unknown>
): Promise<EnabledResearchContext | null> {
  const root = await resolveRootForCommand(
    { store: options.store, cwd: options.cwd },
    { json: options.json, failurePayload }
  );
  if (root === null) return null;

  const projectConfig = readProjectConfig(root.path);
  const enablement = resolveResearchEnablement({ projectRoot: root.path, projectConfig });
  const isolation = researchEnablementDiagnostic(enablement);
  if (isolation) {
    throw new StoreError(isolation.next, isolation.code, {
      target: 'research.root',
      fix: isolation.next,
    });
  }

  return {
    documents: readResearchDocuments(enablement.researchRoot),
    events: readEvents(enablement.researchRoot),
  };
}

export async function researchDiagnosticsCommand(options: ResearchDiagnosticsOptions): Promise<void> {
  const loaded = await loadEnabledResearchContext(options, researchDiagnosticsNullShape());
  if (loaded === null) return;
  const { documents, events } = loaded;
  const result = queryReasoningDiagnostics({
    documents,
    events,
    viewer_readers: options.viewer ?? [],
    ...(options.closureRoot === undefined ? {} : { closure_root_uuids: options.closureRoot }),
    ...(options.entity === undefined && options.event === undefined && options.type === undefined &&
      options.derived === undefined && options.relation === undefined && options.scope === undefined
      ? {}
      : {
          query: {
            ...(options.entity === undefined ? {} : { entity_uuid: options.entity }),
            ...(options.event === undefined ? {} : { event_uuid: options.event }),
            ...(options.type === undefined ? {} : { entity_type: options.type }),
            ...(options.derived === undefined ? {} : { derived_status: options.derived }),
            ...(options.relation === undefined ? {} : { relation: options.relation }),
            ...(options.scope === undefined ? {} : { scope: options.scope }),
          },
        }),
  });

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(formatReasoningDiagnostics(result));
}

export async function researchQueryCommand(options: ResearchQueryOptions): Promise<void> {
  const loaded = await loadEnabledResearchContext(options, researchQueryNullShape());
  if (loaded === null) return;

  const result = queryResearchEntities({
    documents: loaded.documents,
    events: loaded.events,
    viewer_readers: options.viewer ?? [],
    query: {
      domain_id: options.domain,
      ...(options.entity === undefined ? {} : { entity_uuid: options.entity }),
      ...(options.type === undefined ? {} : { entity_type: options.type }),
      ...(options.state === undefined ? {} : { state: options.state }),
      ...(options.scope === undefined ? {} : { scope: options.scope }),
      ...(options.version === undefined ? {} : { version: options.version }),
      ...(options.expand === undefined ? {} : { expand: options.expand }),
    },
  });

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(formatResearchQueryResult(result));
}

function formatResearchQueryResult(result: ResearchQueryResult): string {
  const lines: string[] = [];
  for (const entity of result.entities) {
    lines.push(
      [
        `entity ${entity.entity_uuid}`,
        `type=${entity.entity_type}`,
        `domain=${entity.domain_id}`,
        entity.state === undefined ? undefined : `state=${entity.state}`,
        entity.version === undefined ? undefined : `version=${entity.version}`,
        `scope=${entity.scope.join(',')}`,
        `validity=${entity.validity.status}`,
      ]
        .filter((part): part is string => part !== undefined)
        .join(' ')
    );
  }
  for (const expansion of result.expansions) {
    lines.push(
      `expand ${expansion.dimension} entity=${expansion.entity_uuid} relations=${expansion.relations.length} linked=${expansion.linked.length} tasks=${expansion.tasks.length}`
    );
    for (const relation of expansion.relations) {
      lines.push(
        `  relation ${relation.relation_uuid} ${relation.relation_kind} ${relation.source_uuid} -> ${relation.target_uuid} (${relation.target_type})`
      );
    }
    for (const link of expansion.linked) {
      lines.push(`  linked ${link.target_kind} ${link.target} valid=${link.valid}`);
    }
    for (const task of expansion.tasks) {
      lines.push(`  task ${task.task_id} state=${task.state}`);
    }
  }
  for (const entry of result.diagnostics) {
    lines.push(formatResearchQueryDiagnostic(entry));
  }
  return lines.join('\n');
}

function readResearchDocuments(
  researchRoot: string
): readonly ResearchOrgDocument[] {
  const documents: ResearchOrgDocument[] = [];
  for (const fullPath of orgFiles(researchRoot)) {
    const content = readFileSync(fullPath, 'utf8');
    try {
      documents.push(parseResearchOrgDocument(content, fullPath));
    } catch (error) {
      throw researchReadError();
    }
  }
  return documents;
}

function readEvents(researchRoot: string): ReasoningEvent[] {
  const events: ReasoningEvent[] = [];
  for (const fullPath of eventFiles(researchRoot)) {
    const content = readFileSync(fullPath, 'utf8');
    try {
      events.push(...parseReasoningEventsDocument(content, fullPath));
    } catch (error) {
      throw researchReadError();
    }
  }
  return events;
}

function orgFiles(researchRoot: string): string[] {
  const files: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (entry.isFile() && entry.name.endsWith('.org') && !entry.name.endsWith('.events.org')) files.push(fullPath);
    }
  };
  walk(researchRoot);
  return files;
}

function eventFiles(researchRoot: string): string[] {
  const files: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (entry.isFile() && entry.name.endsWith('.events.org')) files.push(fullPath);
    }
  };
  walk(researchRoot);
  return files;
}

function researchReadError(): StoreError {
  return new StoreError(
    'Research data is unreadable for the requested viewer.',
    'research_read_error',
    {
      fix: 'Use a viewer authorized for the affected Research domain or repair the Research records.',
    }
  );
}

