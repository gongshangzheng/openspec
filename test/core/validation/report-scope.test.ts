import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import type { ValidationIssue } from '../../../src/core/validation/types.js';
import {
  classifyIssue,
  groupValidationIssues,
  isAbsoluteIssuePath,
  isInMainSpecsDir,
} from '../../../src/core/validation/report-scope.js';

const issue = (
  level: ValidationIssue['level'],
  issuePath: string,
  message = `sample ${level}`,
): ValidationIssue => ({ level, path: issuePath, message });

/**
 * Every layout below is assembled with a `path` join helper, never with a
 * literal separator: `path.join` for the host-native directory the command
 * actually passes, and `path.posix.join` / `path.win32.join` for the foreign
 * layouts. The grouping result must not depend on the separator style.
 */
const hostRoot = path.parse(process.cwd()).root;
const hostSpecsDir = path.join(hostRoot, 'repo', 'openspec', 'specs');
const posixSpecsDir = path.posix.join('/repo', 'openspec', 'specs');
const windowsSpecsDir = path.win32.join('C:\\', 'repo', 'openspec', 'specs');

const specFileIn = (specsDir: string): string => path.join(specsDir, 'cli-validate', 'spec.org');
const posixSpecFile = path.posix.join(posixSpecsDir, 'cli-validate', 'spec.org');
const windowsSpecFile = path.win32.join(windowsSpecsDir, 'cli-validate', 'spec.org');

describe('groupValidationIssues — severity and location', () => {
  it('puts a warning located in a change directory into changedIssues', () => {
    const report = groupValidationIssues({
      specsDir: hostSpecsDir,
      items: [
        {
          id: 'adapt-orch-waves',
          type: 'change',
          issues: [issue('WARNING', path.join('cli-validate', 'spec.org'))],
        },
      ],
    });

    expect(report.changedIssues).toHaveLength(1);
    expect(report.changedIssues[0].itemType).toBe('change');
    expect(report.changedIssues[0].itemId).toBe('adapt-orch-waves');
    expect(report.changedIssues[0].issue.level).toBe('WARNING');
    expect(report.baselineWarnings).toEqual([]);
  });

  it('puts a warning located in the main specification directory into baselineWarnings', () => {
    const specFile = specFileIn(hostSpecsDir);
    const report = groupValidationIssues({
      specsDir: hostSpecsDir,
      items: [{ id: 'cli-validate', type: 'spec', issues: [issue('WARNING', specFile)] }],
    });

    expect(report.baselineWarnings).toHaveLength(1);
    expect(report.baselineWarnings[0].itemType).toBe('spec');
    expect(report.baselineWarnings[0].itemId).toBe('cli-validate');
    expect(report.baselineWarnings[0].issue.path).toBe(specFile);
    expect(report.changedIssues).toEqual([]);
  });

  it('puts every ERROR into changedIssues even when it is located in the main specs', () => {
    const specFile = specFileIn(hostSpecsDir);
    const report = groupValidationIssues({
      specsDir: hostSpecsDir,
      items: [
        {
          id: 'cli-validate',
          type: 'spec',
          issues: [issue('ERROR', specFile), issue('WARNING', specFile)],
        },
      ],
    });

    expect(report.changedIssues.map(entry => entry.issue.level)).toEqual(['ERROR']);
    expect(report.baselineWarnings.map(entry => entry.issue.level)).toEqual(['WARNING']);
  });

  it('treats INFO as the increment rather than baseline history', () => {
    expect(classifyIssue(issue('INFO', windowsSpecFile), { type: 'spec' }, windowsSpecsDir)).toBe('changedIssues');
  });

  it('puts every issue of a directly validated spec item into changedIssues', () => {
    const specFile = specFileIn(hostSpecsDir);
    const report = groupValidationIssues({
      specsDir: hostSpecsDir,
      directItem: true,
      items: [
        {
          id: 'cli-validate',
          type: 'spec',
          issues: [issue('ERROR', specFile), issue('WARNING', specFile), issue('INFO', 'file')],
        },
      ],
    });

    expect(report.changedIssues).toHaveLength(3);
    expect(report.baselineWarnings).toEqual([]);
  });

  it('uses the item type for relative paths and the location for absolute ones', () => {
    // A relative path on a spec item carries no location, so the item type rules.
    expect(classifyIssue(issue('WARNING', 'file'), { type: 'spec' }, hostSpecsDir)).toBe('baselineWarnings');
    // A relative path on a change item is the change's own file.
    expect(
      classifyIssue(issue('WARNING', path.join('cli-validate', 'spec.org')), { type: 'change' }, hostSpecsDir),
    ).toBe('changedIssues');
    // An absolute path is resolved and matched against the specs directory.
    expect(
      classifyIssue(issue('WARNING', specFileIn(hostSpecsDir)), { type: 'change' }, hostSpecsDir),
    ).toBe('baselineWarnings');
    expect(
      classifyIssue(
        issue('WARNING', path.join(hostSpecsDir, '..', 'changes', 'adapt', 'specs', 'cli-validate', 'spec.org')),
        { type: 'spec' },
        hostSpecsDir,
      ),
    ).toBe('changedIssues');
  });
});

describe('groupValidationIssues — POSIX and Windows layouts classify identically', () => {
  const cases: Array<{ label: string; specsDir: string; inside: string; outside: string }> = [
    {
      label: 'host-native paths built with path.join',
      specsDir: path.join(hostSpecsDir, '..', 'specs'),
      inside: path.join(hostSpecsDir, '.', 'cli-validate', 'spec.org'),
      outside: path.join(hostSpecsDir, '..', 'changes', 'adapt', 'specs', 'cli-validate', 'spec.org'),
    },
    {
      label: 'POSIX paths built with path.posix.join',
      specsDir: path.posix.join(posixSpecsDir, '..', 'specs'),
      inside: path.posix.join(posixSpecsDir, '.', 'cli-validate', 'spec.org'),
      outside: path.posix.join(posixSpecsDir, '..', 'changes', 'adapt', 'specs', 'cli-validate', 'spec.org'),
    },
    {
      label: 'Windows paths built with path.win32.join',
      specsDir: path.win32.join(windowsSpecsDir, '..', 'specs'),
      inside: path.win32.join(windowsSpecsDir, '.', 'cli-validate', 'spec.org'),
      outside: path.win32.join(windowsSpecsDir, '..', 'changes', 'adapt', 'specs', 'cli-validate', 'spec.org'),
    },
    {
      label: 'Windows paths written with forward slashes',
      specsDir: windowsSpecsDir.replace(/\\/g, '/'),
      inside: path.posix.join(windowsSpecsDir.replace(/\\/g, '/'), 'cli-validate', 'spec.org'),
      outside: path.posix.join(windowsSpecsDir.replace(/\\/g, '/'), '..', 'changes', 'adapt', 'specs', 'cli-validate', 'spec.org'),
    },
    {
      label: 'Windows specs directory with the other separator style than the issue path',
      specsDir: path.win32.join(windowsSpecsDir),
      inside: path.posix.join(posixSpecsDir.replace('/repo', 'C:/repo'), 'cli-validate', 'spec.org'),
      outside: path.posix.join(posixSpecsDir.replace('/repo', 'C:/repo'), '..', 'changes', 'adapt', 'specs', 'cli-validate', 'spec.org'),
    },
  ];

  for (const { label, specsDir, inside, outside } of cases) {
    it(`classifies the same way for ${label}`, () => {
      const report = groupValidationIssues({
        specsDir,
        items: [
          { id: 'cli-validate', type: 'spec', issues: [issue('WARNING', inside)] },
          { id: 'adapt', type: 'change', issues: [issue('WARNING', outside)] },
        ],
      });

      expect(report.baselineWarnings.map(entry => entry.issue.path)).toEqual([inside]);
      expect(report.changedIssues.map(entry => entry.issue.path)).toEqual([outside]);
    });
  }

  it('normalizes redundant segments and drive-letter case', () => {
    // Written by hand so the redundant `.` and `..` segments survive to the
    // classification step; every join helper would collapse them first.
    expect(
      isInMainSpecsDir(
        path.win32.join('c:\\', 'repo', 'openspec', 'specs') + '\\.\\cli-validate\\..\\cli-validate\\spec.org',
        windowsSpecsDir,
      ),
    ).toBe(true);
    expect(isInMainSpecsDir(posixSpecsDir + '/./cli-validate/../cli-validate/spec.org', posixSpecsDir)).toBe(true);
    expect(isInMainSpecsDir(specFileIn(hostSpecsDir), hostSpecsDir)).toBe(true);
  });

  it('keeps a sibling directory out of the baseline', () => {
    expect(isInMainSpecsDir(path.posix.join('/repo', 'openspec', 'specs-archive', 'cli', 'spec.org'), posixSpecsDir)).toBe(false);
    expect(
      isInMainSpecsDir(path.win32.join('C:\\', 'repo', 'openspec', 'specs-archive', 'cli', 'spec.org'), windowsSpecsDir),
    ).toBe(false);
    // A prefix that merely shares the first characters of a segment.
    expect(isInMainSpecsDir(path.join(hostSpecsDir + '-archive', 'cli', 'spec.org'), hostSpecsDir)).toBe(false);
  });

  it('rejects relative issue paths for the location check', () => {
    expect(isAbsoluteIssuePath(path.join('openspec', 'specs', 'cli', 'spec.org'))).toBe(false);
    expect(isInMainSpecsDir(path.join('openspec', 'specs', 'cli', 'spec.org'), hostSpecsDir)).toBe(false);
    expect(isAbsoluteIssuePath(posixSpecFile)).toBe(true);
    expect(isAbsoluteIssuePath(windowsSpecFile)).toBe(true);
    expect(isAbsoluteIssuePath(specFileIn(hostSpecsDir))).toBe(true);
    expect(isAbsoluteIssuePath('')).toBe(false);
  });
});

describe('groupValidationIssues — read-only grouping', () => {
  it('keeps every item issues array untouched and carries the issue objects by reference', () => {
    const specIssue = issue('WARNING', specFileIn(hostSpecsDir));
    const changeIssue = issue('ERROR', path.join('cli-validate', 'spec.org'));
    const items = [
      { id: 'cli-validate', type: 'spec' as const, issues: [specIssue] },
      { id: 'adapt', type: 'change' as const, issues: [changeIssue] },
    ];
    const snapshot = JSON.parse(JSON.stringify(items));

    const report = groupValidationIssues({ specsDir: hostSpecsDir, items });

    expect(items).toEqual(snapshot);
    expect(report.baselineWarnings[0].issue).toBe(specIssue);
    expect(report.changedIssues[0].issue).toBe(changeIssue);
  });

  it('never decides the exit code', () => {
    const before = process.exitCode;
    groupValidationIssues({
      specsDir: hostSpecsDir,
      items: [{ id: 'cli-validate', type: 'spec', issues: [issue('WARNING', specFileIn(hostSpecsDir))] }],
    });
    expect(process.exitCode).toBe(before);
  });

  it('preserves item and issue order across both buckets', () => {
    const specFile = specFileIn(hostSpecsDir);
    const report = groupValidationIssues({
      specsDir: hostSpecsDir,
      items: [
        { id: 'a-spec', type: 'spec', issues: [issue('WARNING', specFile, 'first'), issue('ERROR', specFile, 'second')] },
        { id: 'b-change', type: 'change', issues: [issue('WARNING', path.join('specs', 'x', 'spec.org'), 'third')] },
      ],
    });

    expect(report.changedIssues.map(entry => entry.issue.message)).toEqual(['second', 'third']);
    expect(report.baselineWarnings.map(entry => entry.issue.message)).toEqual(['first']);
  });
});
