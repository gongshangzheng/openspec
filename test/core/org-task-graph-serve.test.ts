import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startOrgTaskGraphServer } from '../../src/core/org-task-graph-serve.js';

const tempRoots: string[] = [];
const runningServers: Array<{ close: () => Promise<void> }> = [];
let previousCacheDir: string | undefined;

beforeEach(async () => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-graph-serve-cache-'));
  tempRoots.push(cacheRoot);
  previousCacheDir = process.env.OPENSPEC_CACHE_DIR;
  process.env.OPENSPEC_CACHE_DIR = cacheRoot;
});

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-graph-serve-'));
  tempRoots.push(root);
  const changeDir = path.join(root, 'tspec', 'changes', 'sample-change');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
  await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
  await fs.writeFile(path.join(changeDir, 'tasks.org'), [
    '#+TITLE: Tasks',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED ABORTED',
    '* TODO Public task title',
    ':PROPERTIES:',
    ':ID: task-public-id',
    ':END:',
    'PRIVATE_TASK_DESCRIPTION',
    '*** Criteria',
    '- remains read only',
    '',
  ].join('\n'));
  return root;
}

async function installWikiCore(dir: string, designScript: string): Promise<string> {
  const file = path.join(dir, 'hc');
  await fs.writeFile(file, [
    `#!${process.execPath}`,
    "if (process.argv.includes('--version')) process.stdout.write('hc 9.9.3\\n');",
    "if (process.argv.includes('design-principles')) {",
    `  ${designScript}`,
    '}',
    'process.exit(0);',
    '',
  ].join('\n'), { mode: 0o755 });
  return file;
}

async function start(root: string) {
  const service = await startOrgTaskGraphServer({ planningRoot: root, changeNames: ['sample-change'], initialChange: 'sample-change', port: 0 });
  runningServers.push(service);
  return service;
}

async function request(
  port: number,
  pathname: string,
  options: { method?: string; host?: string } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathname,
      method: options.method ?? 'GET',
      headers: { host: options.host ?? `127.0.0.1:${port}` },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function canBind(port: number): Promise<boolean> {
  const server = net.createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve());
    });
    return true;
  } catch {
    return false;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

afterEach(async () => {
  if (previousCacheDir === undefined) {
    delete process.env.OPENSPEC_CACHE_DIR;
  } else {
    process.env.OPENSPEC_CACHE_DIR = previousCacheDir;
  }
  await Promise.all(runningServers.splice(0).map((server) => server.close()));
  await Promise.all(tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe('read-only Org task graph HTTP service', () => {
  it('serves identity, page and read-only snapshot from a real loopback listener', async () => {
    const root = await makeRoot();
    const service = await start(root);

    const identityResponse = await request(service.port, '/api/identity');
    const identity = JSON.parse(identityResponse.body) as Record<string, unknown>;
    expect(identityResponse.status).toBe(200);
    expect(identity).toMatchObject({ product: 'OpenSpec', service: 'task-graph', protocol: expect.any(Number), root });
    expect(identityResponse.body).not.toContain('PRIVATE_TASK_DESCRIPTION');
    expect(identityResponse.body).not.toContain('Public task title');

    const page = await request(service.port, '/');
    expect(page.status).toBe(200);
    expect(page.body).toContain('task-graph-data');
    expect(page.body).toContain('Public task title');

    const changes = await request(service.port, '/api/changes');
    expect(changes.status).toBe(200);
    expect(JSON.parse(changes.body)).toMatchObject({ changes: [{ name: 'sample-change', status: 'ready' }] });

    const snapshot = await request(service.port, '/api/graph?change=sample-change');
    expect(snapshot.status).toBe(200);
    expect(JSON.parse(snapshot.body)).toMatchObject({ change: 'sample-change', graph: { nodes: expect.any(Array) } });
  });

  it('rejects non-GET requests, untrusted Host headers and unknown changes/routes', async () => {
    const root = await makeRoot();
    const service = await start(root);

    const post = await request(service.port, '/api/identity', { method: 'POST' });
    expect(post.status).toBe(405);
    expect(post.headers.allow).toBe('GET');
    expect(post.body).toMatch(/read.only|只读/iu);

    expect((await request(service.port, '/', { host: `example.test:${service.port}` })).status).toBe(403);
    expect((await request(service.port, '/', { host: `localhost:${service.port + 1}` })).status).toBe(403);
    expect((await request(service.port, '/unknown')).status).toBe(404);
    expect((await request(service.port, '/api/graph?change=missing')).status).toBe(404);
    expect((await request(service.port, '/api/events?change=missing')).status).toBe(404);
    expect((await request(service.port, '/api/evidence?change=missing&task=id')).status).toBe(404);
  });

  it('does not create graph or view files in changeDir and serves on demand even if OS cache is unwritable', async () => {
    const root = await makeRoot();
    const changeDir = path.join(root, 'tspec', 'changes', 'sample-change');
    const blockerFile = path.join(root, 'cache-blocker');
    await fs.writeFile(blockerFile, 'not-a-dir', 'utf-8');
    process.env.OPENSPEC_CACHE_DIR = blockerFile;
    const before = (await fs.readdir(changeDir)).sort();
    const service = await start(root);

    expect((await request(service.port, '/')).status).toBe(200);
    expect((await request(service.port, '/api/graph?change=sample-change')).status).toBe(200);
    const after = (await fs.readdir(changeDir)).sort();
    expect(after).toEqual(before);
    expect(after).not.toContain('task-graph.json');
    expect(after).not.toContain('graph.json');
    expect(after).not.toContain('model.view.json');
  });

  it('closes watchers and releases its loopback port immediately', async () => {
    const root = await makeRoot();
    const service = await start(root);
    const port = service.port;

    await service.close();
    runningServers.splice(runningServers.indexOf(service), 1);

    expect(await canBind(port)).toBe(true);
  });

  it('serves wiki content fresh on every request and ignores query parameters', async () => {
    const root = await makeRoot();
    const wikiDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-core-'));
    tempRoots.push(wikiDir);
    const contentFile = path.join(wikiDir, 'content.org');
    const initialContent = '= Design Principles\n\nFirst body.\n';
    await fs.writeFile(contentFile, initialContent);
    const core = await installWikiCore(wikiDir, [
      "const fs = require('node:fs');",
      "const crypto = require('node:crypto');",
      `const content = fs.readFileSync(${JSON.stringify(contentFile)}, 'utf8');`,
      'process.stdout.write(JSON.stringify({',
      '  schemaVersion: 1,',
      "  coreVersion: '9.9.3',",
      "  contentSha256: crypto.createHash('sha256').update(content, 'utf8').digest('hex'),",
      '  content,',
      '}));',
    ].join('\n'));
    const service = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
      wiki: { torchoCore: core },
    });
    runningServers.push(service);

    const first = await request(service.port, '/api/wiki?torchoCore=/should/not/change');
    const firstResult = JSON.parse(first.body) as { status: string; coreVersion: string; contentSha256: string; content: string };
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(firstResult).toMatchObject({ status: 'ready', coreVersion: '9.9.3', content: initialContent });
    expect(firstResult.contentSha256).toBe(createHash('sha256').update(initialContent, 'utf8').digest('hex'));

    const updatedContent = '= Design Principles\n\nUpdated body.\n';
    await fs.writeFile(contentFile, updatedContent);
    const second = await request(service.port, '/api/wiki');
    const secondResult = JSON.parse(second.body) as { status: string; contentSha256: string; content: string };
    expect(secondResult).toMatchObject({ status: 'ready', content: updatedContent });
    expect(secondResult.contentSha256).toBe(createHash('sha256').update(updatedContent, 'utf8').digest('hex'));
    expect(secondResult.contentSha256).not.toBe(firstResult.contentSha256);
  });

  it('maps a fixed startup failure to unavailable and does not allow query overrides', async () => {
    const root = await makeRoot();
    const service = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
      wiki: { coreMode: 'app', coreStatus: 'active_core_unavailable' },
    });
    runningServers.push(service);

    const response = await request(service.port, '/api/wiki?torchoCore=/should/not/change');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(response.body)).toEqual({ status: 'unavailable', reason: 'active_core_unavailable' });
    expect(response.body).not.toContain('/should/not/change');
    expect(response.body).not.toContain('Design Principles');
  });

  it('maps invalid core output to an unavailable core error without PATH fallback', async () => {
    const root = await makeRoot();
    const wikiDir = await fs.mkdtemp(path.join(os.tmpdir(), 'invalid-wiki-core-'));
    tempRoots.push(wikiDir);
    const core = await installWikiCore(wikiDir, "process.stdout.write('not-json');");
    const service = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
      wiki: { torchoCore: core },
    });
    runningServers.push(service);

    const response = await request(service.port, '/api/wiki');
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ status: 'unavailable', reason: 'design_principles_invalid_output' });
    expect(response.body).not.toContain('not-json');
  });
});
