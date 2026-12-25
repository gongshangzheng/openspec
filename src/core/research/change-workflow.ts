import type { ResearchOrgDocument } from './org-entity-model.js';

export const CHANGE_PLAN_MODES = ['research', 'spec', 'mixed'] as const;

export type ChangePlanMode = (typeof CHANGE_PLAN_MODES)[number];

export type ResearchPlanEntryPointKind = 'question' | 'domain-increment' | 'research-intent';

export interface ResearchPlanEntryPoint {
  readonly kind: ResearchPlanEntryPointKind;
  readonly id: string;
  readonly scope: string;
  readonly required_permissions?: readonly string[];
  readonly stop_condition?: string;
  readonly accepts_negative_result?: boolean;
}

export type ChangePlanModeDiagnosticCode =
  | 'invalid_plan_mode'
  | 'missing_plan_mode'
  | 'research_entry_missing'
  | 'research_entry_invalid'
  | 'research_mode_mismatch'
  | 'spec_delta_missing'
  | 'proposal_mismatch';

export interface ChangePlanModeDiagnostic {
  readonly code: ChangePlanModeDiagnosticCode;
  readonly missing?: string;
  readonly next: string;
}

export interface ChangePlanModeInput {
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly proposalPresent: boolean;
  readonly research_documents?: readonly ResearchOrgDocument[];
  readonly research_intents?: readonly ResearchPlanEntryPoint[];
  readonly spec_delta_ids?: readonly string[];
}

export interface ChangePlanModeResult {
  readonly mode?: ChangePlanMode;
  readonly proposal_required: boolean;
  readonly research_entry_required: boolean;
  readonly spec_delta_required: boolean;
  readonly research_entry_points: readonly ResearchPlanEntryPoint[];
  readonly valid: boolean;
  readonly diagnostics: readonly ChangePlanModeDiagnostic[];
}

function parsePlanMode(value: unknown): ChangePlanMode | undefined {
  if (typeof value !== 'string') return undefined;
  return CHANGE_PLAN_MODES.find((mode) => mode === value);
}

function documentEntryPoints(documents: readonly ResearchOrgDocument[]): ResearchPlanEntryPoint[] {
  const entryPoints: ResearchPlanEntryPoint[] = [];
  for (const document of documents) {
    const domain = document.domain;
    if (domain !== undefined) {
      entryPoints.push({
        kind: 'domain-increment',
        id: domain.domainId,
        scope: domain.domainScope,
        required_permissions: domain.domainReaders,
      });
    }
    for (const record of document.records) {
      if (record.type !== 'QUESTION') continue;
      entryPoints.push({
        kind: 'question',
        id: record.uuid.toLowerCase(),
        scope: record.scope[0] ?? '',
        required_permissions: document.domain?.domainReaders ?? record.readers,
        stop_condition: record.properties.STOP_CONDITION,
        accepts_negative_result: true,
      });
    }
  }
  return entryPoints;
}

function validResearchEntryPoint(entry: ResearchPlanEntryPoint): boolean {
  if (entry.id.trim().length === 0 || entry.scope.trim().length === 0) return false;
  if (entry.kind === 'question') return entry.stop_condition !== undefined && entry.stop_condition.trim().length > 0;
  if (entry.kind === 'research-intent') {
    return entry.stop_condition !== undefined &&
      entry.stop_condition.trim().length > 0 &&
      entry.accepts_negative_result === true;
  }
  return true;
}

export function deriveResearchEntryPoints(
  documents: readonly ResearchOrgDocument[],
  intents: readonly ResearchPlanEntryPoint[] = []
): ResearchPlanEntryPoint[] {
  return [...documentEntryPoints(documents), ...intents];
}

export function validateChangePlanMode(input: ChangePlanModeInput): ChangePlanModeResult {
  const rawMode = input.metadata.plan_mode;
  const mode = parsePlanMode(rawMode);
  const proposalRequired = mode === 'spec' || mode === 'mixed';
  const researchEntryRequired = mode === 'research' || mode === 'mixed';
  const specDeltaRequired = mode === 'spec' || mode === 'mixed';
  const researchEntryPoints = deriveResearchEntryPoints(
    input.research_documents ?? [],
    input.research_intents ?? [],
  );
  const validEntryPoints = researchEntryPoints.filter(validResearchEntryPoint);
  const diagnostics: ChangePlanModeDiagnostic[] = [];

  if (mode === undefined) {
    diagnostics.push({
      code: typeof rawMode === 'string' ? 'invalid_plan_mode' : 'missing_plan_mode',
      missing: 'plan_mode',
      next: 'declare plan_mode as research, spec, or mixed',
    });
  }

  if (proposalRequired && !input.proposalPresent) {
    diagnostics.push({
      code: 'proposal_mismatch',
      missing: 'proposal',
      next: 'provide the specification proposal for spec or mixed mode',
    });
  }
  if (!proposalRequired && input.proposalPresent) {
    diagnostics.push({
      code: 'proposal_mismatch',
      missing: 'absent implementation proposal',
      next: 'remove the implementation proposal from research mode',
    });
  }

  if (researchEntryRequired && validEntryPoints.length === 0) {
    diagnostics.push({
      code: 'research_entry_missing',
      missing: researchEntryPoints.length === 0 ? 'QUESTION or Domain increment' : 'valid research entry metadata',
      next: 'declare a QUESTION, Domain increment, or complete research intent',
    });
  }
  if (!researchEntryRequired && researchEntryPoints.length > 0) {
    diagnostics.push({
      code: 'research_mode_mismatch',
      missing: 'absent research entry',
      next: 'remove research entries from spec mode or declare mixed mode',
    });
  }

  const specDeltaIds = input.spec_delta_ids ?? [];
  if (specDeltaRequired && specDeltaIds.length === 0) {
    diagnostics.push({
      code: 'spec_delta_missing',
      missing: 'spec delta',
      next: 'declare at least one specification delta for spec or mixed mode',
    });
  }
  if (!specDeltaRequired && specDeltaIds.length > 0) {
    diagnostics.push({
      code: 'invalid_plan_mode',
      missing: 'absent spec delta',
      next: 'remove spec deltas from research mode or declare mixed mode',
    });
  }

  return {
    ...(mode === undefined ? {} : { mode }),
    proposal_required: proposalRequired,
    research_entry_required: researchEntryRequired,
    spec_delta_required: specDeltaRequired,
    research_entry_points: validEntryPoints,
    valid: diagnostics.length === 0,
    diagnostics,
  };
}
