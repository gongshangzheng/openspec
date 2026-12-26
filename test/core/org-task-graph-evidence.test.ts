import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startOrgTaskGraphServer } from '../../src/core/org-task-graph-serve.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';

const tempRoots: string[] = [];
const runningServers: Array<{ close: () => Promise<void> }> = [];

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-graph-evidence-'));
  tempRoots.push(root);
  const changeDir = path.join(root, 'tspec', 'changes', 'sample-change');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
  await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n');
  await fs.writeFile(path.join(changeDir, 'tasks.org'), [
    '#+TITLE: Tasks',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED ABORTED',
    '* DONE Evidence task',
    ':PROPERTIES:',
    ':ID: evidence-task-id',
    ':END:',
    'Task description.',
    '*** Criteria',
    '- criterion is satisfied',
    '*** Evidences',
    '**** [PASS] Evidence summary',
    ':PROPERTIES:',
    ':ID: 00000000-0000-4000-8000-000000000001',
    ':SLUG: evidence-summary',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${computeCriteriaSha256('- criterion is satisfied')}`,
    ':RECORDED_AT: 2026-01-02T03:04:05.000Z',
    ':END:',
    'PRIVATE_FULL_EVIDENCE_TEXT',
    '',
  ].join('\n'));
  return root;
}

async function start(root: string) {
  const server = await startOrgTaskGraphServer({
    planningRoot: root,
    changeNames: ['sample-change'],
    initialChange: 'sample-change',
    port: 0,
  });
  runningServers.push(server);
  return server;
}

async function request(port: number, pathname: string, method = 'GET') {
  return await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: pathname, method,
      headers: { host: `127.0.0.1:${port}` },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function filesUnder(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await filesUnder(fullPath)).map((child) => path.join(entry.name, child)));
    else files.push(entry.name);
  }
  return files.sort();
}

afterEach(async () => {
  await Promise.all(runningServers.splice(0).map((server) => server.close()));
  await Promise.all(tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe('on-demand task graph evidence', () => {
  it('keeps full evidence out of the snapshot and returns rendered blocks only on request', async () => {
    const root = await makeRoot();
    const changeDir = path.join(root, 'tspec', 'changes', 'sample-change');
    const before = await filesUnder(changeDir);
    const server = await start(root);

    const snapshotResponse = await request(server.port, '/api/graph?change=sample-change');
    expect(snapshotResponse.status).toBe(200);
    const snapshot = JSON.parse(snapshotResponse.body) as { graph: { nodes: unknown[] } };
    expect(JSON.stringify(snapshot.graph)).not.toContain('PRIVATE_FULL_EVIDENCE_TEXT');
    expect(JSON.stringify(snapshot.graph)).toContain('Evidence summary');

    const evidenceResponse = await request(server.port, '/api/evidence?change=sample-change&task=evidence-task-id');
    expect(evidenceResponse.status).toBe(200);
    const evidence = JSON.parse(evidenceResponse.body) as { blocks: Array<{ type: string; children?: Array<{ type: string; text?: string }> }> };
    expect(evidence.blocks).toEqual([{
      type: 'heading', level: 4, title: '[PASS] Evidence summary', children: [
        { type: 'property-drawer', properties: [
          { name: 'ID', value: '00000000-0000-4000-8000-000000000001' },
          { name: 'SLUG', value: 'evidence-summary' },
          { name: 'RESULT', value: 'pass' },
          { name: 'CRITERIA_SHA256', value: computeCriteriaSha256('- criterion is satisfied') },
          { name: 'RECORDED_AT', value: '2026-01-02T03:04:05.000Z' },
        ], collapsed: true },
        { type: 'paragraph', children: [{ type: 'text', text: 'PRIVATE_FULL_EVIDENCE_TEXT' }] },
      ],
    }]);
    expect(evidenceResponse.body).not.toContain('<p>');

    expect((await request(server.port, '/api/evidence?change=sample-change&task=missing-task')).status).toBe(404);
    expect((await request(server.port, '/api/evidence?change=missing-change&task=evidence-task-id')).status).toBe(404);
    expect((await request(server.port, '/api/evidence?task=evidence-task-id')).status).toBe(400);
    expect((await request(server.port, '/api/evidence?change=sample-change')).status).toBe(400);
    expect((await request(server.port, '/api/evidence?change=sample-change&task=evidence-task-id', 'POST')).status).toBe(405);
    expect(await filesUnder(changeDir)).toEqual(before);
  });
});
