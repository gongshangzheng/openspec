import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  ALLOWED_RELATION_SOURCES,
  ALLOWED_RELATION_TARGETS,
  ENTITY_FIELD_SPECS,
  parseReasoningDocument,
  parseReasoningEventsDocument,
  REASONING_RELATION_KINDS,
  type ReasoningEvent,
  type ReasoningRelationKind,
} from './reasoning-records.js';
import {
  RESEARCH_ENTITY_TYPES,
  type ResearchEntityType,
  type ResearchOrgDocument,
  type ResearchRecord,
} from './org-entity-model.js';
import {
  buildMergedResearchView,
  declaredResearchClosureRoots,
  evaluateResearchClosure,
} from './research-publication.js';
import { stableRelationUuid } from './query-guidance.js';
import { resolvePlanningRootPath } from '../project-dir.js';
import type { ProjectConfig } from '../project-config.js';
import type { ResearchReverificationBlocker } from '../change-status-policy.js';

export const RESEARCH_STAGES = ['planning', 'researching', 'executing', 'accepting'] as const;
export type ResearchStage = (typeof RESEARCH_STAGES)[number];

export interface ResearchEntityDefinition {
  readonly type: ResearchEntityType;
  readonly role: string;
  readonly requiredProperties: readonly string[];
  readonly optionalProperties: readonly string[];
  readonly allowedRelations: readonly {
    readonly kind: ReasoningRelationKind;
    readonly targetTypes: readonly ResearchEntityType[] | 'any';
  }[];
}

const RESEARCH_ENTITY_ROLES: Readonly<Record<ResearchEntityType, string>> = {
  QUESTION: 'Research question specifying metric reference, stop condition, scope, and version.',
  DEF: 'Exact definition of a metric, term, or symbol.',
  AXIOM: 'Premise accepted without proof within the declared scope.',
  LEMMA: 'Result derived from existing basis records.',
  OBS: 'Immutable observation instance with attribute, observed timestamp, source, scope, and optional object version.',
  HYP: 'Testable explanation formed from research basis records; tracks lifecycle state independently of EXP.',
  EXP: 'Strict single-variable experiment verifying a hypothesis; tracks lifecycle state independently of HYP.',
  CONC: 'Final conclusion with explicit scope and structured supporting chain.',
  JUDGMENT: 'Independent evaluation or anomaly review judgment referencing a target entity and evidence.',
};

export const RESEARCH_ENTITY_DEFINITIONS: readonly ResearchEntityDefinition[] =
  RESEARCH_ENTITY_TYPES.map((type) => ({
    type,
    role: RESEARCH_ENTITY_ROLES[type],
    requiredProperties: ENTITY_FIELD_SPECS[type].required,
    optionalProperties: ENTITY_FIELD_SPECS[type].optional,
    allowedRelations: REASONING_RELATION_KINDS.filter((kind) =>
      ALLOWED_RELATION_SOURCES[kind].has(type)
    ).map((kind) => {
      const targets = ALLOWED_RELATION_TARGETS[kind];
      return {
        kind,
        targetTypes: targets === undefined ? 'any' : [...targets].sort(),
      };
    }),
  }));

export function formatResearchEntityDefinitions(
  definitions: readonly ResearchEntityDefinition[] = RESEARCH_ENTITY_DEFINITIONS
): string {
  return definitions
    .map((entry) => {
      const props = [...entry.requiredProperties, ...entry.optionalProperties].join(',');
      const relations =
        entry.allowedRelations.length === 0
          ? 'none'
          : entry.allowedRelations
              .map(
                (rel) =>
                  `${rel.kind}->${rel.targetTypes === 'any' ? 'any' : rel.targetTypes.join('|')}`
              )
              .join(',');
      return `${entry.type}: ${entry.role} props=[${props}] relations=[${relations}]`;
    })
    .join('\n');
}

export const RESEARCH_RELATION_PROPERTIES: ReadonlySet<string> = new Set([
  'FROM',
  'ASSUMES',
  'BY',
  'REFUTES',
]);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface ResearchEnablement {
  readonly enabled: boolean;
  readonly researchRoot: string;
  readonly rootPresent: boolean;
}

export interface ResearchStageGuidance {
  readonly stage: ResearchStage;
  readonly next: string;
}

export interface ResearchReferenceDiagnostic {
  readonly code: 'invalid_relation_target' | 'dangling_reference';
  readonly entity_uuid: string;
  readonly relation_uuid: string;
  readonly source_type: ResearchEntityType;
  readonly relation_kind: ReasoningRelationKind;
  readonly target_uuid: string;
  readonly target_type?: ResearchEntityType;
  readonly allowed_target_types: readonly ResearchEntityType[];
  readonly next: string;
}

export interface ResearchReferenceReport {
  readonly diagnostics: readonly ResearchReferenceDiagnostic[];
}

export interface ResearchTransitionRejectionInput {
  readonly code: 'authorization_missing' | 'fsm_guard_failed';
  readonly entity_uuid: string;
  readonly action: string;
  readonly from_state: string;
  readonly target_state: string;
  readonly missing: string;
  readonly required_permission: string;
  readonly adjudicator: string;
}

export interface ResearchTransitionRejection {
  readonly code: 'authorization_missing' | 'fsm_guard_failed';
  readonly entity_uuid: string;
  readonly action: string;
  readonly missing: string;
  readonly required_permission: string;
  readonly adjudicator: string;
  readonly next: string;
  readonly from_state: string;
  readonly target_state: string;
}

export interface ResearchTransitionRejectionReport {
  readonly diagnostics: readonly ResearchTransitionRejection[];
  readonly text: readonly string[];
}

const RESEARCH_PLANNING_SUBDIR = 'research';

/**
 * Resolves the Research switch from the project's own config.yaml only. The
 * presence of tspec/research/ or a file-level #+TYP_TODO: declaration is never
 * consulted, so an ordinary project cannot enable Research by accident.
 */
export function resolveResearchEnablement(input: {
  readonly projectRoot: string;
  readonly projectConfig: ProjectConfig | null;
}): ResearchEnablement {
  const planningRoot = resolvePlanningRootPath(input.projectRoot);
  const researchRoot = path.join(planningRoot, RESEARCH_PLANNING_SUBDIR);
  return {
    enabled: input.projectConfig?.research?.enabled === true,
    researchRoot,
    rootPresent: existsSync(researchRoot),
  };
}

export function researchStageGuidance(stage: ResearchStage): ResearchStageGuidance {
  switch (stage) {
    case 'planning':
      return {
        stage,
        next:
          'Start from the QUESTION, its metric and stop condition, then record the competing HYP and the single-variable EXP plan. Keep task progress separate from knowledge state.',
      };
    case 'researching':
      return {
        stage,
        next:
          'Record research findings in the existing reasoning entities and satisfy their source and basis requirements; do not argue from free text or empty basis, and keep search terms and reading lists as source audit metadata only.',
      };
    case 'executing':
      return {
        stage,
        next:
          'Advance one record at a time: an EXP result does not edit a HYP, and an anomaly OBS needs an independent JUDGMENT before it counts as refuting evidence.',
      };
    case 'accepting':
      return {
        stage,
        next:
          'Check the CONC or Answer against its independent JUDGMENT, evidence, scope and version. A body link or a completed task supports the check but grants no acceptance.',
      };
  }
}

export interface ResearchEnablementDiagnostic {
  readonly code: 'research_disabled' | 'research_root_missing';
  readonly next: string;
}

/**
 * The single gate check for every Research surface. Disabled projects get
 * research_disabled and nothing else; enabled projects without the declared
 * root fail closed with research_root_missing instead of creating it.
 */
export function researchEnablementDiagnostic(
  enablement: ResearchEnablement
): ResearchEnablementDiagnostic | undefined {
  if (!enablement.enabled) {
    return {
      code: 'research_disabled',
      next: 'enable Research by setting research.enabled: true in tspec/config.yaml',
    };
  }
  if (!enablement.rootPresent) {
    return {
      code: 'research_root_missing',
      next: `create the declared Research root at ${enablement.researchRoot} or disable Research; it is not created implicitly`,
    };
  }
  return undefined;
}

function walkResearchFiles(
  rootDir: string,
  predicate: (name: string) => boolean
): string[] {
  if (!existsSync(rootDir)) {
    return [];
  }
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (entry.isFile() && predicate(entry.name)) {
        files.push(fullPath);
      }
    }
  };
  walk(rootDir);
  return files.sort();
}

function scanResearchDocumentsAt(rootDir: string): readonly ResearchOrgDocument[] {
  return walkResearchFiles(
    rootDir,
    (name) => name.endsWith('.org') && !name.endsWith('.events.org')
  ).map((fullPath) => parseReasoningDocument(readFileSync(fullPath, 'utf-8'), fullPath));
}

function scanResearchEventsAt(rootDir: string): readonly ReasoningEvent[] {
  return walkResearchFiles(rootDir, (name) => name.endsWith('.events.org')).flatMap((fullPath) =>
    parseReasoningEventsDocument(readFileSync(fullPath, 'utf-8'), fullPath)
  );
}

/**
 * Reads the declared Research root. Parser and filesystem errors propagate:
 * instructions fail closed rather than silently presenting an incomplete graph.
 */
export function scanResearchDocuments(
  enablement: ResearchEnablement
): readonly ResearchOrgDocument[] {
  if (!enablement.enabled || !enablement.rootPresent) {
    return [];
  }
  return scanResearchDocumentsAt(enablement.researchRoot);
}

/**
 * Resolves a blocking reverification or invalidated closure on declared
 * CONC/Answer roots in the merged global + change-local Research view.
 * Open hypotheses outside declared closure roots never trigger this blocker.
 */
export function resolveResearchReverificationBlocker(input: {
  readonly projectRoot: string;
  readonly projectConfig: ProjectConfig | null;
  readonly changeDir?: string;
}): ResearchReverificationBlocker | undefined {
  const enablement = resolveResearchEnablement({
    projectRoot: input.projectRoot,
    projectConfig: input.projectConfig,
  });
  if (!enablement.enabled || !enablement.rootPresent) {
    return undefined;
  }

  const globalDocuments = scanResearchDocumentsAt(enablement.researchRoot);
  const localResearchDir = input.changeDir ? path.join(input.changeDir, RESEARCH_PLANNING_SUBDIR) : undefined;
  const localDocuments =
    localResearchDir && existsSync(localResearchDir) ? scanResearchDocumentsAt(localResearchDir) : [];
  const events = [
    ...scanResearchEventsAt(enablement.researchRoot),
    ...(localResearchDir && existsSync(localResearchDir) ? scanResearchEventsAt(localResearchDir) : []),
  ];

  const merged = buildMergedResearchView({
    global_documents: globalDocuments,
    local_documents: localDocuments,
    events,
  });
  const roots = declaredResearchClosureRoots(merged.graph);
  if (roots.length === 0) {
    return undefined;
  }

  const closure = evaluateResearchClosure({
    graph: merged.graph,
    root_uuids: roots,
  });
  if (closure.closed) {
    return undefined;
  }

  return {
    roots: closure.roots.filter((root) => !root.closed).map((root) => root.root_uuid),
    reasons: [...new Set(closure.reasons.map((reason) => reason.code))],
  };
}

function allowedTargetTypes(kind: ReasoningRelationKind): readonly ResearchEntityType[] {
  const allowed = ALLOWED_RELATION_TARGETS[kind];
  return allowed === undefined ? [] : [...allowed].sort();
}

function relationTargets(record: ResearchRecord, kind: ReasoningRelationKind): string[] {
  const raw = record.properties[kind];
  if (raw === undefined || raw === '') {
    return [];
  }
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Reports illegal or dangling structured references without rewriting them.
 * Each diagnostic carries the relation UUID, source type, target type and the
 * closed set of legal target types, so the repair is a single field edit.
 */
export function researchReferenceReport(
  documents: readonly ResearchOrgDocument[]
): ResearchReferenceReport {
  const records = new Map<string, ResearchRecord>();
  for (const document of documents) {
    for (const record of document.records) {
      records.set(record.uuid.toLowerCase(), record);
    }
  }

  const diagnostics: ResearchReferenceDiagnostic[] = [];
  const seenRelations = new Set<string>();

  for (const record of records.values()) {
    const sourceId = record.uuid.toLowerCase();
    for (const property of Object.keys(record.properties)) {
      if (!RESEARCH_RELATION_PROPERTIES.has(property)) {
        continue;
      }
      const kind = property as ReasoningRelationKind;
      if (!ALLOWED_RELATION_SOURCES[kind].has(record.type)) {
        continue;
      }
      for (const rawTarget of relationTargets(record, kind)) {
        const targetId = rawTarget.toLowerCase();
        if (!UUID_REGEX.test(targetId)) {
          continue;
        }
        const relationUuid = stableRelationUuid(sourceId, kind, targetId);
        if (seenRelations.has(relationUuid)) {
          continue;
        }
        seenRelations.add(relationUuid);
        const target = records.get(targetId);
        const allowed = allowedTargetTypes(kind);
        if (target === undefined) {
          diagnostics.push({
            code: 'dangling_reference',
            entity_uuid: sourceId,
            relation_uuid: relationUuid,
            source_type: record.type,
            relation_kind: kind,
            target_uuid: targetId,
            allowed_target_types: allowed,
            next: `add the missing target record or replace the target UUID ${targetId} with an existing record; do not add prose as a substitute`,
          });
          continue;
        }
        const targets = ALLOWED_RELATION_TARGETS[kind];
        if (targets === undefined || targets.has(target.type)) {
          continue;
        }
        diagnostics.push({
          code: 'invalid_relation_target',
          entity_uuid: sourceId,
          relation_uuid: relationUuid,
          source_type: record.type,
          relation_kind: kind,
          target_uuid: targetId,
          target_type: target.type,
          allowed_target_types: allowed,
          next: `replace the ${kind} target ${targetId} with a ${[...targets].sort().join(' or ')} record; edit the field in place`,
        });
      }
    }
  }

  return { diagnostics };
}

export function formatReferenceDiagnostic(entry: ResearchReferenceDiagnostic): string {
  return [
    entry.code,
    `entity_uuid=${entry.entity_uuid}`,
    `relation_uuid=${entry.relation_uuid}`,
    `source_type=${entry.source_type}`,
    `relation_kind=${entry.relation_kind}`,
    `target_uuid=${entry.target_uuid}`,
    `target_type=${entry.target_type ?? 'missing'}`,
    `allowed_target_types=${entry.allowed_target_types.join(',')}`,
    `next=${entry.next}`,
  ].join(' ');
}

/**
 * The rejection envelope for a refused Research state transition. One refusal
 * carries one closed code; it names the old and target state, the attempted
 * event, the missing guard, the permission and adjudicator, and never suggests
 * editing STATE or bypassing the guard.
 */
export function rejectResearchTransition(
  input: ResearchTransitionRejectionInput
): ResearchTransitionRejectionReport {
  const diagnostics: ResearchTransitionRejection[] = [
    {
      code: input.code,
      entity_uuid: input.entity_uuid,
      action: input.action,
      missing: input.missing,
      required_permission: input.required_permission,
      adjudicator: input.adjudicator,
      from_state: input.from_state,
      target_state: input.target_state,
      next:
        input.code === 'authorization_missing'
          ? `obtain ${input.required_permission} from ${input.adjudicator}, then retry the same ${input.action} event; only the guard owns the transition`
          : `bind ${input.missing}, then request ${input.required_permission} from ${input.adjudicator}; retry the same ${input.action} event once the guard is satisfied`,
    },
  ];
  return { diagnostics, text: diagnostics.map(formatTransitionRejection) };
}

export function formatTransitionRejection(entry: ResearchTransitionRejection): string {
  return [
    entry.code,
    `entity_uuid=${entry.entity_uuid}`,
    `action=${entry.action}`,
    `missing=${entry.missing}`,
    `required_permission=${entry.required_permission}`,
    `adjudicator=${entry.adjudicator}`,
    `from_state=${entry.from_state}`,
    `target_state=${entry.target_state}`,
    `next=${entry.next}`,
  ].join(' ');
}
