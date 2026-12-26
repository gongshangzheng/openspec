import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startOrgTaskGraphServer } from '../../src/core/org-task-graph-serve.js';
import type { WikiStartupInput } from '../../src/core/org-task-graph-wiki.js';

const tempRoots: string[] = [];
const runningServers: Array<{ close: () => Promise<void> }> = [];
let previousCacheDir: string | undefined;
let previousPath: string | undefined;

beforeEach(async () => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-graph-serve-cache-'));
  tempRoots.push(cacheRoot);
  previousCacheDir = process.env.OPENSPEC_CACHE_DIR;
  previousPath = process.env.PATH;
  process.env.OPENSPEC_CACHE_DIR = cacheRoot;
});

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-graph-serve-'));
  tempRoots.push(root);
  const changeDir = path.join(root, 'tspec', 'changes', 'sample-change');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
  await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n');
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

async function installWikiCore(dir: string, designScript: string, version = '9.9.3', name = 'hc'): Promise<string> {
  const file = path.join(dir, name);
  await fs.writeFile(file, [
    `#!${process.execPath}`,
    `if (process.argv.includes('--version')) process.stdout.write('hc ${version}\\n');`,
    "if (process.argv.includes('design-principles')) {",
    `  ${designScript}`,
    '}',
    'process.exit(0);',
    '',
  ].join('\n'), { mode: 0o755 });
  return file;
}

function makeWikiOutputScript(contentFile: string, versionFile?: string, schemaVersion = 1): string {
  const versionExpr = versionFile
    ? `fs.readFileSync(${JSON.stringify(versionFile)}, 'utf8').trim()`
    : `'9.9.3'`;
  return [
    "const fs = require('node:fs');",
    "const crypto = require('node:crypto');",
    `const content = fs.readFileSync(${JSON.stringify(contentFile)}, 'utf8');`,
    `const coreVersion = ${versionExpr};`,
    'process.stdout.write(JSON.stringify({',
    `  schemaVersion: ${schemaVersion},`,
    '  coreVersion,',
    "  contentSha256: crypto.createHash('sha256').update(content, 'utf8').digest('hex'),",
    '  content,',
    '}));',
  ].join('\n');
}

async function installRecordingWikiCore(
  dir: string,
  markerFile: string,
  version: string,
  content: string,
  name = 'hc'
): Promise<string> {
  const file = path.join(dir, name);
  await fs.writeFile(file, [
    `#!${process.execPath}`,
    "const fs = require('node:fs');",
    "const crypto = require('node:crypto');",
    `fs.appendFileSync(${JSON.stringify(markerFile)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
    `if (process.argv.includes('--version')) process.stdout.write('hc ${version}\\n');`,
    "if (process.argv.includes('design-principles')) {",
    `  const content = ${JSON.stringify(content)};`,
    '  process.stdout.write(JSON.stringify({',
    '    schemaVersion: 1,',
    `    coreVersion: ${JSON.stringify(version)},`,
    "    contentSha256: crypto.createHash('sha256').update(content, 'utf8').digest('hex'),",
    '    content,',
    '  }));',
    '}',
    'process.exit(0);',
    '',
  ].join('\n'), { mode: 0o755 });
  return file;
}

async function readMarkerLines(markerFile: string): Promise<string[]> {
  try {
    const raw = await fs.readFile(markerFile, 'utf8');
    return raw.split('\n').filter((line) => line !== '');
  } catch {
    return [];
  }
}

async function start(root: string) {
  const service = await startOrgTaskGraphServer({ planningRoot: root, changeNames: ['sample-change'], initialChange: 'sample-change', port: 0 });
  runningServers.push(service);
  return service;
}

async function request(
  port: number,
  pathname: string,
  options: { method?: string; host?: string; body?: string } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathname,
      method: options.method ?? 'GET',
      headers: {
        host: options.host ?? `127.0.0.1:${port}`,
        ...(options.body !== undefined ? { 'content-length': Buffer.byteLength(options.body) } : {}),
      },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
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
  if (previousPath === undefined) {
    delete process.env.PATH;
  } else {
    process.env.PATH = previousPath;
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

  it('serves wiki content and version fresh on every request and ignores query parameters and body', async () => {
    const root = await makeRoot();
    const wikiDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-core-'));
    tempRoots.push(wikiDir);
    const contentFile = path.join(wikiDir, 'content.org');
    const versionFile = path.join(wikiDir, 'version.txt');
    const initialContent = '= Design Principles\n\nFirst body.\n';
    await fs.writeFile(contentFile, initialContent);
    await fs.writeFile(versionFile, '9.9.3\n');
    const core = path.join(wikiDir, 'hc');
    await fs.writeFile(core, [
      `#!${process.execPath}`,
      "const fs = require('node:fs');",
      `const version = fs.readFileSync(${JSON.stringify(versionFile)}, 'utf8').trim();`,
      "if (process.argv.includes('--version')) process.stdout.write(`hc ${version}\\n`);",
      "if (process.argv.includes('design-principles')) {",
      makeWikiOutputScript(contentFile, versionFile),
      '}',
      'process.exit(0);',
      '',
    ].join('\n'), { mode: 0o755 });
    const service = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
      wiki: { torchoCore: core },
    });
    runningServers.push(service);

    const first = await request(
      service.port,
      '/api/wiki?torchoCore=/should/not/change&coreMode=app&coreStatus=active_core_unavailable&mode=standalone&reason=bogus&file=/etc/passwd&cmd=id',
      { body: JSON.stringify({ torchoCore: '/body/override', coreStatus: 'active_core_fixed_failed' }) }
    );
    const firstResult = JSON.parse(first.body) as Record<string, unknown>;
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(firstResult).toMatchObject({ status: 'ready', coreVersion: '9.9.3', content: initialContent });
    expect(firstResult).not.toHaveProperty('reason');
    expect(firstResult.contentSha256).toBe(createHash('sha256').update(initialContent, 'utf8').digest('hex'));

    const updatedContent = '= Design Principles\n\nUpdated body.\n';
    await fs.writeFile(contentFile, updatedContent);
    await fs.writeFile(versionFile, '9.9.4\n');
    const second = await request(service.port, '/api/wiki');
    const secondResult = JSON.parse(second.body) as Record<string, unknown>;
    expect(second.status).toBe(200);
    expect(second.headers['cache-control']).toBe('no-store');
    expect(secondResult).toMatchObject({ status: 'ready', coreVersion: '9.9.4', content: updatedContent });
    expect(secondResult).not.toHaveProperty('reason');
    expect(secondResult.contentSha256).toBe(createHash('sha256').update(updatedContent, 'utf8').digest('hex'));
    expect(secondResult.contentSha256).not.toBe(firstResult.contentSha256);

    await fs.rm(core);
    const afterRemoval = await request(service.port, '/api/wiki');
    const afterRemovalResult = JSON.parse(afterRemoval.body) as Record<string, unknown>;
    expect(afterRemoval.status).toBe(200);
    expect(afterRemoval.headers['cache-control']).toBe('no-store');
    expect(afterRemovalResult).toEqual({ status: 'unavailable', reason: 'active_core_unavailable' });
    expect(afterRemovalResult).not.toHaveProperty('content');
    expect(afterRemoval.body).not.toContain('Updated body.');
    expect(afterRemoval.body).not.toContain(core);
  });

  it('rejects non-GET requests and untrusted Host headers on /api/wiki', async () => {
    const root = await makeRoot();
    const service = await start(root);

    for (const method of ['POST', 'PUT', 'DELETE']) {
      const response = await request(service.port, '/api/wiki', { method });
      expect(response.status).toBe(405);
      expect(response.headers.allow).toBe('GET');
      expect(response.headers['cache-control']).toBe('no-store');
    }

    const badHost = await request(service.port, '/api/wiki', { host: `example.test:${service.port}` });
    expect(badHost.status).toBe(403);
    expect(badHost.headers['cache-control']).toBe('no-store');
  });

  it('keeps app mode pinned to the startup executable across repeated requests without discovering PATH', async () => {
    const root = await makeRoot();
    const fixedDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-fixed-'));
    const pathDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-path-'));
    tempRoots.push(fixedDir, pathDir);
    const pathMarker = path.join(pathDir, 'invocations.log');
    const fixedCore = await installRecordingWikiCore(
      fixedDir,
      path.join(fixedDir, 'invocations.log'),
      '1.2.3',
      '= Fixed\n\nFixed app core.\n',
      'herdr-core'
    );
    await installRecordingWikiCore(pathDir, pathMarker, '9.0.0', '= Path\n\nShould never run.\n', 'hc');
    process.env.PATH = `${pathDir}${path.delimiter}${previousPath ?? ''}`;

    const wikiInput: WikiStartupInput = { torchoCore: fixedCore, coreMode: 'app' };
    const service = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
      wiki: wikiInput,
    });
    runningServers.push(service);
    wikiInput.torchoCore = '/mutated/after/start';
    wikiInput.coreStatus = 'active_core_outside_repository';

    for (let i = 0; i < 2; i++) {
      const response = await request(service.port, '/api/wiki?torchoCore=/override&mode=standalone&coreStatus=bogus');
      const result = JSON.parse(response.body) as Record<string, unknown>;
      expect(response.status).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(result).toMatchObject({ status: 'ready', coreVersion: '1.2.3', content: '= Fixed\n\nFixed app core.\n' });
      expect(result).not.toHaveProperty('reason');
    }
    expect(await readMarkerLines(pathMarker)).toEqual([]);
  });

  it('maps a fixed startup failure repeatedly without executing PATH candidates or allowing query overrides', async () => {
    const root = await makeRoot();
    const pathDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-blocked-path-'));
    tempRoots.push(pathDir);
    const pathMarker = path.join(pathDir, 'invocations.log');
    await installRecordingWikiCore(pathDir, pathMarker, '2.0.0', '= Path\n\nMust not take over.\n', 'hc');
    process.env.PATH = `${pathDir}${path.delimiter}${previousPath ?? ''}`;

    const service = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
      wiki: { coreMode: 'app', coreStatus: 'active_core_outside_repository' },
    });
    runningServers.push(service);

    for (let i = 0; i < 2; i++) {
      const response = await request(
        service.port,
        '/api/wiki?torchoCore=/should/not/change&coreMode=standalone&coreStatus=active_core_unavailable&reason=bogus'
      );
      const result = JSON.parse(response.body) as Record<string, unknown>;
      expect(response.status).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(result).toEqual({ status: 'unavailable', reason: 'active_core_outside_repository' });
      expect(result).not.toHaveProperty('content');
      expect(result).not.toHaveProperty('executablePath');
      expect(response.body).not.toContain('/should/not/change');
      expect(response.body).not.toContain('Must not take over');
    }
    expect(await readMarkerLines(pathMarker)).toEqual([]);
  });

  it('rejects contradictory startup input containing both torchoCore and coreStatus without executing either', async () => {
    const root = await makeRoot();
    const wikiDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-conflict-'));
    tempRoots.push(wikiDir);
    const marker = path.join(wikiDir, 'invocations.log');
    const core = await installRecordingWikiCore(wikiDir, marker, '1.0.0', '= Conflict\n');
    const service = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
      wiki: { torchoCore: core, coreMode: 'app', coreStatus: 'active_core_unavailable' },
    });
    runningServers.push(service);

    const response = await request(service.port, '/api/wiki');
    const result = JSON.parse(response.body) as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(result).toEqual({ status: 'unavailable', reason: 'active_core_fixed_failed' });
    expect(result).not.toHaveProperty('content');
    expect(response.body).not.toContain(core);
    expect(await readMarkerLines(marker)).toEqual([]);
  });

  it('does not fall back to PATH when an explicit active core is invalid', async () => {
    const root = await makeRoot();
    const invalidDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-explicit-invalid-'));
    const pathDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-fallback-path-'));
    tempRoots.push(invalidDir, pathDir);
    const pathMarker = path.join(pathDir, 'invocations.log');
    const invalidCore = path.join(invalidDir, 'hc');
    await fs.writeFile(invalidCore, '#!/bin/sh\necho "not-hc"\nexit 0\n', { mode: 0o755 });
    await installRecordingWikiCore(pathDir, pathMarker, '3.0.0', '= Fallback\n\nShould not run.\n', 'hc');
    process.env.PATH = `${pathDir}${path.delimiter}${previousPath ?? ''}`;

    const service = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
      wiki: { torchoCore: invalidCore },
    });
    runningServers.push(service);

    const response = await request(service.port, '/api/wiki');
    const result = JSON.parse(response.body) as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(result).toEqual({ status: 'unavailable', reason: 'active_core_unavailable' });
    expect(result).not.toHaveProperty('content');
    expect(response.body).not.toContain(invalidCore);
    expect(await readMarkerLines(pathMarker)).toEqual([]);
  });

  it('returns version-mismatch with HTTP 200 and no content for an unsupported contract version', async () => {
    const root = await makeRoot();
    const wikiDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-mismatch-'));
    tempRoots.push(wikiDir);
    const contentFile = path.join(wikiDir, 'content.org');
    await fs.writeFile(contentFile, '= Secret\n\nHidden body.\n');
    const core = await installWikiCore(wikiDir, makeWikiOutputScript(contentFile, undefined, 2), '9.9.3');
    const service = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
      wiki: { torchoCore: core },
    });
    runningServers.push(service);

    const response = await request(service.port, '/api/wiki');
    const result = JSON.parse(response.body) as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(result).toEqual({
      status: 'version-mismatch',
      receivedSchemaVersion: 2,
      supportedSchemaVersion: 1,
      binaryVersion: '9.9.3',
      declaredCoreVersion: '9.9.3',
    });
    expect(result).not.toHaveProperty('content');
    expect(response.body).not.toContain('Hidden body.');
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

  it('returns version-mismatch with HTTP 200 and no content when coreVersion drifts from binary', async () => {
    const root = await makeRoot();
    const wikiDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-core-drift-'));
    tempRoots.push(wikiDir);
    const content = '= Secret\n\nHidden drift body.\n';
    const core = await installWikiCore(
      wikiDir,
      [
        "const crypto = require('node:crypto');",
        `const content = ${JSON.stringify(content)};`,
        'process.stdout.write(JSON.stringify({',
        '  schemaVersion: 1,',
        "  coreVersion: '0.1.22',",
        "  contentSha256: crypto.createHash('sha256').update(content, 'utf8').digest('hex'),",
        '  content,',
        '}));',
      ].join('\n'),
      '0.1.23'
    );
    const service = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
      wiki: { torchoCore: core },
    });
    runningServers.push(service);

    const response = await request(service.port, '/api/wiki');
    const result = JSON.parse(response.body) as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(result).toEqual({
      status: 'version-mismatch',
      receivedSchemaVersion: 1,
      supportedSchemaVersion: 1,
      binaryVersion: '0.1.23',
      declaredCoreVersion: '0.1.22',
    });
    expect(result).not.toHaveProperty('content');
    expect(response.body).not.toContain('Hidden drift body.');
  });

  it('resolves herdr-core-only from safe standalone PATH and keeps page CSP unchanged', async () => {
    const root = await makeRoot();
    const pathDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-standalone-herdr-'));
    tempRoots.push(pathDir);
    await installRecordingWikiCore(pathDir, path.join(pathDir, 'calls.log'), '4.2.0', '= Standalone\n\nBody.\n', 'herdr-core');
    process.env.PATH = ['', 'relative-dir', pathDir].join(path.delimiter);

    const service = await start(root);
    const page = await request(service.port, '/');
    expect(page.status).toBe(200);
    expect(page.headers['content-security-policy']).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'"
    );

    const wiki = await request(service.port, '/api/wiki?torchoCore=/override&coreMode=app&coreStatus=bogus');
    expect(wiki.status).toBe(200);
    expect(wiki.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(wiki.body)).toMatchObject({
      status: 'ready',
      schemaVersion: 1,
      coreVersion: '4.2.0',
      content: '= Standalone\n\nBody.\n',
    });
  });

  it('maps every app failure reason code, missing and unknown status over HTTP without PATH execution', async () => {
    const root = await makeRoot();
    const pathDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-app-reasons-path-'));
    tempRoots.push(pathDir);
    const marker = path.join(pathDir, 'path.log');
    await installRecordingWikiCore(pathDir, marker, '5.0.0', '= Path\n\nNever.\n', 'hc');
    process.env.PATH = `${pathDir}${path.delimiter}${previousPath ?? ''}`;

    const cases: Array<{ status?: string; expected: string }> = [
      { status: 'active_core_unavailable', expected: 'active_core_unavailable' },
      { status: 'active_core_not_executable', expected: 'active_core_not_executable' },
      { status: 'active_core_outside_repository', expected: 'active_core_outside_repository' },
      { status: 'wsl_guest_path_unsupported', expected: 'wsl_guest_path_unsupported' },
      { status: 'active_core_fixed_failed', expected: 'active_core_fixed_failed' },
      { status: undefined, expected: 'active_core_fixed_failed' },
      { status: 'unknown_reason', expected: 'active_core_fixed_failed' },
    ];
    for (const entry of cases) {
      const service = await startOrgTaskGraphServer({
        planningRoot: root,
        changeNames: ['sample-change'],
        initialChange: 'sample-change',
        port: 0,
        wiki: { coreMode: 'app', ...(entry.status !== undefined ? { coreStatus: entry.status } : {}) },
      });
      runningServers.push(service);
      const response = await request(service.port, '/api/wiki?coreStatus=override&torchoCore=/nope');
      const body = JSON.parse(response.body) as Record<string, unknown>;
      expect(response.status).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(body).toEqual({ status: 'unavailable', reason: entry.expected });
      expect(body).not.toHaveProperty('content');
      expect(body).not.toHaveProperty('executablePath');
      await service.close();
      runningServers.splice(runningServers.indexOf(service), 1);
    }
    expect(await readMarkerLines(marker)).toEqual([]);
  });

  it('streams initial snapshot and live graph-delta updates over /api/events', async () => {
    const root = await makeRoot();
    const service = await start(root);
    const events: string[] = [];

    await new Promise<void>((resolve, reject) => {
      let buffer = '';
      let updated = false;
      const req = http.get(
        { host: '127.0.0.1', port: service.port, path: '/api/events?change=sample-change', headers: { host: `127.0.0.1:${service.port}` } },
        (res) => {
          expect(res.statusCode).toBe(200);
          expect(res.headers['content-type']).toContain('text/event-stream');
          expect(res.headers['cache-control']).toBe('no-store');
          res.setEncoding('utf8');
          const timer = setTimeout(() => {
            req.destroy();
            reject(new Error(`Timed out waiting for graph-delta SSE event. Seen: ${events.join(', ')}`));
          }, 5000);
          res.on('data', (chunk: string) => {
            buffer += chunk;
            const frames = buffer.split('\n\n');
            buffer = frames.pop() ?? '';
            for (const frame of frames) {
              const eventLine = frame.split('\n').find((line) => line.startsWith('event: '));
              if (!eventLine) continue;
              const eventName = eventLine.slice('event: '.length);
              events.push(eventName);
              if (eventName === 'snapshot' && !updated) {
                updated = true;
                const tasksFile = path.join(root, 'tspec', 'changes', 'sample-change', 'tasks.org');
                void fs.writeFile(tasksFile, [
                  '#+TITLE: Tasks',
                  '#+TSPEC_TASK_MODEL: workflow-v1',
                  '#+TODO: TODO DOING | DONE CANCELLED ABORTED',
                  '* DOING Updated task title',
                  ':PROPERTIES:',
                  ':ID: task-public-id',
                  ':END:',
                  'UPDATED_BODY',
                  '*** Criteria',
                  '- remains read only',
                  '',
                ].join('\n'));
              }
              if (eventName === 'graph-delta') {
                clearTimeout(timer);
                req.destroy();
                resolve();
              }
            }
          });
        }
      );
      req.on('error', (error) => {
        if (events.includes('graph-delta')) resolve();
        else reject(error);
      });
    });

    expect(events).toContain('changes');
    expect(events).toContain('snapshot');
    expect(events).toContain('graph-delta');
  });
});
