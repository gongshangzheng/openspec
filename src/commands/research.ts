import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { readProjectConfig } from '../core/project-config.js';
import {
  researchEnablementDiagnostic,
  resolveResearchEnablement,
  scanResearchDocuments,
} from '../core/research/research-guidance.js';
import { parseReasoningEventsDocument, type ReasoningEvent } from '../core/research/reasoning-records.js';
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
    throw new Error(`${isolation.code}: ${isolation.next}`);
  }

  const researchRoot = enablement.researchRoot;
  const documents = scanResearchDocuments(enablement).filter((document) => !document.sourcePath.endsWith('.events.org'));
  const events = readEvents(researchRoot);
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

function readEvents(researchRoot: string): ReasoningEvent[] {
  const events: ReasoningEvent[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (entry.isFile() && entry.name.endsWith('.events.org')) {
        events.push(...parseReasoningEventsDocument(readFileSync(fullPath, 'utf8'), fullPath));
      }
    }
  };
  walk(researchRoot);
  return events;
}

