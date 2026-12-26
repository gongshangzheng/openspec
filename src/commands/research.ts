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
import { resolveRootForCommand } from '../core/root-selection.js';
import { researchDiagnosticsNullShape, type ResearchDiagnosticsOptions } from '../cli/commands/research.js';

export async function researchDiagnosticsCommand(options: ResearchDiagnosticsOptions): Promise<void> {
  const root = await resolveRootForCommand(
    { store: options.store, cwd: options.cwd },
    { json: options.json, failurePayload: researchDiagnosticsNullShape() }
  );
  if (root === null) return;

  const projectConfig = readProjectConfig(root.path);
  const enablement = resolveResearchEnablement({ projectRoot: root.path, projectConfig });
  const isolation = researchEnablementDiagnostic(enablement);
  if (isolation) {
    throw new StoreError(isolation.next, isolation.code, {
      target: 'research.root',
      fix: isolation.next,
    });
  }

  const researchRoot = enablement.researchRoot;
  const viewers = options.viewer ?? [];
  const documents = readResearchDocuments(researchRoot, viewers);
  const events = readEvents(researchRoot, visibleEntityIds(documents, viewers));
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

function readResearchDocuments(
  researchRoot: string,
  viewers: readonly string[]
): readonly ResearchOrgDocument[] {
  const documents: ResearchOrgDocument[] = [];
  const viewerReaders = new Set(viewers);
  for (const fullPath of orgFiles(researchRoot)) {
    const content = readFileSync(fullPath, 'utf8');
    try {
      documents.push(parseResearchOrgDocument(content, fullPath));
    } catch (error) {
      const domainReaders = /^#\+DOMAIN_READERS:[ \t]*(.+)$/mu.exec(content)?.[1] ?? '';
      const authorized = domainReaders
        .split(',')
        .map((reader) => reader.trim())
        .some((reader) => reader.length > 0 && viewerReaders.has(reader));
      if (!authorized) {
        throw new StoreError(
          'Research data is unreadable for the requested viewer.',
          'research_read_error',
          {
            fix: 'Use a viewer authorized for the affected Research domain or repair the Research records.',
          }
        );
      }
      throw error;
    }
  }
  return documents;
}

function readEvents(researchRoot: string, visibleEntityIds: ReadonlySet<string>): ReasoningEvent[] {
  const events: ReasoningEvent[] = [];
  for (const fullPath of eventFiles(researchRoot)) {
    const content = readFileSync(fullPath, 'utf8');
    try {
      events.push(...parseReasoningEventsDocument(content, fullPath));
    } catch (error) {
      const referencedIds = [...content.matchAll(/^:ENTITY:[ \t]*([^\s]+)$/gmu)]
        .map((match) => match[1]!.toLowerCase());
      const visibleEvent = referencedIds.some((entityId) => visibleEntityIds.has(entityId));
      if (!visibleEvent) {
        throw new StoreError(
          'Research data is unreadable for the requested viewer.',
          'research_read_error',
          {
            fix: 'Use a viewer authorized for the affected Research domain or repair the Research records.',
          }
        );
      }
      throw error;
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

function visibleEntityIds(
  documents: readonly ResearchOrgDocument[],
  viewers: readonly string[]
): Set<string> {
  const ids = new Set<string>();
  const viewerReaders = new Set(viewers);
  for (const document of documents) {
    if (document.domain === undefined) continue;
    const domain = document.domain;
    for (const record of document.records) {
      const explicitReaders = record.properties.READERS === undefined ? undefined : record.readers;
      const effectiveReaders = explicitReaders ?? domain.domainReaders;
      if (explicitReaders?.some((reader) => !domain.domainReaders.includes(reader))) continue;
      if (!effectiveReaders.some((reader) => viewerReaders.has(reader))) continue;
      ids.add(record.uuid.toLowerCase());
    }
  }
  return ids;
}

