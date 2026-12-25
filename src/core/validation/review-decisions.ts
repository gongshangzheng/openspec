import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isMap, isNode, isSeq, LineCounter, parseDocument } from 'yaml';
import { FileSystemUtils } from '../../utils/file-system.js';
import { assertDiscoveredSpecFile } from '../../utils/spec-path-containment.js';
import type { ValidationIssue } from './types.js';

type ReviewConfirmationSubject = 'proposal' | 'spec';

export interface ReviewConfirmationRecord {
  subject: ReviewConfirmationSubject;
  subjectHash: string;
  approver: string;
  line?: number;
}

export type ReviewConfirmationState =
  | {
      status: 'unconfirmed';
      subject: ReviewConfirmationSubject;
      currentHash: string;
    }
  | {
      status: 'confirmed';
      subject: ReviewConfirmationSubject;
      currentHash: string;
      record: ReviewConfirmationRecord;
    }
  | {
      status: 'expired';
      subject: ReviewConfirmationSubject;
      currentHash: string;
      record: ReviewConfirmationRecord;
    };

export interface ReviewSubjects {
  proposal?: string;
  spec?: string;
}

export interface ReviewConfirmationContext {
  states: ReviewConfirmationState[];
  issues: ValidationIssue[];
}

const DECISIONS_FILENAME = 'decisions.yaml';
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const NON_AUTHORIZATION_NOTE =
  'This record is process history only; it does not grant execution authorization.';

const REVIEW_FIELDS = ['subject', 'subject_hash', 'approver'];

export function readReviewSubjects(changeDir: string): ReviewSubjects {
  const proposal = readTextFile(path.join(changeDir, 'proposal.org'));
  const specsDir = path.join(changeDir, 'specs');
  const entries: Array<{ relativePath: string; content: string }> = [];
  const walk = (dir: string, segments: string[]): void => {
    let children;
    try {
      children = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return;
      throw error;
    }
    for (const child of children) {
      if (child.name.startsWith('.')) continue;
      if (child.isDirectory()) {
        walk(path.join(dir, child.name), [...segments, child.name]);
      } else if (child.name === 'spec.org' && segments.length > 0) {
        const specFile = path.join(dir, child.name);
        if (child.isSymbolicLink()) {
          let stats;
          try {
            stats = fs.statSync(specFile);
          } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
            throw error;
          }
          if (!stats.isFile()) continue;
        } else if (!child.isFile()) {
          continue;
        }
        assertDiscoveredSpecFile(specsDir, specFile);
        entries.push({
          relativePath: FileSystemUtils.toPosixPath(
            path.relative(specsDir, specFile)
          ),
          content: fs.readFileSync(specFile, 'utf-8'),
        });
      }
    }
  };
  walk(specsDir, []);
  return {
    ...(proposal !== undefined ? { proposal } : {}),
    ...(entries.length > 0 ? { spec: canonicalizeSpecSubjects(entries) } : {}),
  };
}

export function canonicalizeSpecSubjects(
  entries: ReadonlyArray<{ relativePath: string; content: string }>
): string {
  return [...entries]
    .sort((left, right) =>
      left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0
    )
    .map((entry) => `${entry.relativePath}\0${Buffer.byteLength(entry.content, 'utf-8')}\0${entry.content}\0`)
    .join('\0');
}

function readTextFile(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
    throw error;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isReviewRecord(value: unknown): value is Record<string, unknown> {
  return isPlainRecord(value) && REVIEW_FIELDS.some((field) => value[field] !== undefined);
}

function resolveSubjectFromQuestion(question: unknown): ReviewConfirmationSubject | undefined {
  if (typeof question !== 'string') return undefined;
  if (/\b(?:proposal|proposals)\b/i.test(question)) return 'proposal';
  return /\b(?:spec|specs|specification|specifications)\b/i.test(question) ? 'spec' : undefined;
}

interface HistoryLocation {
  values: unknown[];
  lines: Array<number | undefined>;
}

function locateHistory(source: string): HistoryLocation | undefined {
  const lineCounter = new LineCounter();
  const document = parseDocument(source, { lineCounter });
  if (document.errors.length > 0) {
    throw document.errors[0];
  }
  const contents = document.contents;
  if (!isMap(contents)) return undefined;
  const historyNode = contents.get('history', true);
  if (!isSeq(historyNode)) return undefined;

  const value = document.toJS() as unknown;
  if (!isPlainRecord(value) || !Array.isArray(value.history)) return undefined;

  const lines = historyNode.items.map((item) => {
    if (!isNode(item) || !item.range) return undefined;
    return lineCounter.linePos(item.range[0]).line;
  });
  return { values: value.history, lines };
}

export function readReviewConfirmationRecords(
  changeDir: string
): { records: ReviewConfirmationRecord[]; issues: ValidationIssue[]; present: boolean } {
  const decisionsPath = path.join(changeDir, DECISIONS_FILENAME);
  FileSystemUtils.assertPathWithin(changeDir, decisionsPath);
  let source: string;
  try {
    source = fs.readFileSync(decisionsPath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { records: [], issues: [], present: false };
    }
    throw error;
  }
  const issues: ValidationIssue[] = [];
  const records: ReviewConfirmationRecord[] = [];
  let history: HistoryLocation | undefined;
  try {
    history = locateHistory(source);
  } catch (error) {
    return {
      records,
      present: true,
      issues: [
        {
          level: 'ERROR',
          path: DECISIONS_FILENAME,
          message: `Invalid YAML: ${error instanceof Error ? error.message : String(error)}. ${NON_AUTHORIZATION_NOTE}`,
        },
      ],
    };
  }
  if (!history) {
    return {
      records,
      present: true,
      issues: [
        {
          level: 'ERROR',
          path: DECISIONS_FILENAME,
          message: `${DECISIONS_FILENAME} must define a history array. ${NON_AUTHORIZATION_NOTE}`,
        },
      ],
    };
  }

  history.values.forEach((entry, index) => {
    if (!isReviewRecord(entry)) return;
    const line = history.lines[index];
    const fail = (detail: string): void => {
      issues.push({
        level: 'ERROR',
        path: DECISIONS_FILENAME,
        ...(line !== undefined ? { line } : {}),
        message: `Review confirmation history[${index}]: ${detail}. ${NON_AUTHORIZATION_NOTE}`,
      });
    };
    const subject =
      entry.subject === undefined
        ? resolveSubjectFromQuestion(entry.question)
        : entry.subject;
    if (subject !== 'proposal' && subject !== 'spec') {
      fail(
        subject === undefined
          ? 'subject is required and must be proposal or spec, or be named in the question'
          : `subject must be proposal or spec, got '${String(subject)}'`
      );
      return;
    }
    const subjectHash = entry.subject_hash;
    if (typeof subjectHash !== 'string' || subjectHash.length === 0) {
      fail('subject_hash is required');
      return;
    }
    if (!SHA256_PATTERN.test(subjectHash)) {
      fail(`subject_hash must be a lowercase SHA-256 digest, got '${subjectHash}'`);
      return;
    }
    if (typeof entry.approver !== 'string' || entry.approver.trim().length === 0) {
      fail('approver is required and must be non-empty');
      return;
    }
    records.push({
      subject,
      subjectHash,
      approver: entry.approver.trim(),
      ...(line !== undefined ? { line } : {}),
    });
  });

  return { records, issues, present: true };
}

export function resolveReviewConfirmationState(
  subject: ReviewConfirmationSubject,
  content: string,
  records: ReadonlyArray<ReviewConfirmationRecord>
): ReviewConfirmationState {
  const currentHash = createHash('sha256').update(content).digest('hex');
  const record = records.filter((entry) => entry.subject === subject).at(-1);
  if (!record) {
    return { status: 'unconfirmed', subject, currentHash };
  }
  return record.subjectHash === currentHash
    ? { status: 'confirmed', subject, currentHash, record }
    : { status: 'expired', subject, currentHash, record };
}

export function readReviewConfirmationContext(
  changeDir: string,
  subjects: ReviewSubjects
): ReviewConfirmationContext {
  const { records, issues } = readReviewConfirmationRecords(changeDir);
  const states: ReviewConfirmationState[] = [];
  for (const subject of ['proposal', 'spec'] as const) {
    const content = subjects[subject];
    if (content === undefined) continue;
    states.push(resolveReviewConfirmationState(subject, content, records));
  }
  return { states, issues };
}
