import * as path from 'node:path';
import type { ValidationIssue } from './types.js';

/**
 * Triage grouping for `validate --json` reports.
 *
 * A repository carries two kinds of validation noise: warnings that have been
 * true of the committed main specifications for a while (the baseline), and
 * problems the current work just introduced (changes, root-level files). Both
 * are reported as ordinary issues today, so CI can only fail on the sum. This
 * module splits the reported issues into those two buckets without deciding
 * anything: it never reads files, never mutates the input, and never touches
 * the exit code or the strict warnings-as-errors rule. Callers print the two
 * buckets next to the unchanged `items`/`summary` fields; a caller that wants
 * to fail only on the increment filters `changedIssues` itself.
 */

export type ReportItemType = 'change' | 'spec';

/** The slice of a validated item this module needs. Extra fields pass through. */
export interface ReportScopeItem<TIssue extends ValidationIssue = ValidationIssue> {
  id: string;
  type: ReportItemType;
  issues: readonly TIssue[];
}

export interface ReportScopeIssue<TIssue extends ValidationIssue = ValidationIssue> {
  itemType: ReportItemType;
  itemId: string;
  issue: TIssue;
}

export interface ReportScope<TIssue extends ValidationIssue = ValidationIssue> {
  /** Issues the current work owns: every ERROR, plus warnings outside the main specs. */
  changedIssues: ReportScopeIssue<TIssue>[];
  /** Warnings located in the main specification directory. */
  baselineWarnings: ReportScopeIssue<TIssue>[];
}

export interface GroupValidationIssuesOptions<TIssue extends ValidationIssue = ValidationIssue> {
  items: readonly ReportScopeItem<TIssue>[];
  /**
   * Absolute path of the main specification directory (`openspec/specs`).
   * A relative value is resolved against `process.cwd()`.
   */
  specsDir: string;
  /**
   * Set when the caller validated one item directly (`tspec spec validate <spec>`)
   * rather than as part of a bulk run. A directly requested item is the work at
   * hand, so all of its issues count as the increment.
   */
  directItem?: boolean;
}

type IssueBucket = 'changedIssues' | 'baselineWarnings';

interface NormalizedPath {
  /** `'/'`, `'C:'` or `'//'` for UNC, then compared case-insensitively. */
  root: string;
  segments: string[];
}

const DRIVE_PREFIX = /^([A-Za-z]):(?=[\\/])/;

/**
 * `path.isAbsolute` alone answers for the host platform only. Validation paths
 * are also produced from foreign-style strings in tests and in stored reports,
 * so the check accepts POSIX, root-relative Windows, drive-letter and UNC shapes
 * everywhere. Separator style never decides the bucket.
 */
export function isAbsoluteIssuePath(issuePath: string): boolean {
  if (issuePath.length === 0) return false;
  return (
    issuePath.startsWith('/') ||
    issuePath.startsWith('\\\\') ||
    DRIVE_PREFIX.test(issuePath)
  );
}

/**
 * Separator-agnostic, `path.resolve`-equivalent normalization: drop empty and
 * `.` segments, fold `..` against the accumulated segments, and keep the root
 * marker separate so a drive letter can be compared case-insensitively.
 */
function normalizePath(input: string): NormalizedPath {
  const unified = input.replace(/\\/g, '/');
  let root = '';
  let rest = unified;

  const drive = DRIVE_PREFIX.exec(unified);
  if (drive) {
    root = `${drive[1].toLowerCase()}:`;
    rest = unified.slice(drive[0].length);
  } else if (unified.startsWith('//')) {
    root = '//';
    rest = unified.slice(2);
  } else if (unified.startsWith('/')) {
    root = '/';
    rest = unified.slice(1);
  }

  const segments: string[] = [];
  for (const segment of rest.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      // A `..` above the root stays at the root, matching path.resolve.
      segments.pop();
      continue;
    }
    segments.push(segment);
  }

  return { root, segments };
}

function resolveSpecsRoot(specsDir: string): NormalizedPath {
  return isAbsoluteIssuePath(specsDir)
    ? normalizePath(specsDir)
    : normalizePath(path.resolve(specsDir));
}

/**
 * True when an absolute issue path lives under the main specification
 * directory. Segment-wise comparison keeps `openspec/specs-archive` out of the
 * baseline, which a string prefix test would wrongly include.
 */
export function isInMainSpecsDir(issuePath: string, specsDir: string): boolean {
  if (!isAbsoluteIssuePath(issuePath)) return false;
  const issue = normalizePath(issuePath);
  const specs = resolveSpecsRoot(specsDir);
  if (issue.root !== specs.root) return false;
  if (issue.segments.length < specs.segments.length) return false;
  return specs.segments.every((segment, index) => issue.segments[index] === segment);
}

/**
 * Bucket for one issue.
 *
 * - Every non-WARNING issue is the increment, whatever its location.
 * - A WARNING whose path is absolute is placed by where it lives: inside the
 *   main specification directory it is baseline history, anywhere else it is
 *   the increment.
 * - A WARNING whose path is relative carries no location this module can
 *   resolve, so the item type decides: spec items are the main specifications,
 *   change items are the work in progress.
 */
export function classifyIssue(
  issue: Pick<ValidationIssue, 'level' | 'path'>,
  item: Pick<ReportScopeItem, 'type'>,
  specsDir: string,
): IssueBucket {
  if (issue.level !== 'WARNING') return 'changedIssues';
  if (isAbsoluteIssuePath(issue.path)) {
    return isInMainSpecsDir(issue.path, specsDir) ? 'baselineWarnings' : 'changedIssues';
  }
  return item.type === 'spec' ? 'baselineWarnings' : 'changedIssues';
}

/**
 * Read-only split of every reported issue into the two triage buckets. Item
 * order and issue order are preserved, and each issue object is carried by
 * reference so the caller's `items` array stays the source of truth.
 */
export function groupValidationIssues<TIssue extends ValidationIssue>(
  options: GroupValidationIssuesOptions<TIssue>,
): ReportScope<TIssue> {
  const { items, specsDir, directItem = false } = options;
  const scope: ReportScope<TIssue> = { changedIssues: [], baselineWarnings: [] };

  for (const item of items) {
    for (const issue of item.issues) {
      const bucket: IssueBucket = directItem ? 'changedIssues' : classifyIssue(issue, item, specsDir);
      scope[bucket].push({ itemType: item.type, itemId: item.id, issue });
    }
  }

  return scope;
}
