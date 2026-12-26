import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  resolveChangeDecision,
  resolveChangeDecisionsPath,
} from '../../src/core/change-decisions.js';
import {
  composeOrgTaskEvidenceReportBody,
  ORG_TASK_EVIDENCE_REPORT_MAX_CHARS,
} from '../../src/core/org-task-evidence.js';
import { suspendOrgDecisionTask, resumeOrgDecisionTask } from '../../src/core/org-task-execution.js';
import { buildOrgTaskGraphFromContent } from '../../src/core/org-task-graph.js';
import { computeOrgTaskGraphWaves } from '../../src/core/org-task-graph-waves.js';
import {
  resolveOrgTaskGraphCacheRoot,
  resolveOrgTaskGraphPaths,
  resolveOpenSpecCacheRoot,
} from '../../src/core/org-task-graph-store.js';
import { checkStateMachineModel } from '../../src/core/model/state-machine-checker.js';
import { resolveFsmPath } from '../../src/core/model/state-machine-parser.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';

const tempRoots: string[] = [];

function makeTempRoot(): string {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-workflow-xplat-')));
  tempRoots.push(root);
  return root;
}

function writeWorkflowTasks(changeDir: string, bodyLines: readonly string[], eol: '\n' | '\r\n' = '\n', bom = false): string {
  const tasksPath = path.join(changeDir, 'tasks.org');
  const raw = [
    '#+TITLE: Cross Platform Workflow Demo',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
    ...bodyLines,
    '',
  ].join(eol);
  fs.writeFileSync(tasksPath, Buffer.from((bom ? '\uFEFF' : '') + raw, 'utf-8'));
  return tasksPath;
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('workflow-v1 cross-platform paths, line endings, and case-insensitive filesystems', () => {
  it('builds decisions.yaml, tasks.org, fsms/workflow-v1.mmd, cache, and long report paths with platform path APIs', () => {
    const root = makeTempRoot();
    const changeDir = path.join(root, 'tspec', 'changes', 'cross-platform-demo');
    const fsmsDir = path.join(changeDir, 'fsms');
    fs.mkdirSync(fsmsDir, { recursive: true });
    const tasksPath = writeWorkflowTasks(changeDir, [
      '* TODO Cross-platform leaf',
      ':PROPERTIES:',
      ':ID: xplat-leaf',
      ':END:',
      '*** Criteria',
      '- Leaf delivered',
    ]);

    const decisionsPath = resolveChangeDecisionsPath(changeDir);
    expect(decisionsPath).toBe(path.join(path.resolve(changeDir), 'decisions.yaml'));
    expect(decisionsPath).toBe(path.resolve(changeDir, 'decisions.yaml'));

    const canonicalChangeDir = fs.realpathSync.native(changeDir);
    const canonicalTasksPath = fs.realpathSync.native(tasksPath);
    const graphPaths = resolveOrgTaskGraphPaths(changeDir, tasksPath);
    expect(graphPaths.changeDir).toBe(canonicalChangeDir);
    expect(graphPaths.sourcePath).toBe(canonicalTasksPath);
    expect(graphPaths.sourceRelativePath).toBe('tasks.org');
    expect(graphPaths.lockPath).toBe(path.join(canonicalChangeDir, '.tasks.org.lock'));
    expect(path.isAbsolute(graphPaths.cacheDir)).toBe(true);
    expect(graphPaths.graphPath.startsWith(graphPaths.cacheDir + path.sep)).toBe(true);

    const fsmPath = resolveFsmPath(fsmsDir, 'workflow-v1');
    expect(fsmPath).toBe(path.join(fsmsDir, 'workflow-v1.mmd'));
    expect(fsmPath).toBe(path.resolve(fsmsDir, 'workflow-v1.mmd'));
    const winFsmsDir = 'C:\\repo\\tspec\\fsms';
    expect(resolveFsmPath(winFsmsDir, 'workflow-v1', path.win32)).toBe(
      path.win32.join(winFsmsDir, 'workflow-v1.mmd')
    );

    const repoFsmPath = path.resolve(
      process.cwd(),
      'openspec',
      'changes',
      'torcho-spec-workflow-v1',
      'fsms',
      'workflow-v1.mmd'
    );
    const repoFsm = fs.readFileSync(repoFsmPath, 'utf-8').replace(
      /^%% tspec-fsm: mode=full target=workflow-v1$/m,
      '%% tspec-fsm: mode=full slug=workflow-v1 lifecycle=terminating'
    );
    const fsmCheck = checkStateMachineModel(repoFsm, {
      filePath: path.join('openspec', 'changes', 'torcho-spec-workflow-v1', 'fsms', 'workflow-v1.mmd'),
    });
    expect(fsmCheck.valid, JSON.stringify(fsmCheck.issues)).toBe(true);

    const localAppData = path.win32.join('C:\\Users', 'tester', 'AppData', 'Local');
    const winEnv = { LOCALAPPDATA: localAppData };
    expect(resolveOpenSpecCacheRoot({ platform: 'win32', env: winEnv, tmpdir: 'C:\\Temp' })).toBe(
      path.win32.join(localAppData, 'tspec', 'cache')
    );
    expect(resolveOrgTaskGraphCacheRoot({ platform: 'win32', env: winEnv, tmpdir: 'C:\\Temp' })).toBe(
      path.win32.join(localAppData, 'tspec', 'cache', 'task-graph')
    );
    expect(
      resolveOpenSpecCacheRoot({
        platform: 'linux',
        env: { XDG_CACHE_HOME: '/var/cache/tester' },
        tmpdir: '/tmp',
      })
    ).toBe(path.posix.join('/var/cache/tester', 'tspec'));

    const reportDir = path.join(
      changeDir,
      'reports',
      'evidence-section-alpha',
      'nested-bundle-beta',
      'validation-output-gamma',
      'final-artifacts-delta'
    );
    fs.mkdirSync(reportDir, { recursive: true });
    const reportPath = path.join(reportDir, 'long-report.txt');
    expect(reportPath).toBe(path.resolve(reportDir, 'long-report.txt'));
    expect(reportPath.length).toBeGreaterThan(changeDir.length + 60);
    const reportContent = 'r'.repeat(3000);
    fs.writeFileSync(reportPath, reportContent, 'utf-8');
    const originalBytes = fs.readFileSync(reportPath);

    const reportBody = composeOrgTaskEvidenceReportBody(reportPath);
    expect(reportBody.absolutePath).toBe(path.resolve(reportPath));
    expect(reportBody.absolutePath).toBe(reportPath);
    expect(reportBody.byteLength).toBe(Buffer.byteLength(reportContent, 'utf-8'));
    expect(reportBody.lineCount).toBe(1);
    expect(reportBody.truncated).toBe(true);
    expect(reportBody.body).toBe(
      `${'r'.repeat(ORG_TASK_EVIDENCE_REPORT_MAX_CHARS)}\nReport: ${path.resolve(reportPath)} (${reportContent.length} bytes, 1 lines)`
    );
    expect(fs.readFileSync(reportPath)).toEqual(originalBytes);
  });

  it('preserves UTF-8 BOM and CRLF raw bytes across decision suspend and resume writes', () => {
    const root = makeTempRoot();
    const changeDir = path.join(root, 'tspec', 'changes', 'crlf-bom-demo');
    fs.mkdirSync(changeDir, { recursive: true });
    const tasksPath = writeWorkflowTasks(
      changeDir,
      [
        '* TODO Choose format',
        ':PROPERTIES:',
        ':ID: dec-crlf',
        ':KIND: decision',
        ':OPTIONS: keep-dual-format, single-format',
        ':BRANCH_keep-dual-format: branch-dual',
        ':BRANCH_single-format: branch-single',
        ':END:',
        'Keep dual format or switch to single format?',
        '*** Criteria',
        '- Format chosen',
        '* TODO Dual branch',
        ':PROPERTIES:',
        ':ID: branch-dual',
        ':END:',
        '*** Criteria',
        '- Dual delivered',
        '* TODO Single branch',
        ':PROPERTIES:',
        ':ID: branch-single',
        ':END:',
        '*** Criteria',
        '- Single delivered',
      ],
      '\r\n',
      true
    );

    const originalBytes = fs.readFileSync(tasksPath);
    expect(originalBytes[0]).toBe(0xef);
    expect(originalBytes[1]).toBe(0xbb);
    expect(originalBytes[2]).toBe(0xbf);

    const raw = fs.readFileSync(tasksPath, 'utf-8');
    const doc = parseOrgTasksDocument(raw, tasksPath, { expectedTaskModel: 'workflow-v1' });
    const suspended = suspendOrgDecisionTask(changeDir, doc, 'dec-crlf', {
      now: new Date('2026-12-01T06:00:00.000Z'),
    });
    const suspendedBuffer = Buffer.from(suspended.content, 'utf-8');
    expect([suspendedBuffer[0], suspendedBuffer[1], suspendedBuffer[2]]).toEqual([0xef, 0xbb, 0xbf]);
    expect(suspended.content).not.toMatch(/(^|[^\r])\n/);
    expect(suspended.content).toContain('\r\n');
    fs.writeFileSync(tasksPath, suspendedBuffer);
    expect(fs.readFileSync(tasksPath).equals(suspendedBuffer)).toBe(true);

    resolveChangeDecision(changeDir, {
      slug: 'keep-dual-format',
      reason: 'Compatibility with existing consumers',
      now: new Date('2026-12-01T06:10:00.000Z'),
    });
    expect(fs.existsSync(path.join(changeDir, 'decisions.yaml'))).toBe(true);
    expect(resolveChangeDecisionsPath(changeDir)).toBe(path.join(changeDir, 'decisions.yaml'));

    const suspendedDoc = parseOrgTasksDocument(suspended.content, tasksPath, {
      expectedTaskModel: 'workflow-v1',
    });
    const resumed = resumeOrgDecisionTask(changeDir, suspendedDoc, 'dec-crlf');
    if (resumed.status !== 'resumed') throw new Error(`expected resumed, got ${resumed.status}`);
    const resumedBuffer = Buffer.from(resumed.content, 'utf-8');
    expect([resumedBuffer[0], resumedBuffer[1], resumedBuffer[2]]).toEqual([0xef, 0xbb, 0xbf]);
    expect(resumed.content).not.toMatch(/(^|[^\r])\n/);
    expect(resumed.content).toContain('* DOING Choose format');
    expect(resumed.content).toContain('* CANCELLED Single branch');
    expect(resumed.content).toContain('decision: keep-dual-format');
  });

  it('folds FILES paths case-insensitively on darwin and win32 wave conflict checks while keeping Linux case-sensitive', () => {
    const content = [
      '#+TITLE: Case Folding Fixture',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
      '* TODO Upper case claim',
      ':PROPERTIES:',
      ':ID: case-upper',
      ':FILES: Src/App.ts',
      ':END:',
      '*** Criteria',
      '- Upper task delivered',
      '* TODO Lower case claim',
      ':PROPERTIES:',
      ':ID: case-lower',
      ':FILES: src/app.ts',
      ':END:',
      '*** Criteria',
      '- Lower task delivered',
      '* TODO Dependent task',
      ':PROPERTIES:',
      ':ID: case-dependent',
      ':DEPENDS_ON: case-upper',
      ':END:',
      '*** Criteria',
      '- Dependent delivered',
      '',
    ].join('\n');
    const graph = buildOrgTaskGraphFromContent(content, 'tasks.org');
    expect(graph.taskModel).toBe('workflow-v1');

    for (const platform of ['darwin', 'win32'] as const) {
      const waves = computeOrgTaskGraphWaves(graph, { platform });
      const upper = waves.byTaskId.get('case-upper');
      const lower = waves.byTaskId.get('case-lower');
      expect(upper?.wave).toBe(0);
      expect(lower?.wave).toBe(0);
      expect(upper?.conflicts).toContainEqual(
        expect.objectContaining({ otherTaskId: 'case-lower', kind: 'files' })
      );
      expect(lower?.conflicts).toContainEqual(
        expect.objectContaining({ otherTaskId: 'case-upper', kind: 'files' })
      );
      expect(waves.byTaskId.get('case-dependent')?.wave).toBe(1);
    }

    const linuxWaves = computeOrgTaskGraphWaves(graph, { platform: 'linux' });
    expect(linuxWaves.byTaskId.get('case-upper')?.conflicts).toEqual([]);
    expect(linuxWaves.byTaskId.get('case-lower')?.conflicts).toEqual([]);
    expect(linuxWaves.byTaskId.get('case-dependent')?.wave).toBe(1);
  });
});
