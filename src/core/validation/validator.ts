import { ZodError } from 'zod';
import { readFileSync, promises as fs } from 'fs';
import path from 'path';
import yaml from 'yaml';
import { SpecSchema, ChangeSchema, Spec, Change } from '../schemas/index.js';
import { MarkdownParser } from '../parsers/markdown-parser.js';
import { ChangeParser } from '../parsers/change-parser.js';
import {
  OrgDocument,
  readOrgDelta,
  readOrgMainSpec,
  readOrgPropertyDrawer,
  readOrgRequirement,
  REVIEW_PROPERTY_KEYS,
  REVIEW_SECTION_TITLES,
  type Heading,
  type OrgPropertyDrawer,
} from '../parsers/org-structure.js';
import { findOrgMainSpecStructureIssues } from '../specs-apply-org.js';
import { ValidationReport, ValidationIssue, ValidationLevel } from './types.js';
import { findSpecUpdates, buildUpdatedSpec } from '../specs-apply.js';
import {
  MIN_PURPOSE_LENGTH,
  MAX_REQUIREMENT_TEXT_LENGTH,
  KNOWN_ORG_TASK_DRIVERS,
  VALIDATION_MESSAGES
} from './constants.js';
import {
  parseDeltaSpec,
  foldRequirementName,
  normalizeRequirementName,
  extractRequirementsSection,
  diffScenarioNames,
  describeScenarioBalance,
  parseScenarioBlocks,
  isScenarioLabeledHeader,
  describeUnappliedContent,
  isUnrecognizedDeltaSection,
  type RequirementBlock,
} from '../parsers/requirement-blocks.js';
import {
  extractRequirementBody as extractRequirementBodyShared,
  containsShallOrMust as containsShallOrMustShared,
  countScenarios as countScenariosShared,
  countEmptyScenarios,
  hasScenarioBody,
  scenarioStepCoverage,
} from '../parsers/requirement-text.js';
import { findMainSpecStructureIssues } from '../parsers/spec-structure.js';
import { FileSystemUtils } from '../../utils/file-system.js';
import { assertDiscoveredSpecFile } from '../../utils/spec-path-containment.js';
import { discoverSpecFiles, findUnreadDeltaFiles, hasAnyFileUnder } from '../../utils/spec-discovery.js';
import { resolvePlanningRootPath } from '../project-dir.js';
import { validateChangePlanModeForDirectory } from '../research/change-workflow.js';
import {
  METADATA_FILENAME,
  ChangeMetadataError,
  formatInvalidChangePriorityMessage,
  formatUnknownChangeMetadataKeysMessage,
  readChangeMetadata,
  readChangePriorityMarker,
  readReviewContractMarker,
  readSkipSpecsMarker,
  readUnknownChangeMetadataKeys,
  resolveSchemaForChange,
} from '../../utils/change-metadata.js';
import { collectOrgTaskPriorityIssues } from '../parsers/org-task-priority.js';
import { resolveTaskFilesForChange } from '../../utils/task-progress.js';
import { findTaskNumberingIssues } from './task-numbering.js';
import { findMissingTaskCheckboxIssues } from './task-checkboxes.js';
import { findPurposePlaceholderIssue } from './purpose-placeholder.js';
import { getPackageSchemasDir, getSchemaDir } from '../artifact-graph/index.js';
import {
  ChangeTaskModelSchema,
  DEFAULT_CHANGE_TASK_MODEL,
  RequirementIdSchema,
  type ChangeTaskModel,
} from '../change-metadata/index.js';
import {
  OrgTaskParseError,
  parseOrgTasksDocument,
  readOrgTasks,
  type OrgTask,
  type OrgTasksDocument,
} from '../parsers/org-tasks.js';
import {
  MODEL_VIEW_SIDECAR_FILENAME,
  checkForbiddenModelViewSidecar,
} from '../model/index.js';
import {
  FSMS_DIR_NAME,
  checkLegacyModelInputs,
  discoverChangeFsmFiles,
  FSM_VALIDATION_RULE_VERSION,
  validateChangeFsmFile,
} from '../models-apply.js';
import { checkOrgTaskGraph } from './graph-checker.js';
import { checkOrgMarkup } from './org-markup.js';
import {
  readReviewConfirmationContext,
  readReviewSubjects,
} from './review-decisions.js';
import {
  VALIDATION_CACHE_FORMAT_VERSION,
  canReuseValidationDomain,
  computeContentSha256,
  computeMultiFileSha256,
  readValidationCacheSnapshot,
  writeValidationCacheSnapshot,
  type IncrementalDomainStatus,
  type IncrementalValidationStatus,
  type ValidationDomainSnapshot,
} from './incremental-cache.js';

export type { IncrementalDomainStatus, IncrementalValidationStatus };

const TSPEC_REQUIREMENTS_PATH = 'tspec/requirements/requirements.org';

export interface ChangeValidationReport extends ValidationReport {
  incremental?: IncrementalValidationStatus;
}

export class Validator {
  private strictMode: boolean;

  constructor(strictMode: boolean = false) {
    this.strictMode = strictMode;
  }

  async validateSpec(filePath: string, format: 'markdown' | 'org' = 'markdown'): Promise<ValidationReport> {
    const issues: ValidationIssue[] = [];
    const specName = this.extractNameFromPath(filePath);
    try {
      const content = readFileSync(filePath, 'utf-8');
      if (format === 'org') return this.validateOrgSpec(specName, content, filePath);
      const parser = new MarkdownParser(content);
      
      const spec = parser.parseSpec(specName);
      
      const result = SpecSchema.safeParse(spec);
      
      if (!result.success) {
        issues.push(...this.convertZodErrors(result.error));
      }
      
      issues.push(...this.applySpecRules(spec, content));
      
    } catch (error) {
      const baseMessage = error instanceof Error ? error.message : 'Unknown error';
      const enriched = this.enrichTopLevelError(baseMessage);
      issues.push({
        level: 'ERROR',
        path: format === 'org' ? filePath : 'file',
        message: enriched,
      });
    }
    
    return this.createReport(issues);
  }

  /**
   * Validate spec content from a string (used for pre-write validation of rebuilt specs)
   */
  async validateSpecContent(
    specName: string,
    content: string,
    options: { format?: 'markdown' | 'org' } = {}
  ): Promise<ValidationReport> {
    const issues: ValidationIssue[] = [];
    try {
      if (options.format === 'org') {
        return this.validateOrgSpec(specName, content, 'file');
      }
      const parser = new MarkdownParser(content);
      const spec = parser.parseSpec(specName);
      const result = SpecSchema.safeParse(spec);
      if (!result.success) {
        issues.push(...this.convertZodErrors(result.error));
      }
      issues.push(...this.applySpecRules(spec, content));
    } catch (error) {
      const baseMessage = error instanceof Error ? error.message : 'Unknown error';
      const enriched = this.enrichTopLevelError(baseMessage);
      issues.push({ level: 'ERROR', path: 'file', message: enriched });
    }
    return this.createReport(issues);
  }

  async validateChange(filePath: string, format: 'markdown' | 'org' = 'markdown'): Promise<ValidationReport> {
    const issues: ValidationIssue[] = [];
    const changeName = this.extractNameFromPath(filePath);
    try {
      const content = readFileSync(filePath, 'utf-8');
      const changeDir = path.dirname(filePath);
      const parser = new ChangeParser(content, changeDir, format);

      const change = await parser.parseChangeWithDeltas(changeName);

      const result = ChangeSchema.safeParse(change);

      const marker = readSkipSpecsMarker(changeDir);
      if (marker.invalidReason) {
        issues.push({ level: 'ERROR', path: METADATA_FILENAME, message: this.formatInvalidMarkerMessage(marker.invalidReason) });
      }

      if (!result.success) {
        let zodIssues = this.convertZodErrors(result.error);
        // Only the no-deltas error is marker-aware here: the marker+files
        // conflict is validateChangeDeltaSpecs's job, and every caller of
        // this proposal-level pass (archive's non-blocking warnings) pairs
        // it with that gate.
        if (marker.declared) {
          zodIssues = zodIssues.filter(
            issue => !issue.message.startsWith(VALIDATION_MESSAGES.CHANGE_NO_DELTAS)
          );
        }
        issues.push(...(format === 'org' ? zodIssues.map((issue) => ({ ...issue, path: filePath })) : zodIssues));
      }
      
      issues.push(...this.applyChangeRules(change));
      
    } catch (error) {
      const baseMessage = error instanceof Error ? error.message : 'Unknown error';
      const enriched = this.enrichTopLevelError(baseMessage);
      issues.push({
        level: 'ERROR',
        path: format === 'org' ? filePath : 'file',
        message: enriched,
      });
    }
    
    return this.createReport(issues);
  }

  /**
   * Validate delta-formatted spec files under a change directory.
   * Enforces:
   * - At least one delta across all files
   * - ADDED/MODIFIED: each requirement has at least one scenario; a scenario
   *   with no WHEN/GIVEN or THEN step is guidance (WARNING) unless strict mode
   *   is enabled; missing English SHALL/MUST keywords are guidance unless
   *   strict mode is enabled
   * - REMOVED: names only; no scenario/description required
   * - RENAMED: pairs well-formed
   * - No duplicates within sections; no cross-section conflicts per spec
   *
   * When `options.mainSpecsDir` is given, MODIFIED blocks are also checked
   * against the current main specs for scenario loss (#1477), and merge
   * conflicts are reported as INFO without changing the verdict (#1112).
   * When `options.projectRoot` is given, the schema's tracked task files are
   * checked for ambiguous numbering (#1520), and native Org tasks get a warning
   * for a driver name OpenSpec does not recognise. Omitting either option keeps
   * existing library and archive callers behaving as before.
   */
  async validateChangeDeltaSpecs(
    changeDir: string,
    options: { mainSpecsDir?: string; projectRoot?: string; format?: 'markdown' | 'org'; noCache?: boolean; checkOrgMarkup?: boolean } = {}
  ): Promise<ChangeValidationReport> {
    const issues: ValidationIssue[] = options.checkOrgMarkup ? await checkOrgMarkup(changeDir) : [];
    const org = options.format === 'org';
    const specFilename = org ? 'spec.org' : 'spec.md';
    const sectionMarker = org ? '*' : '##';
    const requirementMarker = org ? '**' : '###';
    const normalizeName = org ? (name: string) => name.trim() : normalizeRequirementName;
    const specsDir = path.join(changeDir, 'specs');
    const orgSpecHashEntries: Array<{ relativePath: string; bytes: Buffer }> = [];
    let totalDeltas = 0;
    let discoveredSpecIds: string[] = [];
    let hasRootLevelSpec = false;
    const missingHeaderSpecs: string[] = [];
    const emptySectionSpecs: Array<{ path: string; sections: string[] }> = [];
    let reviewConstraintSeen = false;
    let reviewKnownInformationSeen = false;
    let reviewAuthorizationSeen = false;
    let reviewAcceptanceSeen = false;

    try {
      // Discover delta specs through the same helper the change parser, show,
      // apply, and archive use, so validate never accepts a layout the merge
      // path silently skips (#1385). It finds spec.md at any depth, covering
      // both specs/<capability>/spec.md and the nested multi-area
      // specs/<area>/<capability>/spec.md layout (#1182b).
      const discoveredSpecs = await discoverSpecFiles(specsDir, specFilename);
      discoveredSpecIds = discoveredSpecs.map((entry) => entry.id);

      // A spec.md directly at the specs/ root has no capability folder, so the
      // merge path drops it: without this error the change validates clean and
      // archives while its requirements never reach tspec/specs/ (#1385).
      // Only a regular file counts — a *directory* named spec.md is a capability
      // folder like any other, and discoverSpecFiles reads it normally.
      const rootSpecStat = await fs.stat(path.join(specsDir, specFilename)).catch(() => null);
      hasRootLevelSpec = rootSpecStat?.isFile() === true;
      if (hasRootLevelSpec) {
        issues.push({
          level: 'ERROR',
          path: specFilename,
          message:
            `Delta spec found at specs/${specFilename}. Delta specs must live under a capability path (e.g. specs/<capability-path>/${specFilename}) — a file at the specs/ root is ignored when the change is applied or archived.`,
        });
      }

      for (const { id: specId, specFile } of discoveredSpecs) {
        let content: string | undefined;
        try {
          content = await fs.readFile(specFile, 'utf-8');
        } catch (error) {
          if (org) throw error;
          continue;
        }

        const plan = org ? readOrgDelta(content) : parseDeltaSpec(content);
        const entryPath = org ? path.relative(specsDir, specFile) : FileSystemUtils.toPosixPath(path.relative(specsDir, specFile));
        if (org) {
          orgSpecHashEntries.push({
            relativePath: FileSystemUtils.toPosixPath(entryPath),
            bytes: Buffer.from(content, 'utf-8'),
          });
        }

        // Surface (as INFO, never a failure) the non-canonical level-3 headers
        // the delta reader skipped while parsing ADDED/MODIFIED sections —
        // without this note a stray divider like "### Documentation
        // Requirements" would pass validate <change> while failing
        // archive/validate <spec>. The list comes from the parse itself, so it
        // reflects exactly what the reader skipped.
        for (const stray of plan.skippedHeaders) {
          const nameless = /^requirement:?$/i.test(stray.header);
          issues.push({
            level: 'INFO',
            path: entryPath,
            line: stray.line,
            message: nameless
              ? `Header "${requirementMarker} ${stray.header}" in ${stray.section} is missing a requirement name and is ignored by validation. Add a name, e.g. "${requirementMarker} Requirement: <name>".`
              : `Header "${requirementMarker} ${stray.header}" in ${stray.section} is not a "${requirementMarker} Requirement:" header and is ignored by validation. Use "${requirementMarker} Requirement: ${stray.header}" if it should be validated as a requirement.`,
          });
        }

        // A FROM:/TO: line that never formed a pair. Reported here so the author
        // learns at authoring time, rather than having archive either skip the
        // rename or apply it to a requirement they never named.
        for (const unpaired of plan.unpairedRenames) {
          const missing = unpaired.side === 'FROM' ? 'TO' : 'FROM';
          issues.push({
            level: 'ERROR',
            path: entryPath,
            line: unpaired.line,
            message: `RENAMED ${unpaired.side}: "${unpaired.name}" has no matching ${missing}: line. Write each rename as a FROM: line followed immediately by its TO: line.`,
          });
        }

        // A well-formed requirement written outside every delta section. The
        // reader only looks inside the four delta sections, so this block is
        // ignored - reported as a WARNING rather than an ERROR because a
        // handful of pre-format archived changes still carry this shape, and
        // the fix is to move the block, not to reject the change outright.
        // Under an unrecognized `## ... Requirements` header it is an ERROR:
        // that header reads as a delta operation, so the requirement was meant
        // to be applied and archive refuses it too (#2195).
        for (const orphan of plan.orphanedRequirements) {
          const where = orphan.section
            ? `under "${sectionMarker} ${orphan.section}"`
            : `above the first "${sectionMarker} " section`;
          issues.push({
            level: isUnrecognizedDeltaSection(orphan.section) ? 'ERROR' : 'WARNING',
            path: entryPath,
            line: orphan.line,
            message: `Requirement "${orphan.name}" is ${where}, which is not a delta section, so it is ignored. Move it under "${sectionMarker} ADDED Requirements", "${sectionMarker} MODIFIED Requirements", "${sectionMarker} REMOVED Requirements", or "${sectionMarker} RENAMED Requirements".`,
          });
        }

        if (org) {
          for (const section of plan.unsupportedReviewSections ?? []) {
            const isReviewSection = REVIEW_SECTION_TITLES.has(
              section.section.trim().toLowerCase().replace(/\s+/g, ' ')
            );
            issues.push({
              level: 'ERROR',
              path: entryPath,
              line: section.line,
              message: isReviewSection
                ? `Section "* ${section.section}" is not carried into the main spec. ` +
                  'Record Known Information, Authorization Needs, and Acceptance in the Requirement :PROPERTIES: drawer, and write Constraints as "** Constraint: <name>" Requirement blocks with scenarios.'
                : `Section "* ${section.section}" is an unknown level-one section and is not carried into the main spec. ` +
                  'Use "* ADDED/MODIFIED/REMOVED/RENAMED Requirements" (or "* Purpose" for a new capability).',
            });
          }
          for (const constraint of plan.misplacedConstraints ?? []) {
            issues.push({
              level: 'ERROR',
              path: entryPath,
              line: constraint.line,
              message:
                `Constraint "${constraint.name}" is outside an ADDED or MODIFIED Requirements section. ` +
                'Write it as "** Constraint: <name>" under ADDED or MODIFIED Requirements, with at least one scenario.',
            });
          }
        }

        // Archive carries requirement blocks only, by design. Warn so text
        // written elsewhere is moved rather than lost without notice.
        for (const lost of plan.unappliedContent) {
          issues.push({
            level: 'WARNING',
            path: entryPath,
            line: lost.line,
            message: `${describeUnappliedContent(lost, true)} is not carried into the main spec by archive. Move it into a requirement, or into proposal.md or design.md.`,
          });
        }

        const sectionNames: string[] = [];
        if (plan.sectionPresence.added) sectionNames.push(`${sectionMarker} ADDED Requirements`);
        if (plan.sectionPresence.modified) sectionNames.push(`${sectionMarker} MODIFIED Requirements`);
        if (plan.sectionPresence.removed) sectionNames.push(`${sectionMarker} REMOVED Requirements`);
        if (plan.sectionPresence.renamed) sectionNames.push(`${sectionMarker} RENAMED Requirements`);
        const hasSections = sectionNames.length > 0;
        const hasEntries = plan.added.length + plan.modified.length + plan.removed.length + plan.renamed.length > 0;
        if (!hasEntries) {
          if (hasSections) emptySectionSpecs.push({ path: entryPath, sections: sectionNames });
          else missingHeaderSpecs.push(entryPath);
        }

        const addedNames = new Set<string>();
        const modifiedNames = new Set<string>();
        const removedNames = new Set<string>();
        const renamedFrom = new Set<string>();
        const renamedTo = new Set<string>();

        // Validate ADDED
        for (const block of plan.added) {
          const key = normalizeName(block.name);
          totalDeltas++;
          if (addedNames.has(key)) {
            issues.push({ level: 'ERROR', path: entryPath, ...('line' in block ? { line: block.line } : {}), message: `Duplicate requirement in ADDED: "${block.name}"` });
          } else {
            addedNames.add(key);
          }
          if (org) {
            if (/^Constraint:/i.test(block.headerLine.replace(/^\*+[ \t]+/, ''))) reviewConstraintSeen = true;
            const reviewKeys = new Set(
              readOrgRequirement(block.raw).properties?.properties.map((property) => property.key) ?? []
            );
            if (reviewKeys.has('KNOWN_INFORMATION')) reviewKnownInformationSeen = true;
            if (reviewKeys.has('AUTHORIZATION_NEEDS')) reviewAuthorizationSeen = true;
            if (reviewKeys.has('ACCEPTANCE')) reviewAcceptanceSeen = true;
            issues.push(...this.validateOrgRequirement(block, entryPath, 'ADDED'));
            continue;
          }
          const requirementText = this.extractRequirementText(block.raw);
          if (!requirementText) {
            issues.push({
              level: 'ERROR',
              path: entryPath,
              message: this.containsShallOrMust(block.name)
                ? this.buildMissingShallOrMustMessage(`ADDED "${block.name}"`, block.name)
                : `ADDED "${block.name}" is missing requirement text`,
            });
          } else if (!this.containsShallOrMust(requirementText)) {
            issues.push({
              level: 'WARNING',
              path: entryPath,
              message: this.buildMissingShallOrMustMessage(
                `ADDED "${block.name}"`,
                block.name,
                true
              ),
            });
          }
          // Same limit the main spec enforces after archive (#1976), so
          // `validate <change> --strict` catches a new overlong requirement
          // before it lands. MODIFIED is checked against the main spec below
          // so only replacements that grow past the limit are warned (#2216).
          if (requirementText && requirementText.length > MAX_REQUIREMENT_TEXT_LENGTH) {
            issues.push({
              level: 'WARNING',
              path: entryPath,
              message: `ADDED "${block.name}": ${VALIDATION_MESSAGES.REQUIREMENT_TOO_LONG}`,
            });
          }
          const scenarioCount = this.countScenarios(block.raw);
          if (scenarioCount < 1) {
            issues.push({ level: 'ERROR', path: entryPath, message: `ADDED "${block.name}" must include at least one scenario${this.emptyScenarioHint(block.raw)}` });
          }
          issues.push(...this.findScenarioStepIssues(block.raw, `ADDED "${block.name}"`, entryPath));
        }

        // Validate MODIFIED
        for (const block of plan.modified) {
          const key = normalizeName(block.name);
          totalDeltas++;
          if (modifiedNames.has(key)) {
            issues.push({ level: 'ERROR', path: entryPath, ...('line' in block ? { line: block.line } : {}), message: `Duplicate requirement in MODIFIED: "${block.name}"` });
          } else {
            modifiedNames.add(key);
          }
          if (org) {
            if (/^Constraint:/i.test(block.headerLine.replace(/^\*+[ \t]+/, ''))) reviewConstraintSeen = true;
            const reviewKeys = new Set(
              readOrgRequirement(block.raw).properties?.properties.map((property) => property.key) ?? []
            );
            if (reviewKeys.has('KNOWN_INFORMATION')) reviewKnownInformationSeen = true;
            if (reviewKeys.has('AUTHORIZATION_NEEDS')) reviewAuthorizationSeen = true;
            if (reviewKeys.has('ACCEPTANCE')) reviewAcceptanceSeen = true;
            issues.push(...this.validateOrgRequirement(block, entryPath, 'MODIFIED'));
            continue;
          }
          const requirementText = this.extractRequirementText(block.raw);
          if (!requirementText) {
            issues.push({
              level: 'ERROR',
              path: entryPath,
              message: this.containsShallOrMust(block.name)
                ? this.buildMissingShallOrMustMessage(`MODIFIED "${block.name}"`, block.name)
                : `MODIFIED "${block.name}" is missing requirement text`,
            });
          } else if (!this.containsShallOrMust(requirementText)) {
            issues.push({
              level: 'WARNING',
              path: entryPath,
              message: this.buildMissingShallOrMustMessage(
                `MODIFIED "${block.name}"`,
                block.name,
                true
              ),
            });
          }
          const scenarioCount = this.countScenarios(block.raw);
          if (scenarioCount < 1) {
            issues.push({ level: 'ERROR', path: entryPath, message: `MODIFIED "${block.name}" must include at least one scenario${this.emptyScenarioHint(block.raw)}` });
          }
          issues.push(...this.findScenarioStepIssues(block.raw, `MODIFIED "${block.name}"`, entryPath));
        }

        // Run archive's scenario-loss check (#1477) and MODIFIED length-growth
        // check (#2216) here too, so issues surface at validation time rather
        // than only after archive.
        if (options.mainSpecsDir && plan.modified.length > 0) {
          const mainSpecFile = path.join(
            options.mainSpecsDir,
            ...specId.split('/'),
            specFilename
          );
          issues.push(
            ...(await this.findMainSpecModifiedIssues(
              plan.modified,
              plan.renamed,
              mainSpecFile,
              entryPath,
              options.mainSpecsDir,
              org
            ))
          );
        }

        // Validate REMOVED (names only)
        for (const name of plan.removed) {
          const key = normalizeName(name);
          totalDeltas++;
          if (removedNames.has(key)) {
            issues.push({ level: 'ERROR', path: entryPath, message: `Duplicate requirement in REMOVED: "${name}"` });
          } else {
            removedNames.add(key);
          }
        }

        // Validate RENAMED pairs
        for (const { from, to } of plan.renamed) {
          const fromKey = normalizeName(from);
          const toKey = normalizeName(to);
          totalDeltas++;
          if (renamedFrom.has(fromKey)) {
            issues.push({ level: 'ERROR', path: entryPath, message: `Duplicate FROM in RENAMED: "${from}"` });
          } else {
            renamedFrom.add(fromKey);
          }
          if (renamedTo.has(toKey)) {
            issues.push({ level: 'ERROR', path: entryPath, message: `Duplicate TO in RENAMED: "${to}"` });
          } else {
            renamedTo.add(toKey);
          }
        }

        // Cross-section conflicts (within the same spec file)
        for (const n of modifiedNames) {
          if (removedNames.has(n)) {
            issues.push({ level: 'ERROR', path: entryPath, message: `Requirement present in both MODIFIED and REMOVED: "${n}"` });
          }
          if (addedNames.has(n)) {
            issues.push({ level: 'ERROR', path: entryPath, message: `Requirement present in both MODIFIED and ADDED: "${n}"` });
          }
        }
        for (const n of addedNames) {
          if (removedNames.has(n)) {
            issues.push({ level: 'ERROR', path: entryPath, message: `Requirement present in both ADDED and REMOVED: "${n}"` });
          }
        }
        for (const { from, to } of plan.renamed) {
          const fromKey = normalizeName(from);
          const toKey = normalizeName(to);
          if (modifiedNames.has(fromKey)) {
            issues.push({ level: 'ERROR', path: entryPath, message: `MODIFIED references old name from RENAMED. Use new header for "${to}"` });
          }
          if (addedNames.has(toKey)) {
            issues.push({ level: 'ERROR', path: entryPath, message: `RENAMED TO collides with ADDED for "${to}"` });
          }
          // Folded comparison: a case/whitespace variant of the FROM header
          // in REMOVED is the same contradiction, not a different name.
          const removedFoldMatch = [...removedNames].find(
            (r) => org
              ? r.toLowerCase().replace(/\s+/g, ' ') === fromKey.toLowerCase().replace(/\s+/g, ' ')
              : foldRequirementName(r) === foldRequirementName(fromKey)
          );
          if (removedFoldMatch !== undefined) {
            issues.push({
              level: 'ERROR',
              path: entryPath,
              message:
                `Requirement present in both RENAMED and REMOVED: "${from}"` +
                (removedFoldMatch === fromKey ? '' : ` (REMOVED spells it "${removedFoldMatch}")`),
            });
          }
        }
      }

      // Reuse archive's merge builder to report conflicts with the main specs.
      // Keep structural errors and scenario loss in their existing diagnostics.
      if (options.mainSpecsDir && !org) {
        issues.push(
          ...(await this.findArchiveBlockers(changeDir, options.mainSpecsDir, [
            ...issues.filter((issue) => issue.level === 'ERROR').map((issue) => issue.path),
            // Collected in the loop above but not turned into issues until
            // after this try block, so they are invisible to the filter. A
            // delta with no parsed sections has nothing for the merge to
            // apply, which it reports as a failure of its own - on top of the
            // error that actually names the mistake.
            ...missingHeaderSpecs,
            ...emptySectionSpecs.map((spec) => spec.path),
          ]))
        );
      }
    } catch (error) {
      // A missing specs dir (or a stray `specs` file) means no deltas;
      // anything else (EACCES, EIO) must stay loud — discoverSpecFiles
      // documents that silently dropping an unreadable capability recreates
      // the data-loss class it prevents, and archive lets the same error
      // propagate.
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw error;
      }
    }

    // The same drop happens to delta sections in any other file the merge
    // path does not read (specs/<capability>.md, a note beside spec.md),
    // while the artifact graph's specs/**/*.md glob counts it as written.
    const unreadDeltaFiles = org ? [] : await findUnreadDeltaFiles(specsDir);
    for (const file of unreadDeltaFiles) {
      issues.push({
        level: 'ERROR',
        path: file.path,
        message: `Delta spec found at specs/${file.path}. Delta specs must be a spec.md inside a capability folder — this file is ignored when the change is applied or archived. Move its requirements into specs/${file.expected}.`,
      });
    }

    for (const { path: specPath, sections } of emptySectionSpecs) {
      issues.push({
        level: 'ERROR',
        path: specPath,
        message: `Delta sections ${this.formatSectionList(sections)} were found, but no requirement entries parsed. Ensure each section includes at least one "${requirementMarker} Requirement:" block${org ? '.' : ' (REMOVED may use bullet list syntax).'}`,
      });
    }
    for (const path of missingHeaderSpecs) {
      issues.push({
        level: 'ERROR',
        path,
        message: `No delta sections found. Add headers such as "${sectionMarker} ADDED Requirements" or move non-delta notes outside specs/.`,
      });
    }

    const marker = readSkipSpecsMarker(changeDir);
    if (marker.invalidReason) {
      issues.push({ level: 'ERROR', path: METADATA_FILENAME, message: this.formatInvalidMarkerMessage(marker.invalidReason) });
    }

    const unknownMetadataKeys = readUnknownChangeMetadataKeys(changeDir);
    if (unknownMetadataKeys.length > 0) {
      issues.push({
        level: 'WARNING',
        path: METADATA_FILENAME,
        message: formatUnknownChangeMetadataKeysMessage(unknownMetadataKeys),
      });
    }

    const priorityMarker = readChangePriorityMarker(changeDir);
    if (priorityMarker.invalidReason) {
      issues.push({
        level: 'ERROR',
        path: METADATA_FILENAME,
        message: formatInvalidChangePriorityMessage(
          path.basename(changeDir),
          priorityMarker.invalidReason
        ),
      });
    }

    // ANY file under specs/ contradicts the marker - not just parsed deltas.
    // Headerless or stray files would be silently dropped at archive time (and
    // some still satisfy the artifact graph's specs/**  glob) while the change
    // claims to have nothing, so they must surface as an explicit conflict.
    // Probed only when the marker is declared, and unreadable specs/ (a stray
    // `specs` file, permission errors) fails closed as a conflict: the marker
    // claims nothing is there, and validate must not crash where the
    // historical path degraded to "no deltas".
    const skipSpecs = marker.declared;
    let specsDirHasFiles = false;
    if (skipSpecs) {
      try {
        specsDirHasFiles = await hasAnyFileUnder(specsDir);
      } catch {
        specsDirHasFiles = true;
      }
    }
    if (skipSpecs && specsDirHasFiles) {
      issues.push({ level: 'ERROR', path: 'file', message: VALIDATION_MESSAGES.CHANGE_SKIP_SPECS_CONFLICT });
    }

    const planModeCheck = options.projectRoot
      ? validateChangePlanModeForDirectory(changeDir, {
          projectRoot: options.projectRoot,
          format: org ? 'org' : 'markdown',
          specDeltaIds: discoveredSpecIds,
        })
      : undefined;
    if (planModeCheck) {
      issues.push(...planModeCheck.issues);
    }

    // The root-level and unread-file errors already name the file and the fix;
    // adding "No deltas found" on top would contradict them, since the deltas
    // are sitting in the files just reported.
    if (totalDeltas === 0 && !hasRootLevelSpec && unreadDeltaFiles.length === 0) {
      if (skipSpecs && !specsDirHasFiles) {
        issues.push({ level: 'INFO', path: 'file', message: VALIDATION_MESSAGES.CHANGE_SKIP_SPECS_ACCEPTED });
      } else if (!skipSpecs && planModeCheck?.mode !== 'research') {
        issues.push({ level: 'ERROR', path: 'file', message: this.enrichTopLevelError(VALIDATION_MESSAGES.CHANGE_NO_DELTAS) });
      }
    }

    if (org) {
      const reviewContract = readReviewContractMarker(changeDir);
      const reviewSubjects = readReviewSubjects(changeDir);
      const reviewConfirmation = readReviewConfirmationContext(changeDir, reviewSubjects);
      issues.push(...reviewConfirmation.issues);
      if (reviewContract.invalidReason) {
        issues.push({
          level: 'ERROR',
          path: METADATA_FILENAME,
          message: `${VALIDATION_MESSAGES.CHANGE_REVIEW_CONTRACT_INVALID_METADATA} (${reviewContract.invalidReason})`,
        });
      } else if (reviewContract.declared) {
        issues.push(...this.validateOrgReviewContract(changeDir, options.projectRoot, {
          constraint: reviewConstraintSeen,
          knownInformation: reviewKnownInformationSeen,
          authorizationNeeds: reviewAuthorizationSeen,
          acceptance: reviewAcceptanceSeen,
        }));
      }
      for (const state of reviewConfirmation.states) {
        if (state.status !== 'expired') continue;
        issues.push({
          level: reviewContract.declared ? 'ERROR' : 'WARNING',
          path: 'decisions.yaml',
          ...(state.record.line !== undefined ? { line: state.record.line } : {}),
          message: reviewContract.declared
            ? `${state.subject} confirmation ${state.record.subjectHash} is expired; current ${state.subject} is ${state.currentHash}. Reconfirm the current version. This record is process history only; it does not grant execution authorization.`
            : `${state.subject} confirmation ${state.record.subjectHash} is older than the current ${state.subject} ${state.currentHash}. This record is process history only; it does not grant execution authorization.`,
        });
      }
      const specsSha256 =
        orgSpecHashEntries.length > 0 ? computeMultiFileSha256(orgSpecHashEntries) : undefined;
      const { issues: dualIssues, incremental } = await this.validateOrgModelAndGraph(
        changeDir,
        options,
        specsSha256
      );
      issues.push(...dualIssues);
      return { ...this.createReport(issues), incremental };
    }

    if (options.projectRoot) {
      issues.push(...(await this.collectTaskFileIssues(changeDir, options.projectRoot)));
    }

    return this.createReport(issues);
  }

  private async validateOrgModelAndGraph(
    changeDir: string,
    options: { mainSpecsDir?: string; projectRoot?: string; noCache?: boolean },
    specsSha256?: string
  ): Promise<{ issues: ValidationIssue[]; incremental: IncrementalValidationStatus }> {
    const issues: ValidationIssue[] = [];
    const noCache = options.noCache === true;

    const sidecarIssue = checkForbiddenModelViewSidecar(changeDir);
    if (sidecarIssue) {
      issues.push({
        ...sidecarIssue,
        path: MODEL_VIEW_SIDECAR_FILENAME,
      });
    }

    const previousSnapshot = noCache ? null : await readValidationCacheSnapshot(changeDir);
    const fsmsDir = options.mainSpecsDir
      ? path.join(path.dirname(options.mainSpecsDir), FSMS_DIR_NAME)
      : path.join(path.dirname(path.dirname(changeDir)), FSMS_DIR_NAME);

    let modelStatus: IncrementalDomainStatus = 'absent';
    let nextModelDomain: ValidationDomainSnapshot | undefined;

    const legacyIssues = await checkLegacyModelInputs(changeDir, fsmsDir);
    if (legacyIssues.length > 0) {
      modelStatus = 'checked';
      issues.push(...legacyIssues);
    }

    const fsmFiles = await discoverChangeFsmFiles(changeDir);
    if (fsmFiles.length > 0) {
      const fsmHashEntries: Array<{ relativePath: string; bytes: Buffer }> = [];
      const fsmContents: Array<{ slug: string; relativePath: string; content: string }> = [];
      let fsmReadFailed = false;

      for (const file of fsmFiles) {
        try {
          const bytes = await fs.readFile(file.filePath);
          fsmHashEntries.push({ relativePath: file.relativePath, bytes });
          fsmContents.push({
            slug: file.slug,
            relativePath: file.relativePath,
            content: bytes.toString('utf-8'),
          });
          const baselinePath = path.join(fsmsDir, `${file.slug}.mmd`);
          try {
            const baselineBytes = await fs.readFile(baselinePath);
            fsmHashEntries.push({ relativePath: `baseline:${file.slug}`, bytes: baselineBytes });
          } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
              fsmHashEntries.push({ relativePath: `baseline:${file.slug}`, bytes: Buffer.from('absent') });
            } else {
              fsmReadFailed = true;
              issues.push({
                level: 'ERROR',
                path: baselinePath,
                line: 1,
                message: `Could not read global FSM baseline "${baselinePath}": ${error instanceof Error ? error.message : String(error)}`,
              });
            }
          }
        } catch (error) {
          fsmReadFailed = true;
          issues.push({
            level: 'ERROR',
            path: file.relativePath,
            line: 1,
            message: `Could not read ${file.relativePath}: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      }

      if (fsmReadFailed) {
        modelStatus = 'checked';
      } else {
        fsmHashEntries.push({
          relativePath: 'tspec-fsm-validation-rule',
          bytes: Buffer.from(FSM_VALIDATION_RULE_VERSION),
        });
        const fsmSha256 = computeMultiFileSha256(fsmHashEntries);
        if (
          legacyIssues.length === 0 &&
          !noCache &&
          canReuseValidationDomain(previousSnapshot?.domains.model, fsmSha256, this.strictMode)
        ) {
          modelStatus = 'skipped';
          nextModelDomain = previousSnapshot!.domains.model;
        } else {
          modelStatus = 'checked';
          let totalErrors = 0;
          let totalWarnings = 0;
          let totalInfo = 0;
          for (const item of fsmContents) {
            const report = await validateChangeFsmFile(item.content, {
              filePath: item.relativePath,
              slug: item.slug,
              fsmsDir,
              strict: this.strictMode,
            });
            issues.push(...report.issues);
            totalErrors += report.summary.errors;
            totalWarnings += report.summary.warnings;
            totalInfo += report.summary.info;
          }
          if (legacyIssues.length === 0 && totalErrors === 0 && totalWarnings === 0) {
            nextModelDomain = {
              sha256: fsmSha256,
              strict: this.strictMode,
              summary: { errors: totalErrors, warnings: totalWarnings, info: totalInfo },
            };
          }
        }
      }
    }

    const taskModelMeta = this.readChangeTaskModelState(changeDir);
    if (taskModelMeta.issues.length > 0) {
      issues.push(...taskModelMeta.issues);
    }

    let graphStatus: IncrementalDomainStatus = 'absent';
    let nextGraphDomain: ValidationDomainSnapshot | undefined;

    if (taskModelMeta.invalid) {
      graphStatus = 'checked';
    } else {
      let candidateTaskFiles: string[] = [];
      if (options.projectRoot) {
        try {
          candidateTaskFiles = resolveTaskFilesForChange(changeDir, options.projectRoot).filter(
            (file) => path.extname(file).toLowerCase() === '.org'
          );
        } catch {
          candidateTaskFiles = [];
        }
      }
      if (candidateTaskFiles.length === 0) {
        candidateTaskFiles = [path.join(changeDir, 'tasks.org')];
      }

      const taskDocs: Array<{ relativePath: string; bytes: Buffer }> = [];
      const taskReadErrors: Array<{ path: string; message: string }> = [];
      for (const file of candidateTaskFiles) {
        try {
          const bytes = await fs.readFile(file);
          taskDocs.push({
            relativePath: this.taskDocumentPath(changeDir, file),
            bytes,
          });
        } catch (error) {
          const code = (error as NodeJS.ErrnoException)?.code;
          if (code !== 'ENOENT') {
            taskReadErrors.push({
              path: this.taskDocumentPath(changeDir, file),
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
      taskDocs.sort((left, right) => left.relativePath.localeCompare(right.relativePath));

      if (taskReadErrors.length > 0) {
        graphStatus = 'checked';
        for (const readErr of taskReadErrors) {
          issues.push({
            level: 'ERROR',
            path: readErr.path,
            line: 1,
            message: `Could not read ${readErr.path}: ${readErr.message}`,
          });
        }
      } else if (taskDocs.length > 0) {
        const expectedTaskModel = taskModelMeta.taskModel ?? DEFAULT_CHANGE_TASK_MODEL;
        const graphSha256 = computeMultiFileSha256([
          ...taskDocs,
          {
            relativePath: `${METADATA_FILENAME}#task_model`,
            bytes: Buffer.from(expectedTaskModel, 'utf-8'),
          },
        ]);
        if (!noCache && canReuseValidationDomain(previousSnapshot?.domains.graph, graphSha256, this.strictMode)) {
          graphStatus = 'skipped';
          nextGraphDomain = previousSnapshot!.domains.graph;
        } else {
          graphStatus = 'checked';
          const graphIssues: ValidationIssue[] = [];
          for (const taskDoc of taskDocs) {
            const content = taskDoc.bytes.toString('utf-8');
            let parsedDoc: OrgTasksDocument;
            try {
              parsedDoc = parseOrgTasksDocument(content, taskDoc.relativePath, {
                expectedTaskModel,
                expectedTaskModelSource: {
                  path: METADATA_FILENAME,
                  ...(taskModelMeta.line !== undefined ? { line: taskModelMeta.line } : {}),
                },
              });
            } catch (error) {
              if (error instanceof OrgTaskParseError) {
                graphIssues.push({
                  level: 'ERROR',
                  path: taskDoc.relativePath,
                  line: error.line,
                  message: error.message,
                });
                continue;
              }
              throw error;
            }

            graphIssues.push(...this.collectOrgWorkflowIssues(parsedDoc, taskDoc.relativePath));
            for (const priorityIssue of collectOrgTaskPriorityIssues(parsedDoc)) {
              graphIssues.push({
                level: 'ERROR',
                path: taskDoc.relativePath,
                line: priorityIssue.line,
                message: priorityIssue.message,
              });
            }
            const graphReport = checkOrgTaskGraph(content, {
              filePath: taskDoc.relativePath,
              strict: this.strictMode,
            });
            graphIssues.push(...graphReport.issues);
            if (options.projectRoot) {
              graphIssues.push(
                ...this.collectOrgTaskDriverIssuesForTasks(
                  taskDoc.relativePath,
                  parsedDoc.tasks.map((structure) => structure.task)
                )
              );
            }
          }
          issues.push(...graphIssues);
          const graphErrors = graphIssues.filter((issue) => issue.level === 'ERROR').length;
          const graphWarnings = graphIssues.filter((issue) => issue.level === 'WARNING').length;
          const graphInfo = graphIssues.filter((issue) => issue.level === 'INFO').length;
          if (graphErrors === 0 && graphWarnings === 0) {
            nextGraphDomain = {
              sha256: graphSha256,
              strict: this.strictMode,
              summary: { errors: graphErrors, warnings: graphWarnings, info: graphInfo },
            };
          }
        }
      }
    }

    if (nextModelDomain !== undefined || nextGraphDomain !== undefined || previousSnapshot !== null) {
      const canonicalChangeDir = FileSystemUtils.canonicalizeExistingPath(path.resolve(changeDir));
      const reportSummary = this.createReport(issues).summary;
      await writeValidationCacheSnapshot(changeDir, {
        formatVersion: VALIDATION_CACHE_FORMAT_VERSION,
        changeDir: canonicalChangeDir,
        strict: this.strictMode,
        ...(specsSha256 !== undefined ? { specsSha256 } : {}),
        ...(nextModelDomain !== undefined ? { modelSha256: nextModelDomain.sha256 } : {}),
        ...(nextGraphDomain !== undefined ? { graphSha256: nextGraphDomain.sha256 } : {}),
        domains: {
          ...(nextModelDomain !== undefined ? { model: nextModelDomain } : {}),
          ...(nextGraphDomain !== undefined ? { graph: nextGraphDomain } : {}),
        },
        summary: reportSummary,
        updatedAt: new Date().toISOString(),
      });
    }

    return {
      issues,
      incremental: {
        model: modelStatus,
        graph: graphStatus,
      },
    };
  }

  private readChangeTaskModelState(changeDir: string): {
    taskModel?: ChangeTaskModel;
    line?: number;
    invalid: boolean;
    issues: ValidationIssue[];
  } {
    const metaPath = path.join(changeDir, METADATA_FILENAME);
    let content: string;
    try {
      content = readFileSync(metaPath, 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { taskModel: DEFAULT_CHANGE_TASK_MODEL, invalid: false, issues: [] };
      }
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = yaml.parse(content);
    } catch {
      return { taskModel: DEFAULT_CHANGE_TASK_MODEL, invalid: false, issues: [] };
    }

    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { taskModel: DEFAULT_CHANGE_TASK_MODEL, invalid: false, issues: [] };
    }

    const record = parsed as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(record, 'task_model')) {
      return { taskModel: DEFAULT_CHANGE_TASK_MODEL, invalid: false, issues: [] };
    }

    const keyLineIndex = content.split(/\r?\n/).findIndex((line) => /^task_model\s*:/.test(line));
    const lineNumber = keyLineIndex >= 0 ? keyLineIndex + 1 : 1;
    const result = ChangeTaskModelSchema.safeParse(record.task_model);
    if (!result.success) {
      const message = result.error.issues[0]?.message ?? `Invalid task_model in ${METADATA_FILENAME}`;
      return {
        line: lineNumber,
        invalid: true,
        issues: [
          {
            level: 'ERROR',
            path: METADATA_FILENAME,
            line: lineNumber,
            message: `${METADATA_FILENAME}:${lineNumber}: ${message}`,
          },
        ],
      };
    }

    return { taskModel: result.data, line: lineNumber, invalid: false, issues: [] };
  }

  private collectOrgWorkflowIssues(doc: OrgTasksDocument, docPath: string): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    const taskById = new Map(doc.tasks.map((entry) => [entry.task.id, entry.task]));
    const propertyLine = (structure: OrgTasksDocument['tasks'][number], key: string): number => {
      const prop = structure.propertyDrawer?.properties.find((entry) => entry.key === key);
      return prop ? prop.line + 1 : structure.task.line;
    };

    for (const structure of doc.tasks) {
      const { task } = structure;
      if (task.revisits === undefined) {
        continue;
      }

      const revisitsLine = propertyLine(structure, 'REVISITS');
      if (task.revisits === task.id) {
        issues.push({
          level: 'ERROR',
          path: docPath,
          line: revisitsLine,
          message: `:REVISITS: on task '${task.id}' must not target itself.`,
        });
      } else if (!taskById.has(task.revisits)) {
        issues.push({
          level: 'ERROR',
          path: docPath,
          line: revisitsLine,
          message: `:REVISITS: target '${task.revisits}' on task '${task.id}' does not exist in ${docPath}.`,
        });
      } else {
        let ancestorId = taskById.get(task.revisits)?.parentId;
        const visited = new Set<string>();
        while (ancestorId && !visited.has(ancestorId)) {
          visited.add(ancestorId);
          if (ancestorId === task.id) {
            issues.push({
              level: 'ERROR',
              path: docPath,
              line: revisitsLine,
              message: `:REVISITS: target '${task.revisits}' on task '${task.id}' must not point to its own descendant.`,
            });
            break;
          }
          ancestorId = taskById.get(ancestorId)?.parentId;
        }
      }

      const hasMaxRounds = task.maxRounds !== undefined;
      const hasUntil = task.until !== undefined;
      if (hasMaxRounds && hasUntil) {
        issues.push({
          level: 'ERROR',
          path: docPath,
          line: propertyLine(structure, 'MAX_ROUNDS'),
          message: `Task '${task.id}' declares both :MAX_ROUNDS: and :UNTIL:; specify exactly one termination condition for :REVISITS:.`,
        });
      } else if (!hasMaxRounds && !hasUntil) {
        issues.push({
          level: 'ERROR',
          path: docPath,
          line: revisitsLine,
          message: `Task '${task.id}' declares :REVISITS: without a termination condition; specify either :MAX_ROUNDS: or :UNTIL:.`,
        });
      }
    }

    return issues;
  }

  private collectOrgTaskDriverIssuesForDocument(
    docPath: string,
    content: string
  ): ValidationIssue[] {
    let tasks;
    try {
      tasks = readOrgTasks(content, docPath);
    } catch (error) {
      if (error instanceof OrgTaskParseError) {
        return [];
      }
      throw error;
    }
    return this.collectOrgTaskDriverIssuesForTasks(docPath, tasks);
  }

  private collectOrgTaskDriverIssuesForTasks(
    docPath: string,
    tasks: readonly OrgTask[]
  ): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    for (const task of tasks) {
      const driver = task.driver;
      if (!driver || KNOWN_ORG_TASK_DRIVERS.has(driver)) continue;
      const position = task.position ? ` at '${task.position}'` : '';
      issues.push({
        level: 'WARNING',
        path: docPath,
        line: task.line,
        message:
          `Unknown :DRIVER: value '${driver}' on task ${task.id}${position} ` +
          `(${docPath}:${task.line}). Driver names are defined by the orchestrator; ` +
          'OpenSpec does not maintain a driver registry.',
      });
    }
    return issues;
  }

  /**
   * Lints the change's task files.
   *
   * Two checks with deliberately different reach. Checkbox formatting is read
   * from whatever the change's own schema declares as its tracked task output,
   * because every schema's progress, apply and archive behavior is computed by
   * counting checkboxes in exactly those files. Numbering stays scoped to the
   * built-in `spec-driven` schema, whose template is the one that numbers tasks
   * in the first place.
   *
   * The checkbox check never falls back to a bare top-level `tasks.md`: a file
   * no artifact declares is not a tracked task list, and warning about its
   * formatting would be a guess about a file the tool does not read.
   */
  private async collectTaskFileIssues(
    changeDir: string,
    projectRoot: string
  ): Promise<ValidationIssue[]> {
    let trackedFiles: string[];
    try {
      trackedFiles = resolveTaskFilesForChange(changeDir, projectRoot);
    } catch {
      return [];
    }

    const files = trackedFiles.length > 0 ? trackedFiles : [path.join(changeDir, 'tasks.md')];
    const { documents, unreadable } = await this.readTaskDocuments(changeDir, files);
    const toWarning = (issue: { path: string; line: number; message: string }): ValidationIssue => ({
      level: 'WARNING',
      path: issue.path,
      line: issue.line,
      message: issue.message,
    });

    const issues: ValidationIssue[] = [];
    // "No file here holds a checkbox" is a claim about the whole tracked set, so
    // a file that exists but could not be read withdraws it: the checkboxes may
    // be in exactly that file. `validate --archived` is the surface that reports
    // an unreadable task file loudly (#205); this one must not guess from it.
    if (trackedFiles.length > 0 && unreadable === 0) {
      issues.push(...findMissingTaskCheckboxIssues(documents).map(toWarning));
    }
    if (this.usesBuiltInSpecDrivenSchema(changeDir, projectRoot)) {
      issues.push(...findTaskNumberingIssues(documents).map(toWarning));
    }
    return issues;
  }

  /**
   * Warns about native Org drivers outside the small hint list.
   *
   * The list is intentionally not an enum: driver names belong to the
   * orchestrator, and OpenSpec must not reject a change just because it does
   * not know that driver. The warning keeps an obvious typo from staying
   * silent until dispatch fails.
   */
  private async collectOrgTaskDriverIssues(
    changeDir: string,
    projectRoot: string
  ): Promise<ValidationIssue[]> {
    let trackedFiles: string[];
    try {
      trackedFiles = resolveTaskFilesForChange(changeDir, projectRoot);
    } catch {
      return [];
    }

    const files = trackedFiles.filter((file) => path.extname(file).toLowerCase() === '.org');
    if (files.length === 0) return [];

    const { documents } = await this.readTaskDocuments(changeDir, files);
    const issues: ValidationIssue[] = [];
    for (const document of documents) {
      issues.push(...this.collectOrgTaskDriverIssuesForDocument(document.path, document.content));
    }
    return issues;
  }

  /**
   * Reads task files into change-relative documents, counting the ones that
   * exist but could not be read. A file that is simply absent is not counted:
   * the resolver only returns files it found, so the remaining read failures
   * are permissions and I/O, and a check that reasons over the whole set needs
   * to know its evidence was incomplete.
   */
  private async readTaskDocuments(
    changeDir: string,
    files: readonly string[]
  ): Promise<{ documents: Array<{ path: string; content: string }>; unreadable: number }> {
    const documents: Array<{ path: string; content: string }> = [];
    let unreadable = 0;
    for (const file of files) {
      let content: string;
      try {
        content = await fs.readFile(file, 'utf-8');
      } catch (error: any) {
        if (error?.code !== 'ENOENT') unreadable++;
        continue;
      }

      documents.push({ path: this.taskDocumentPath(changeDir, file), content });
    }

    documents.sort((left, right) => left.path.localeCompare(right.path));
    return { documents, unreadable };
  }

  /**
   * Names a task file relative to its change, POSIX-separated.
   *
   * Both sides are canonicalized first. `resolveArtifactOutputs` hands back real
   * paths, while `changeDir` carries whatever spelling the caller resolved, and
   * the two can differ without being apart: on Windows a short 8.3 alias
   * (`RUNNER~1`) against its expanded form turned `tasks.md` into a
   * `../../../..`-prefixed absolute path in the report, and a symlinked project
   * directory does the same elsewhere. Canonicalizing recovers the real
   * relationship. The Windows CI job is the regression guard — the mismatch
   * cannot be staged on POSIX, where the spawned CLI's `process.cwd()` is
   * already physical.
   *
   * A path that still escapes would be a resolver bug rather than a spelling
   * difference, but the report must never leak an absolute filesystem path, so
   * the file name stands in.
   */
  private taskDocumentPath(changeDir: string, file: string): string {
    const relative = path.relative(
      FileSystemUtils.canonicalizeExistingPath(changeDir),
      FileSystemUtils.canonicalizeExistingPath(file)
    );
    const escapes = relative === '' || relative.startsWith('..') || path.isAbsolute(relative);
    return escapes ? path.basename(file) : FileSystemUtils.toPosixPath(relative);
  }

  /**
   * True when the change resolves to the package's own `spec-driven` schema. A
   * project schema that merely reuses the name is not it, so checks written
   * against the built-in template never fire on someone else's task format.
   */
  private usesBuiltInSpecDrivenSchema(changeDir: string, projectRoot: string): boolean {
    try {
      const schemaName = resolveSchemaForChange(changeDir, undefined, projectRoot).replace(
        /\.ya?ml$/,
        ''
      );
      if (schemaName !== 'spec-driven') return false;
      const schemaDir = getSchemaDir(schemaName, projectRoot);
      if (schemaDir === null) return false;
      const builtInSchemaDir = path.join(getPackageSchemasDir(), 'spec-driven');
      return (
        FileSystemUtils.canonicalizeExistingPath(schemaDir) ===
        FileSystemUtils.canonicalizeExistingPath(builtInSchemaDir)
      );
    } catch {
      return false;
    }
  }

  /**
   * Check MODIFIED requirements against the main spec for dropped scenarios
   * (#1477) and replacements that grow past the length limit (#2216).
   *
   * Silent when the main spec or the requirement header is absent: applying a
   * MODIFIED against a base that is not there yet is a different failure (a
   * sister change still in flight is the legitimate case), and archive is the
   * gate for it. A spec that exists but cannot be read is not absent, though —
   * archive aborts on it, so reporting it beats calling the change valid.
   */
  private async findMainSpecModifiedIssues(
    modified: RequirementBlock[],
    renamed: Array<{ from: string; to: string }>,
    mainSpecFile: string,
    entryPath: string,
    mainSpecRoot: string,
    org = false,
  ): Promise<ValidationIssue[]> {
    let mainContent: string;
    assertDiscoveredSpecFile(mainSpecRoot, mainSpecFile);
    try {
      mainContent = await fs.readFile(mainSpecFile, 'utf-8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      // Reported only for the codes that mean the file itself is unusable, and
      // will be just as unusable when archive reads it. Everything else -
      // ENOENT/ENOTDIR ("no main spec"), and transient resource errors like
      // EMFILE that say nothing about the file - stays silent rather than
      // failing a change that is fine. `validate --all` reads six changes at
      // once, so a resource error must never become a verdict.
      const UNUSABLE = new Set(['EACCES', 'EPERM', 'EISDIR', 'ELOOP', 'ENAMETOOLONG']);
      if (!code || !UNUSABLE.has(code)) return [];
      return [
        {
          level: 'ERROR',
          path: entryPath,
          message:
            `Could not read ${FileSystemUtils.toPosixPath(mainSpecFile)} to check the MODIFIED requirements against it ` +
            `(${code}). Archive reads the same file, so fix the file before archiving.`,
        },
      ];
    }

    const normalizeName = org ? (name: string) => name.trim() : normalizeRequirementName;
    const currentBlocks = new Map<string, RequirementBlock>();
    const existingBlocks = org ? readOrgMainSpec(mainContent, path.basename(path.dirname(mainSpecFile))).blocks
      : extractRequirementsSection(mainContent).bodyBlocks;
    for (const block of existingBlocks) currentBlocks.set(normalizeName(block.name), block);
    // Archive applies RENAMED before MODIFIED, so a MODIFIED naming the new
    // header is compared against the renamed block's scenarios. Fall back to
    // the old header, or a rename-plus-modify pair would skip the check.
    const renamedFrom = new Map(
      renamed.map(({ from, to }) => [normalizeName(to), normalizeName(from)])
    );

    // Walked, not looked up once: renames chain (A→B then B→C leaves C holding
    // A's block), and the visited set stops a cycle from looping forever. Every
    // name in a rename cycle is also a rename FROM, so the skip above already
    // keeps the walk out of one; the guard stays because the cost of being
    // wrong about that is a hung CLI, not a wrong message.
    const currentBlockFor = (name: string): RequirementBlock | undefined => {
      const visited = new Set<string>();
      let key: string | undefined = name;
      while (key !== undefined && !visited.has(key)) {
        const block = currentBlocks.get(key);
        if (block) return block;
        visited.add(key);
        key = renamedFrom.get(key);
      }
      return undefined;
    };

    // A MODIFIED naming a header the same delta renames away is already
    // reported ("MODIFIED references old name from RENAMED"), and the block it
    // would land on is not the one it names — so any scenario named here would
    // send the author after the wrong requirement.
    const renamedAway = new Set(renamed.map(({ from }) => normalizeName(from)));

    const issues: ValidationIssue[] = [];
    for (const block of modified) {
      const key = normalizeName(block.name);
      if (renamedAway.has(key)) continue;
      const current = currentBlockFor(key);
      if (!current) continue;
      const nextOrg = org ? readOrgRequirement(block.raw) : undefined;
      const currentOrg = org ? readOrgRequirement(current.raw) : undefined;
      const nextText = nextOrg ? nextOrg.text : this.extractRequirementText(block.raw);
      const currentTextLength = (currentOrg ? currentOrg.text : this.extractRequirementText(current.raw))?.length ?? 0;
      if (
        nextText &&
        nextText.length > MAX_REQUIREMENT_TEXT_LENGTH &&
        nextText.length > currentTextLength
      ) {
        issues.push({
          level: 'WARNING',
          path: entryPath,
          message: `MODIFIED "${block.name}": ${VALIDATION_MESSAGES.REQUIREMENT_TOO_LONG}`,
        });
      }
      if (nextOrg && currentOrg) {
        const names = new Set(nextOrg.scenarios.map(({ name }) => name));
        const missing = currentOrg.scenarios.map(({ name }) => name).filter((name) => !names.has(name));
        if (missing.length) issues.push({ level: 'ERROR', path: entryPath, message: `MODIFIED "${block.name}" omits scenario(s): ${missing.join(', ')}.` });
        continue;
      }
      const diff = diffScenarioNames(current, block);
      if (diff.missing.length === 0) continue;
      issues.push({
        level: 'ERROR',
        path: entryPath,
        message:
          `MODIFIED "${block.name}" omits scenario(s) the current spec still has: ` +
          `${diff.missing.map(name => `"${name}"`).join(', ')}. ` +
          `${describeScenarioBalance(diff)} ` +
          'Copy the omitted scenarios into the MODIFIED block (a MODIFIED requirement replaces the whole block, so archive refuses to drop them).',
      });
    }
    return issues;
  }

  private formatInvalidMarkerMessage(invalidReason: string): string {
    return `${VALIDATION_MESSAGES.CHANGE_SKIP_SPECS_INVALID_METADATA} (${invalidReason})`;
  }

  private convertZodErrors(error: ZodError): ValidationIssue[] {
    return error.issues.map(err => {
      let message = err.message;
      if (message === VALIDATION_MESSAGES.CHANGE_NO_DELTAS) {
        message = `${message}. ${VALIDATION_MESSAGES.GUIDE_NO_DELTAS}`;
      }
      return {
        level: 'ERROR' as ValidationLevel,
        path: err.path.join('.'),
        message,
      };
    });
  }

  /**
   * Every guidance and error the main-spec path emits about one spec file
   * (#1156, #243): structure, a placeholder or too-brief Purpose, requirement
   * length, a requirement with no scenario, a missing English SHALL/MUST in the
   * body, and a counted scenario with no trigger or outcome. The step check is
   * the same one the delta path runs, on the same `#### ` blocks, so a scenario
   * that asserts nothing is reported wherever it lives.
   */
  private validateOrgSpec(name: string, content: string, filePath: string): ValidationReport {
    const { spec, blocks, purposeLine } = readOrgMainSpec(content, name);
    const result = SpecSchema.safeParse(spec);
    const issues = result.success ? [] : this.convertZodErrors(result.error).map((issue) => ({ ...issue, path: filePath }));
    for (const structureIssue of findOrgMainSpecStructureIssues(content)) {
      if (
        structureIssue.kind === 'missing-requirements-section' ||
        structureIssue.kind === 'duplicate-requirement'
      ) {
        continue;
      }
      issues.push({
        level: 'ERROR',
        path: filePath,
        line: structureIssue.line,
        message: structureIssue.message,
      });
    }
    if (findPurposePlaceholderIssue(spec.overview)) {
      issues.push({ level: 'WARNING', path: filePath, line: purposeLine, message: VALIDATION_MESSAGES.PURPOSE_IS_PLACEHOLDER });
    } else if (spec.overview.length < MIN_PURPOSE_LENGTH) {
      issues.push({ level: 'WARNING', path: filePath, line: purposeLine, message: VALIDATION_MESSAGES.PURPOSE_TOO_BRIEF });
    }
    const names = new Set<string>();
    for (const block of blocks) {
      if (names.has(block.name)) {
        issues.push({ level: 'ERROR', path: filePath, line: block.line, message: `Duplicate requirement: "${block.name}"` });
      }
      names.add(block.name);
      issues.push(...this.validateOrgRequirement(block, filePath));
    }
    return this.createReport(issues);
  }

  private validateOrgRequirement(block: RequirementBlock, filePath: string, operation?: 'ADDED' | 'MODIFIED'): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    const label = `${operation ?? 'Requirement'} "${block.name}"`;
    const line = block.line;
    const { text, scenarios, properties } = readOrgRequirement(block.raw);
    const constraintNameMatch = /(?:^|\*+[ \t]+)Constraint:[ \t]*(\S.*)$/i.exec(block.headerLine.trim());
    const constraint = constraintNameMatch !== null;
    if (!text) {
      issues.push({ level: 'ERROR', path: filePath, line, message: `${label} is missing requirement text` });
    } else if (!this.containsShallOrMust(text)) {
      issues.push({
        level: constraint ? 'ERROR' : 'WARNING',
        path: filePath,
        line,
        message: `${label} should contain SHALL or MUST in the body`,
      });
    }
    if (operation !== 'MODIFIED' && text.length > MAX_REQUIREMENT_TEXT_LENGTH) {
      issues.push({ level: 'WARNING', path: filePath, line, message: `${label}: ${VALIDATION_MESSAGES.REQUIREMENT_TOO_LONG}` });
    }
    if (scenarios.length === 0) {
      issues.push({
        level: operation || constraint ? 'ERROR' : 'WARNING',
        path: filePath,
        line,
        message: constraint
          ? `${label} is a Constraint and must include at least one scenario`
          : `${label} must include at least one scenario`,
      });
    }
    for (const scenario of scenarios) {
      if (scenario.hasTrigger && scenario.hasOutcome) continue;
      issues.push({
        level: constraint ? 'ERROR' : 'WARNING',
        path: filePath,
        line: line === undefined ? undefined : line + scenario.line - 1,
        message: `${label}: scenario "${scenario.name}" needs a trigger (*WHEN* or *GIVEN*) and an outcome (*THEN*)`,
      });
    }
    issues.push(...this.validateOrgReviewProperties(properties, label, filePath, line));
    return issues;
  }

  private validateOrgReviewProperties(
    drawer: ReturnType<typeof readOrgRequirement>['properties'],
    label: string,
    filePath: string,
    line: number | undefined
  ): ValidationIssue[] {
    if (!drawer) return [];
    const issues: ValidationIssue[] = [];
    const fail = (key: string, detail: string): void => {
      const property = drawer.properties.find((entry) => entry.key === key);
      issues.push({
        level: 'ERROR',
        path: filePath,
        line: property?.line ?? line,
        message: `${label}: ${detail}`,
      });
    };

    for (const duplicate of drawer.duplicates) {
      fail(duplicate, `duplicate review property :${duplicate}: in the Requirement drawer`);
    }
    if (!drawer.closed) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line: line,
        message: `${label}: unterminated :PROPERTIES: drawer`,
      });
    }

    const known = new Set<string>(REVIEW_PROPERTY_KEYS);
    for (const property of drawer.properties) {
      if (!known.has(property.key)) {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line: property.line,
          message: `${label}: unknown review property :${property.key}: in the Requirement drawer`,
        });
      }
      if (property.value.trim() === '') {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line: property.line,
          message: `${label}: review property :${property.key}: needs a non-empty value`,
        });
      }
    }

    const value = (key: string): string | undefined =>
      drawer.properties.find((entry) => entry.key === key)?.value;
    const has = (key: string): boolean => drawer.properties.some((entry) => entry.key === key);

    if (has('KNOWN_INFORMATION') && !/(?:^|[;,])\s*source(?:=|:)\s*\S/i.test(value('KNOWN_INFORMATION')!)) {
      fail('KNOWN_INFORMATION', 'known information needs a source= or source: reference');
    }
    if (has('AUTHORIZATION_NEEDS')) {
      const authorization = value('AUTHORIZATION_NEEDS')!;
      const fields = ['action', 'resource', 'scope', 'approver', 'authorization_source', 'version', 'adjudicator', 'policy'];
      for (const field of fields) {
        if (!new RegExp(`(?:^|[;,])\\s*${field}(?:=|:)\\s*\\S`, 'i').test(authorization)) {
          fail('AUTHORIZATION_NEEDS', `authorization needs must declare ${field}=<value>`);
        }
      }
      const policy = /(?:^|[;,])\s*policy(?:=|:)\s*([^;,]+)/i.exec(authorization)?.[1].trim().toLowerCase();
      if (policy && !['reject', 'pause'].includes(policy)) {
        fail('AUTHORIZATION_NEEDS', 'authorization needs policy must be reject or pause');
      }
    }
    if (has('ACCEPTANCE') && !/(?:^|[;,])\s*(?:verify|check|scenario)(?:=|:)\s*\S/i.test(value('ACCEPTANCE')!)) {
      fail('ACCEPTANCE', 'acceptance needs a verify= or check= reference');
    }
    return issues;
  }

  private validateOrgReviewContract(
    changeDir: string,
    projectRoot: string | undefined,
    specPresence: {
      constraint: boolean;
      knownInformation: boolean;
      authorizationNeeds: boolean;
      acceptance: boolean;
    }
  ): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    let metadata;
    try {
      metadata = readChangeMetadata(changeDir, projectRoot);
    } catch (error) {
      return [
        {
          level: 'ERROR',
          path: METADATA_FILENAME,
          message:
            error instanceof ChangeMetadataError
              ? `review_contract is enabled but .openspec.yaml is invalid: ${error.message}`
              : String(error),
        },
      ];
    }
    if (!metadata?.review_contract) return issues;

    const proposalPath = path.join(changeDir, 'proposal.org');
    let proposal: OrgDocument | undefined;
    try {
      proposal = new OrgDocument(readFileSync(proposalPath, 'utf-8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        issues.push({
          level: 'ERROR',
          path: 'proposal.org',
          message: 'review_contract is enabled but proposal.org is missing',
        });
      } else {
        throw error;
      }
    }
    if (proposal) {
      for (const heading of ['Intent', 'Scope', 'Permissions Requested', 'Acceptance']) {
        const section = proposal.section(heading);
        if (!section || !proposal.body(section)) {
          issues.push({
            level: 'ERROR',
            path: 'proposal.org',
            line: section?.index === undefined ? undefined : section.index + 1,
            message: `review_contract is enabled but Proposal section "${heading}" is missing or empty`,
          });
        }
      }
    }

    const designPath = path.join(changeDir, 'design.org');
    let design: OrgDocument | undefined;
    try {
      design = new OrgDocument(readFileSync(designPath, 'utf-8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
    }
    if (design && !design.section('Approach')) {
      issues.push({
        level: 'ERROR',
        path: 'design.org',
        message: 'review_contract is enabled but design.org is missing the required "Approach" section',
      });
    }

    for (const [present, heading] of [
      [specPresence.constraint, 'Constraint:'],
      [specPresence.knownInformation, ':KNOWN_INFORMATION:'],
      [specPresence.authorizationNeeds, ':AUTHORIZATION_NEEDS:'],
      [specPresence.acceptance, ':ACCEPTANCE:'],
    ] as const) {
      if (!present) {
        issues.push({
          level: 'ERROR',
          path: 'specs',
          message: `review_contract is enabled but no ADDED or MODIFIED Requirement carries ${heading}`,
        });
      }
    }

    const refs = metadata.requirement_refs ?? [];
    if (refs.length === 0) {
      issues.push({
        level: 'ERROR',
        path: METADATA_FILENAME,
        message: 'review_contract is enabled but requirement_refs is missing or empty',
      });
      return issues;
    }

    const seen = new Set<string>();
    for (const ref of refs) {
      if (seen.has(ref.id)) {
        issues.push({
          level: 'ERROR',
          path: METADATA_FILENAME,
          message: `requirement_refs contains duplicate id ${ref.id}`,
        });
      }
      seen.add(ref.id);
    }

    const repoRoot = projectRoot ?? path.resolve(changeDir, '../../..');
    const planningRoot = resolvePlanningRootPath(repoRoot);
    const requirementsPath = path.join(planningRoot, 'requirements', 'requirements.org');
    let requirements: OrgDocument;
    try {
      requirements = new OrgDocument(readFileSync(requirementsPath, 'utf-8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        issues.push({
          level: 'ERROR',
          path: TSPEC_REQUIREMENTS_PATH,
          message: 'review_contract is enabled but the project requirements record is missing',
        });
        return issues;
      }
      throw error;
    }

    const recordNodes: Array<{ node: Heading; drawer: OrgPropertyDrawer }> = [];
    const collectRecords = (node: Heading): boolean => {
      const drawer = readOrgPropertyDrawer(requirements, node);
      if (drawer) {
        recordNodes.push({ node, drawer });
      }
      let hasRecords = false;
      for (const child of node.children) {
        if (collectRecords(child)) hasRecords = true;
      }
      if (!drawer && !hasRecords) {
        issues.push({
          level: 'ERROR',
          path: TSPEC_REQUIREMENTS_PATH,
          line: node.index + 1,
          message: `requirement "${node.title}" is missing its :PROPERTIES: drawer`,
        });
      }
      return drawer !== undefined || hasRecords;
    };
    for (const node of requirements.roots) collectRecords(node);

    const records = new Map<string, { version?: string; line: number }>();
    for (const { node, drawer } of recordNodes) {
      for (const duplicate of drawer.duplicates) {
        issues.push({
          level: 'ERROR',
          path: TSPEC_REQUIREMENTS_PATH,
          line: drawer.start + 1,
          message: `duplicate requirement property :${duplicate}: in requirements record`,
        });
      }
      if (!drawer.closed) {
        issues.push({
          level: 'ERROR',
          path: TSPEC_REQUIREMENTS_PATH,
          line: drawer.start + 1,
          message: 'unterminated :PROPERTIES: drawer in requirements record',
        });
      }
      for (const property of drawer.properties) {
        if (!['ID', 'CONFIRMED_VERSION'].includes(property.key)) {
          issues.push({
            level: 'ERROR',
            path: TSPEC_REQUIREMENTS_PATH,
            line: property.line,
            message: `unknown requirement property :${property.key}:; only :ID: and :CONFIRMED_VERSION: are supported`,
          });
        }
      }
      const id = drawer.properties.find((property) => property.key === 'ID')?.value;
      if (!id) {
        issues.push({
          level: 'ERROR',
          path: TSPEC_REQUIREMENTS_PATH,
          line: node.index + 1,
          message: `requirement "${node.title}" is missing :ID:`,
        });
        continue;
      }
      if (!RequirementIdSchema.safeParse(id).success) {
        issues.push({
          level: 'ERROR',
          path: TSPEC_REQUIREMENTS_PATH,
          line: node.index + 1,
          message: `requirement ID ${id} is not a UUID`,
        });
        continue;
      }
      const version = drawer.properties.find((property) => property.key === 'CONFIRMED_VERSION')?.value;
      if (!version) {
        issues.push({
          level: 'ERROR',
          path: TSPEC_REQUIREMENTS_PATH,
          line: node.index + 1,
          message: `requirement ${id} is missing :CONFIRMED_VERSION:`,
        });
      }
      if (records.has(id)) {
        issues.push({
          level: 'ERROR',
          path: TSPEC_REQUIREMENTS_PATH,
          line: node.index + 1,
          message: `duplicate requirement ID ${id}`,
        });
        continue;
      }
      records.set(id, {
        version,
        line: node.index + 1,
      });
    }

    for (const ref of refs) {
      const record = records.get(ref.id);
      if (!record) {
        issues.push({
          level: 'ERROR',
          path: METADATA_FILENAME,
          message: `requirement_refs references unknown requirement id ${ref.id}`,
        });
      } else if (record.version && record.version !== ref.version) {
        issues.push({
          level: 'ERROR',
          path: METADATA_FILENAME,
          message: `requirement_refs version ${ref.version} for ${ref.id} does not match current ${record.version}`,
        });
      }
    }
    return issues;
  }

  private applySpecRules(spec: Spec, content: string): ValidationIssue[] {
    const issues: ValidationIssue[] = [];

    for (const structuralIssue of findMainSpecStructureIssues(content)) {
      issues.push({
        level: 'ERROR',
        path: 'file',
        line: structuralIssue.line,
        message: structuralIssue.message,
      });
    }
    
    // The placeholder is longer than MIN_PURPOSE_LENGTH, so the brevity check
    // below cannot reach it; it is reported on its own terms instead. Checked
    // first because a hand-written "TBD" is both a placeholder and too brief,
    // and only one of those two tells the author what to do. (A "TODO" opening
    // the Purpose reads the same way, so it is the same finding.)
    const placeholder = findPurposePlaceholderIssue(spec.overview, content);
    if (placeholder) {
      issues.push({
        level: 'WARNING',
        path: 'overview',
        line: placeholder.line,
        message: VALIDATION_MESSAGES.PURPOSE_IS_PLACEHOLDER,
      });
    } else if (spec.overview.length < MIN_PURPOSE_LENGTH) {
      issues.push({
        level: 'WARNING',
        path: 'overview',
        message: VALIDATION_MESSAGES.PURPOSE_TOO_BRIEF,
      });
    }
    
    spec.requirements.forEach((req, index) => {
      if (req.text.length > MAX_REQUIREMENT_TEXT_LENGTH) {
        issues.push({
          level: 'WARNING',
          path: `requirements[${index}]`,
          message: VALIDATION_MESSAGES.REQUIREMENT_TOO_LONG,
        });
      }

      if (req.scenarios.length === 0) {
        issues.push({
          level: 'WARNING',
          path: `requirements[${index}].scenarios`,
          message: `${VALIDATION_MESSAGES.REQUIREMENT_NO_SCENARIOS}. ${VALIDATION_MESSAGES.GUIDE_SCENARIO_FORMAT}`,
        });
      }
    });

    // SHALL/MUST body-keyword guidance for main specs (#1156, #243). The main-spec
    // parser collapses the requirement header into `text`, so we recover the
    // header+body pairs here (the same source the delta path trusts) and reuse
    // the delta detection. A non-empty body that omits the English keyword gets
    // guidance, while a missing body remains an error. Emitted exactly once per
    // requirement (the Zod refine that used to emit a generic error is removed).
    extractRequirementsSection(content).bodyBlocks.forEach((block, index) => {
      const requirementText = this.extractRequirementText(block.raw);
      if (!requirementText) {
        issues.push({
          level: 'ERROR',
          path: `requirements[${index}]`,
          message: this.buildMissingShallOrMustMessage(`Requirement "${block.name}"`, block.name),
        });
      } else if (!this.containsShallOrMust(requirementText)) {
        issues.push({
          level: 'WARNING',
          path: `requirements[${index}]`,
          message: this.buildMissingShallOrMustMessage(
            `Requirement "${block.name}"`,
            block.name,
            true
          ),
        });
      }
      // Same step check the delta path runs, on the same blocks, so a scenario
      // that asserts nothing is reported wherever it lives.
      issues.push(
        ...this.findScenarioStepIssues(
          block.raw,
          `Requirement "${block.name}"`,
          `requirements[${index}].scenarios`
        )
      );
    });

    return issues;
  }

  private applyChangeRules(change: Change): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    
    const MIN_DELTA_DESCRIPTION_LENGTH = 10;
    
    change.deltas.forEach((delta, index) => {
      if (!delta.description || delta.description.length < MIN_DELTA_DESCRIPTION_LENGTH) {
        issues.push({
          level: 'WARNING',
          path: `deltas[${index}].description`,
          message: VALIDATION_MESSAGES.DELTA_DESCRIPTION_TOO_BRIEF,
        });
      }
      
      if ((delta.operation === 'ADDED' || delta.operation === 'MODIFIED') && 
          (!delta.requirements || delta.requirements.length === 0)) {
        issues.push({
          level: 'WARNING',
          path: `deltas[${index}].requirements`,
          message: `${delta.operation} ${VALIDATION_MESSAGES.DELTA_MISSING_REQUIREMENTS}`,
        });
      }
    });
    
    return issues;
  }

  private enrichTopLevelError(baseMessage: string): string {
    const msg = baseMessage.trim();
    if (msg === VALIDATION_MESSAGES.CHANGE_NO_DELTAS) {
      return `${msg}. ${VALIDATION_MESSAGES.GUIDE_NO_DELTAS}`;
    }
    if (msg.includes('Spec must have a Purpose section') || msg.includes('Spec must have a Requirements section')) {
      return `${msg}. ${VALIDATION_MESSAGES.GUIDE_MISSING_SPEC_SECTIONS}`;
    }
    if (msg.includes('Change must have a Why section') || msg.includes('Change must have a What Changes section')) {
      return `${msg}. ${VALIDATION_MESSAGES.GUIDE_MISSING_CHANGE_SECTIONS}`;
    }
    return msg;
  }

  private extractNameFromPath(filePath: string): string {
    const normalizedPath = FileSystemUtils.toPosixPath(filePath);
    const parts = normalizedPath.split('/');
    
    // Look for the directory name after 'specs' or 'changes'
    for (let i = parts.length - 1; i >= 0; i--) {
      if (parts[i] === 'specs' || parts[i] === 'changes') {
        if (i < parts.length - 1) {
          return parts[i + 1];
        }
      }
    }
    
    // Fallback to filename without extension if not in expected structure
    const fileName = parts[parts.length - 1] ?? '';
    const dotIndex = fileName.lastIndexOf('.');
    return dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;
  }

  /**
   * Dry-run archive's merge builder without writing its result. Reusing the
   * builder preserves its already-synced delta rules instead of duplicating them.
   * INFO leaves the verdict unchanged: a missing target can be a typo or a
   * requirement introduced by a sibling change that has not archived yet.
   * This does not run archive's later merged-spec validation or retirement checks.
   */
  private async findArchiveBlockers(
    changeDir: string,
    mainSpecsDir: string,
    alreadyReportedPaths: string[]
  ): Promise<ValidationIssue[]> {
    const alreadyReported = new Set(alreadyReportedPaths);
    // Only ever reaches a generated skeleton's placeholder Purpose, which this
    // dry run discards.
    const changeName = path.basename(changeDir);
    const issues: ValidationIssue[] = [];

    let updates: Awaited<ReturnType<typeof findSpecUpdates>>;
    try {
      updates = await findSpecUpdates(changeDir, mainSpecsDir);
    } catch (error) {
      // An incomplete advisory check must not discard the validation report.
      // Source discovery already ran above; archive retains its own path guards.
      return [{
        level: 'INFO',
        path: 'specs',
        message: `Could not check archive merge conflicts: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }];
    }

    for (const update of updates) {
      // discoverSpecFiles builds both this id and the entryPath the checks
      // above report under, from the same walk.
      const entryPath = FileSystemUtils.toPosixPath(`${update.id}/spec.md`);
      // A delta those checks already rejected would be reported twice, the
      // second time in archive's wording rather than the wording that names
      // the actual mistake.
      if (alreadyReported.has(entryPath)) continue;

      try {
        await buildUpdatedSpec(update, changeName, { silent: true });
      } catch (error) {
        // Only the thrown preconditions, which carry no errno. A filesystem
        // error says nothing about whether the delta applies, and `validate
        // --all` reads six changes at once, so a transient EMFILE would report
        // a collision that is not there - the same reason the scenario-loss
        // check above reads only the codes that mean the file is unusable.
        if ((error as NodeJS.ErrnoException)?.code !== undefined) continue;
        issues.push({
          level: 'INFO',
          path: entryPath,
          message: `Archive would refuse this delta: ${
            error instanceof Error ? error.message : String(error)
          }`,
        });
      }
    }

    return issues;
  }

  private createReport(issues: ValidationIssue[]): ValidationReport {
    const errors = issues.filter(i => i.level === 'ERROR').length;
    const warnings = issues.filter(i => i.level === 'WARNING').length;
    const info = issues.filter(i => i.level === 'INFO').length;
    
    const valid = this.strictMode 
      ? errors === 0 && warnings === 0
      : errors === 0;
    
    return {
      valid,
      issues,
      summary: {
        errors,
        warnings,
        info,
      },
    };
  }

  isValid(report: ValidationReport): boolean {
    return report.valid;
  }

  private extractRequirementText(blockRaw: string): string | undefined {
    // Delegate to the shared, fence-/metadata-/multi-line-aware body reader.
    // Validation intentionally does not use the parser/display header-title
    // fallback for canonical `### Requirement:` blocks: #1280 requires a
    // SHALL/MUST that appears only in the header to receive the body-keyword
    // hint. Line 0 is the `### Requirement: ...` header.
    const [, ...bodyLines] = blockRaw.split('\n');
    return extractRequirementBodyShared(bodyLines) || undefined;
  }

  private containsShallOrMust(text: string): boolean {
    return containsShallOrMustShared(text);
  }

  /**
   * Build a message for a requirement block whose body lacks SHALL/MUST.
   *
   * When the SHALL/MUST keyword already appears in the requirement header (e.g.
   * `### Requirement: The system SHALL ...`) the original generic error
   * ("must contain SHALL or MUST") is confusing because the keyword is visibly
   * present in the spec. Per the OpenSpec conventions the keyword has to live
   * on the requirement body line (the line right after the header), so we point
   * the author at that exact fix when the keyword is found in the header only.
   */
  private buildMissingShallOrMustMessage(
    prefix: string,
    blockName: string,
    guidanceOnly = false
  ): string {
    const base = `${prefix} ${guidanceOnly ? 'should' : 'must'} contain SHALL or MUST`;
    const suffix = guidanceOnly ? ' (RFC 2119 best practice for English specs)' : '';
    if (this.containsShallOrMust(blockName)) {
      return `${base} in the requirement body, not only in the header. Move the SHALL/MUST statement to the line immediately after the "### Requirement: ..." header.${suffix}`;
    }
    return `${base}${suffix}`;
  }

  private countScenarios(blockRaw: string): number {
    // Fence-aware count via the shared reader: a `#### Scenario:` inside a fenced
    // example is not a real scenario. Drop the header line (index 0).
    return countScenariosShared(blockRaw.split('\n').slice(1));
  }

  /**
   * Why a requirement with a visible scenario header still has no scenario:
   * the header has no body, and the spec path archive validates against does
   * not count it. Empty when the block has no bare scenario header.
   */
  private emptyScenarioHint(blockRaw: string): string {
    if (countEmptyScenarios(blockRaw.split('\n').slice(1)) === 0) return '';
    return ' (a scenario header with no body under it does not count; add its steps, e.g. "- **WHEN** ..." and "- **THEN** ...")';
  }

  /**
   * A counted scenario whose body carries neither a **WHEN** (or **GIVEN**)
   * step nor a **THEN** step can never fail: nothing triggers it and nothing
   * is asserted (#2078). Read from the same blocks the scenario-loss comparison
   * walks, so the two checks cannot disagree about what a scenario is.
   * Only `Scenario:`-labeled blocks are checked: any level-4 child counts as a
   * scenario for loss purposes, but an unlabeled `#### Notes` child is prose
   * on purpose, and a missing WHEN/THEN there is noise, not a finding.
   *
   * A WARNING, like the missing SHALL/MUST keyword: plain `validate` and
   * `archive` keep agreeing, and `--strict` — which already fails on any
   * warning — is the bar that enforces it.
   */
  private findScenarioStepIssues(blockRaw: string, label: string, issuePath: string): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    for (const scenario of parseScenarioBlocks(blockRaw)) {
      // A header with no body is already an ERROR with its own hint; a step
      // complaint on top of it would say nothing new. parseScenarioBlocks keeps
      // the header line in `raw`, and hasScenarioBody takes the body alone.
      const bodyLines = scenario.raw.split('\n').slice(1).join('\n');
      if (!hasScenarioBody(bodyLines)) continue;
      if (!isScenarioLabeledHeader(scenario.raw.split('\n')[0])) continue;
      const { hasTrigger, hasOutcome } = scenarioStepCoverage(scenario.raw);
      if (hasTrigger && hasOutcome) continue;
      const missing = [!hasTrigger && 'a WHEN/GIVEN step', !hasOutcome && 'a THEN step']
        .filter((part): part is string => part !== false)
        .join(' and ');
      issues.push({
        level: 'WARNING',
        path: issuePath,
        message: `${label}: scenario "${scenario.name}" is missing ${missing}. A scenario needs a trigger and an outcome, e.g. "- **WHEN** an invoice is voided" and "- **THEN** a credit note is issued".`,
      });
    }
    return issues;
  }

  /** Render a list of section names as prose: `a`, `a and b`, `a, b and c`. */
  private formatSectionList(sections: string[]): string {
    if (sections.length === 0) return '';
    if (sections.length === 1) return sections[0];
    const head = sections.slice(0, -1);
    const last = sections[sections.length - 1];
    return `${head.join(', ')} and ${last}`;
  }
}
