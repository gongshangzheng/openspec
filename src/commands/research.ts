import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { OrgDocument, readOrgPropertyDrawer, type Heading } from '../core/parsers/org-structure.js';
import { parseOrgTasksDocument } from '../core/parsers/org-tasks.js';
import { readProjectConfig } from '../core/project-config.js';
import {
  researchEnablementDiagnostic,
  resolveResearchEnablement,
} from '../core/research/research-guidance.js';
import {
  parseReasoningEventsDocument,
  type ReasoningEvent,
} from '../core/research/reasoning-records.js';
import {
  parseResearchOrgDocument,
  RESEARCH_ENTITY_TYPE_SET,
  type ResearchOrgDocument,
} from '../core/research/org-entity-model.js';
import { StoreError } from '../core/store/errors.js';
import { formatReasoningDiagnostics, queryReasoningDiagnostics } from '../core/research/reasoning-diagnostics.js';
import {
  formatResearchQueryDiagnostic,
  queryResearchEntities,
  type ResearchLinkedSource,
  type ResearchLinkedTarget,
  type ResearchQueryEntity,
  type ResearchQueryResult,
  type ResearchTaskProjection,
} from '../core/research/query-guidance.js';
import { resolveRootForCommand } from '../core/root-selection.js';
import {
  researchDiagnosticsNullShape,
  researchQueryNullShape,
  type ResearchDiagnosticsOptions,
  type ResearchQueryOptions,
} from '../cli/commands/research.js';

const RESEARCH_BODY_LINK_REGEX = /\[\[research:([0-9a-f-]{36}):([0-9a-f-]{36})\](?:\[[^\]]*\])?\]/giu;
const SPEC_BODY_LINK_REGEX = /\[\[spec:([^\]|]+)\](?:\[[^\]]*\])?\]/gu;

interface EnabledResearchContext {
  rootPath: string;
  researchRoot: string;
  documents: readonly ResearchOrgDocument[];
  events: ReasoningEvent[];
  linkedSources: ResearchLinkedSource[];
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

  const { documents, linkedSources } = readResearchDocuments(enablement.researchRoot);
  return {
    rootPath: root.path,
    researchRoot: enablement.researchRoot,
    documents,
    events: readEvents(enablement.researchRoot),
    linkedSources,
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

  const expand = options.expand ?? [];
  const wantsLinked = expand.includes('linked');
  const wantsTasks = expand.includes('tasks');
  const linkedSources = wantsLinked ? loaded.linkedSources : [];
  const linkedTargets = wantsLinked
    ? readLinkedSpecTargets(path.dirname(loaded.researchRoot), linkedSources)
    : [];
  const tasks = wantsTasks
    ? readResearchTaskProjections(
        path.join(path.dirname(loaded.researchRoot), 'changes'),
        options.domain
      )
    : [];

  const result = queryResearchEntities({
    documents: loaded.documents,
    events: loaded.events,
    viewer_readers: options.viewer ?? [],
    linked_sources: linkedSources,
    linked_targets: linkedTargets,
    tasks,
    unreachable_sources: [],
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

function formatResearchSource(source: NonNullable<ResearchQueryEntity['source']>): string {
  return source.kind === 'repo'
    ? `repo:${source.name}:${source.target}@${source.commitOrVersion}`
    : `artifact:${source.name}@${source.commitOrVersion}`;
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
        entity.source === undefined ? undefined : `source=${formatResearchSource(entity.source)}`,
        `validity=${entity.validity.status}`,
        entity.validity.reasons.length === 0
          ? undefined
          : `reasons=${entity.validity.reasons.join(',')}`,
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
      lines.push(
        [
          `  linked ${link.target_kind}`,
          `source_uuid=${link.source_uuid}`,
          `target=${link.target}`,
          link.target_uuid === undefined ? undefined : `target_uuid=${link.target_uuid}`,
          link.target_type === undefined ? undefined : `target_type=${link.target_type}`,
          `valid=${link.valid}`,
        ]
          .filter((part): part is string => part !== undefined)
          .join(' ')
      );
    }
    for (const task of expansion.tasks) {
      lines.push(`  task ${task.task_id} entity_uuid=${task.entity_uuid} state=${task.state}`);
    }
  }
  for (const entry of result.diagnostics) {
    lines.push(formatResearchQueryDiagnostic(entry));
  }
  return lines.join('\n');
}

function readHeadingBodyText(doc: OrgDocument, heading: Heading): string {
  const drawer = readOrgPropertyDrawer(doc, heading);
  const bodyEnd = heading.children[0]?.index ?? heading.end;
  const start = drawer ? drawer.end + 1 : heading.index + 1;
  if (start >= bodyEnd) return '';
  return doc.lines.slice(start, bodyEnd).join('\n').trim();
}

function extractResearchLinkedSources(content: string): ResearchLinkedSource[] {
  const doc = new OrgDocument(content);
  const sources: ResearchLinkedSource[] = [];
  const visit = (headings: Heading[]): void => {
    for (const heading of headings) {
      const keyword = /^(\S+)/.exec(heading.title)?.[1];
      if (keyword && RESEARCH_ENTITY_TYPE_SET.has(keyword)) {
        const drawer = readOrgPropertyDrawer(doc, heading);
        const id = drawer?.properties.find((prop) => prop.key === 'ID')?.value;
        const text = readHeadingBodyText(doc, heading);
        if (id && text.length > 0) {
          sources.push({ entity_uuid: id.toLowerCase(), text });
        }
      }
      visit(heading.children);
    }
  };
  visit(doc.roots);
  return sources;
}

function isContainedPath(rootDir: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidate);
  return (
    resolvedCandidate === resolvedRoot ||
    resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)
  );
}

function readLinkedSpecTargets(
  planningRoot: string,
  linkedSources: readonly ResearchLinkedSource[]
): ResearchLinkedTarget[] {
  const changesRoot = path.join(planningRoot, 'changes');
  const specsRoot = path.join(planningRoot, 'specs');
  const targets = new Map<string, ResearchLinkedTarget>();
  for (const source of linkedSources) {
    for (const match of source.text.matchAll(SPEC_BODY_LINK_REGEX)) {
      const sections = (match[1] ?? '').split(':');
      if ((sections.length !== 3 && sections.length !== 4) || sections.some((part) => part.trim().length === 0)) {
        continue;
      }
      const [change, capability, requirement, scenario] = sections;
      const targetKey = `spec:${sections.join(':')}`;
      if (targets.has(targetKey)) continue;

      const changeSpecPath = path.join(changesRoot, change, 'specs', capability, 'spec.org');
      const mainSpecPath = path.join(specsRoot, capability, 'spec.org');
      const specPath =
        isContainedPath(changesRoot, changeSpecPath) && existsSync(changeSpecPath)
          ? changeSpecPath
          : isContainedPath(specsRoot, mainSpecPath) && existsSync(mainSpecPath)
            ? mainSpecPath
            : undefined;
      if (specPath === undefined) continue;

      try {
        const doc = new OrgDocument(readFileSync(specPath, 'utf8'));
        const reqHeading = findRequirementHeading(doc.roots, requirement);
        if (!reqHeading) continue;
        if (scenario !== undefined && !findScenarioHeading(reqHeading.children, scenario)) continue;
        const drawer = readOrgPropertyDrawer(doc, reqHeading);
        const readersRaw = drawer?.properties.find((prop) => prop.key === 'READERS')?.value;
        const readers = readersRaw
          ? readersRaw.split(',').map((entry) => entry.trim()).filter(Boolean)
          : [];
        targets.set(targetKey, { target: targetKey, kind: 'spec', readers, valid: true });
      } catch {
        continue;
      }
    }
  }
  return [...targets.values()];
}

function findRequirementHeading(headings: Heading[], requirement: string): Heading | undefined {
  for (const heading of headings) {
    const match = /^Requirement:[ \t]*(\S.*)$/i.exec(heading.title);
    if (match && match[1].trim() === requirement) return heading;
    const nested = findRequirementHeading(heading.children, requirement);
    if (nested) return nested;
  }
  return undefined;
}

function findScenarioHeading(headings: Heading[], scenario: string): Heading | undefined {
  for (const heading of headings) {
    const match = /^Scenario:[ \t]*(\S.*)$/i.exec(heading.title);
    if (match && match[1].trim() === scenario) return heading;
    const nested = findScenarioHeading(heading.children, scenario);
    if (nested) return nested;
  }
  return undefined;
}

function readResearchTaskProjections(
  changesRoot: string,
  domainId: string
): ResearchTaskProjection[] {
  if (!existsSync(changesRoot)) return [];
  const normalizedDomainId = domainId.toLowerCase();
  const projections: ResearchTaskProjection[] = [];
  let entries;
  try {
    entries = readdirSync(changesRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'archive') continue;
    const tasksPath = path.join(changesRoot, entry.name, 'tasks.org');
    if (!existsSync(tasksPath)) continue;
    try {
      const content = readFileSync(tasksPath, 'utf8');
      const parsed = parseOrgTasksDocument(content, tasksPath);
      const doc = new OrgDocument(content);
      const headingByLine = new Map<number, Heading>();
      const indexHeadings = (headings: Heading[]): void => {
        for (const heading of headings) {
          headingByLine.set(heading.index + 1, heading);
          indexHeadings(heading.children);
        }
      };
      indexHeadings(doc.roots);
      for (const item of parsed.tasks) {
        const heading = headingByLine.get(item.task.line);
        if (!heading) continue;
        const body = readHeadingBodyText(doc, heading);
        for (const match of body.matchAll(RESEARCH_BODY_LINK_REGEX)) {
          if (match[1]!.toLowerCase() !== normalizedDomainId) continue;
          projections.push({
            task_id: item.task.id,
            entity_uuid: match[2]!.toLowerCase(),
            state: item.task.state,
          });
        }
      }
    } catch {
      continue;
    }
  }
  return projections;
}

function readResearchDocuments(
  researchRoot: string
): { documents: readonly ResearchOrgDocument[]; linkedSources: ResearchLinkedSource[] } {
  const documents: ResearchOrgDocument[] = [];
  const linkedSources: ResearchLinkedSource[] = [];
  for (const fullPath of orgFiles(researchRoot)) {
    const content = readFileSync(fullPath, 'utf8');
    try {
      documents.push(parseResearchOrgDocument(content, fullPath));
      linkedSources.push(...extractResearchLinkedSources(content));
    } catch (error) {
      throw researchReadError();
    }
  }
  return { documents, linkedSources };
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

