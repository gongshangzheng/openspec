import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { packageRelease, RELEASE_TARGETS } from '../scripts/binary/release-package.mjs';

// scripts/binary/install.sh against a local stand-in for GitHub's releases
// page: its .atom feed plus /download/<tag>/<file>. The "binaries" are tiny
// scripts that print their version, so no real build is needed.
const installer = path.resolve('scripts/binary/install.sh');
const installerPs1 = path.resolve('scripts/binary/install.ps1');
const ASSETS = [
  'tspec-darwin-arm64',
  'tspec-darwin-x64',
  'tspec-linux-arm64',
  'tspec-linux-x64',
  'tspec-linux-arm64-musl',
  'tspec-linux-x64-musl',
];
const GRAPH_MODULE_CONTENT = 'export const ORG_TASK_GRAPH_FORMAT_VERSION = 3;\n';
const NODE_REQUIREMENT = '>=22.20.0';
const GRAPH_INTERFACE_CONTENT = `${JSON.stringify({
  schemaVersion: 1,
  entry: 'graph/org-task-graph.mjs',
  interfaceVersion: 'org-task-graph-v3',
  formatVersion: 3,
  releaseVersion: '1.2.0',
  nodeRequirement: NODE_REQUIREMENT,
  installEntry: 'graph/org-task-graph.mjs',
  installSchemas: 'schemas',
  installLicense: 'LICENSE',
}, null, 2)}\n`;

function selectedTarget(): (typeof RELEASE_TARGETS)[number] {
  const platform = process.platform === 'darwin' ? 'darwin' : 'linux';
  return RELEASE_TARGETS.find((entry) => entry.platform === platform && entry.architecture === process.arch)
    ?? RELEASE_TARGETS[0];
}

describe.skipIf(process.platform === 'win32')('standalone installer (install.sh)', () => {
  let root: string;
  let server: http.Server;
  let base: string;

  function pkgRoot(site: string, tag: string) {
    const workspace = fs.mkdtempSync(path.join(root, `${site}-${tag}-`));
    const version = tag.replace(/^v/, '');
    fs.mkdirSync(path.join(workspace, 'dist-bin/graph'), { recursive: true });
    fs.mkdirSync(path.join(workspace, 'schemas/spec-driven/templates'), { recursive: true });
    fs.writeFileSync(path.join(workspace, 'LICENSE'), 'MIT\n');
    fs.writeFileSync(path.join(workspace, 'schemas/spec-driven/schema.yaml'), 'id: spec-driven\n');
    fs.writeFileSync(path.join(workspace, 'schemas/spec-driven/templates/proposal.md'), '# Proposal\n');
    fs.writeFileSync(path.join(workspace, 'dist-bin/graph/org-task-graph.mjs'), GRAPH_MODULE_CONTENT);
    fs.writeFileSync(path.join(workspace, 'dist-bin/graph/interface.json'), GRAPH_INTERFACE_CONTENT);
    for (const asset of ASSETS) {
      fs.writeFileSync(
        path.join(workspace, `dist-bin/${asset}`),
        '#!/bin/sh\n' +
        `echo ${version}\n` +
        'if [ -n "${TSPEC_PROBE_MARKER:-}" ]; then echo ran > "$TSPEC_PROBE_MARKER"; fi\n',
        { mode: 0o755 }
      );
    }
    return workspace;
  }

  /**
   * A release produced by the real packager, then served exactly as GitHub
   * does. `complete: false` leaves out SHA256SUMS, as mid-upload.
   */
  async function release(
    site: string,
    tag: string,
    options: {
      complete?: boolean;
      tamper?: boolean;
      mutate?: (dir: string, workspace: string) => void;
      reseal?: boolean;
    } = {}
  ) {
    const dir = path.join(root, site, 'releases', 'download', tag);
    const workspace = pkgRoot(site, tag);
    const targets = RELEASE_TARGETS.filter((target) => ASSETS.includes(`tspec-${target.asset}`));
    await packageRelease({
      root: workspace,
      targets,
      version: tag.replace(/^v/, ''),
      nodeRequirement: NODE_REQUIREMENT,
      outputDir: dir,
    });
    if (options.tamper) {
      for (const target of targets) fs.appendFileSync(path.join(dir, target.archive), '# changed\n');
    }
    options.mutate?.(dir, workspace);
    if (options.reseal) {
      const manifestPath = path.join(dir, 'release-manifest.json');
      const summaryPath = path.join(dir, 'release-summary.json');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
      for (const target of manifest.targets) {
        target.packageSha256 = createHash('sha256')
          .update(fs.readFileSync(path.join(dir, target.archive)))
          .digest('hex');
        const summaryTarget = summary.targets.find((entry: any) => entry.asset === target.asset);
        summaryTarget.packageSha256 = target.packageSha256;
      }
      fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      summary.release.manifestSha256 = createHash('sha256').update(fs.readFileSync(manifestPath)).digest('hex');
      fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
      fs.writeFileSync(
        path.join(dir, 'SHA256SUMS'),
        manifest.targets.map((target: any) => `${target.packageSha256}  ${target.archive}`).join('\n') + '\n'
      );
    }
    if (options.complete === false) fs.writeFileSync(path.join(dir, 'SHA256SUMS'), '');
  }

  /** The releases feed, newest first, as GitHub lists it. */
  function feed(site: string, tags: string[]) {
    fs.mkdirSync(path.join(root, site), { recursive: true });
    const entries = tags.map(
      (tag) => `<entry><link rel="alternate" type="text/html" href="https://github.com/gongshangzheng/torcho-spec/releases/tag/${tag}"/></entry>`
    );
    fs.writeFileSync(path.join(root, site, 'releases.atom'), `<feed>${entries.join('')}</feed>`);
  }

  function install(site: string, env: Record<string, string> = {}, existing?: string) {
    const home = fs.mkdtempSync(path.join(root, 'home-'));
    const bin = path.join(home, 'bin');
    const marker = path.join(home, 'executed');
    if (existing !== undefined) {
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'tspec'), existing);
    }
    return new Promise<{
      code: number;
      out: string;
      installed: string | null;
      installedSha256: string | null;
      installedGraphModule: string | null;
      installedGraphInterface: Record<string, unknown> | null;
      installedSchemas: boolean;
      installedManifest: boolean;
      leftovers: string[];
      binaryExecuted: boolean;
    }>((resolve) => {
      execFile(
        'sh',
        [installer],
        {
          env: {
            PATH: process.env.PATH,
            HOME: home,
            TSPEC_RELEASES_URL: `${base}/${site}/releases`,
            TSPEC_INSTALL_DIR: bin,
            TSPEC_PROBE_MARKER: marker,
            ...env,
          },
        },
        (error, stdout, stderr) => {
          const target = path.join(bin, 'tspec');
          const installedBytes = fs.existsSync(target) ? fs.readFileSync(target) : null;
          const graphModule = path.join(bin, 'graph/org-task-graph.mjs');
          const graphInterface = path.join(bin, 'graph/interface.json');
          resolve({
            code: error ? Number(error.code ?? 1) : 0,
            out: stdout + stderr,
            installed: installedBytes?.toString('utf8') ?? null,
            installedSha256: installedBytes ? createHash('sha256').update(installedBytes).digest('hex') : null,
            installedGraphModule: fs.existsSync(graphModule) ? fs.readFileSync(graphModule, 'utf8') : null,
            installedGraphInterface: fs.existsSync(graphInterface)
              ? JSON.parse(fs.readFileSync(graphInterface, 'utf8'))
              : null,
            installedSchemas: fs.existsSync(path.join(bin, 'schemas')),
            installedManifest: fs.existsSync(path.join(bin, 'RELEASE-MANIFEST.json')),
            leftovers: fs.existsSync(bin) ? fs.readdirSync(bin).filter((name) => name !== 'tspec') : [],
            binaryExecuted: fs.existsSync(marker),
          });
        }
      );
    });
  }

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-installer-'));
    server = http.createServer((req, res) => {
      const file = path.join(root, decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname));
      // Read, rather than check and then read: missing files and folders are a 404.
      let body: Buffer;
      try {
        if (!file.startsWith(root + path.sep)) throw new Error('outside the site');
        body = fs.readFileSync(file);
      } catch {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    feed('current', ['v1.2.0', 'v1.1.0']);
    await release('current', 'v1.2.0');
    await release('current', 'v1.1.0');

    feed('pinned', ['v1.3.0-beta.1', 'v1.2.0', 'v1.1.0']);
    await release('pinned', 'v1.3.0-beta.1');
    await release('pinned', 'v1.2.0');
    await release('pinned', 'v1.1.0');

    // The newest stable release has no standalone files; an older stable one
    // must not be selected in its place.
    feed('incomplete-latest', ['v1.2.0', 'v1.1.0']);
    await release('incomplete-latest', 'v1.2.0', { complete: false });
    await release('incomplete-latest', 'v1.1.0');

    feed('nothing-stable', ['v1.3.0-beta.1', 'v1.2.0-rc.1']);
    await release('nothing-stable', 'v1.3.0-beta.1');
    await release('nothing-stable', 'v1.2.0-rc.1');

    feed('empty', []);

    // Betas and the scoped tag changesets creates first are not stable v-tags.
    feed('noise', ['v1.3.0-beta.1', '%40fission-ai%2Fopenspec%401.3.0', 'v1.2.0']);
    await release('noise', 'v1.3.0-beta.1');
    await release('noise', 'v1.2.0');

    feed('tampered', ['v1.2.0']);
    await release('tampered', 'v1.2.0', { tamper: true });

    feed('missing-manifest', ['v1.2.0']);
    await release('missing-manifest', 'v1.2.0', {
      mutate: (dir) => fs.rmSync(path.join(dir, 'release-manifest.json')),
    });

    feed('missing-summary', ['v1.2.0']);
    await release('missing-summary', 'v1.2.0', {
      mutate: (dir) => fs.rmSync(path.join(dir, 'release-summary.json')),
    });

    feed('mismatched-digest', ['v1.2.0']);
    await release('mismatched-digest', 'v1.2.0', {
      mutate: (dir) => {
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'release-manifest.json'), 'utf8'));
        const target = manifest.targets.find((entry: any) => entry.asset === selectedTarget().asset);
        target.packageSha256 = '0'.repeat(64);
        fs.writeFileSync(path.join(dir, 'release-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
        const summary = JSON.parse(fs.readFileSync(path.join(dir, 'release-summary.json'), 'utf8'));
        summary.release.manifestSha256 = createHash('sha256')
          .update(fs.readFileSync(path.join(dir, 'release-manifest.json')))
          .digest('hex');
        fs.writeFileSync(path.join(dir, 'release-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
      },
    });

    feed('wrong-platform', ['v1.2.0']);
    await release('wrong-platform', 'v1.2.0', {
      mutate: (dir) => {
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'release-manifest.json'), 'utf8'));
        const target = manifest.targets.find((entry: any) => entry.asset === selectedTarget().asset);
        target.platform = target.platform === 'darwin' ? 'linux' : 'darwin';
        fs.writeFileSync(path.join(dir, 'release-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
        const summary = JSON.parse(fs.readFileSync(path.join(dir, 'release-summary.json'), 'utf8'));
        summary.release.manifestSha256 = createHash('sha256')
          .update(fs.readFileSync(path.join(dir, 'release-manifest.json')))
          .digest('hex');
        fs.writeFileSync(path.join(dir, 'release-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
      },
    });

    feed('duplicate-target', ['v1.2.0']);
    await release('duplicate-target', 'v1.2.0', {
      mutate: (dir) => {
        const manifestPath = path.join(dir, 'release-manifest.json');
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const target = manifest.targets.find((entry: any) => entry.asset === selectedTarget().asset);
        manifest.targets.push({ ...target });
        fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
        const summaryPath = path.join(dir, 'release-summary.json');
        const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
        summary.release.manifestSha256 = createHash('sha256')
          .update(fs.readFileSync(manifestPath))
          .digest('hex');
        fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
      },
    });

    feed('missing-interface-version', ['v1.2.0']);
    await release('missing-interface-version', 'v1.2.0', {
      mutate: (dir) => {
        const manifestPath = path.join(dir, 'release-manifest.json');
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        delete manifest.graph.interfaceVersion;
        fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
        const summaryPath = path.join(dir, 'release-summary.json');
        const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
        summary.release.manifestSha256 = createHash('sha256')
          .update(fs.readFileSync(manifestPath))
          .digest('hex');
        fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
      },
    });

    feed('symlink-escape', ['v1.2.0']);
    await release('symlink-escape', 'v1.2.0', {
      reseal: true,
      mutate: (_dir, workspace) => {
        const target = selectedTarget();
        const pack = fs.mkdtempSync(path.join(workspace, 'symlink-pack-'));
        fs.mkdirSync(path.join(pack, 'graph'));
        fs.mkdirSync(path.join(pack, 'schemas/spec-driven'), { recursive: true });
        fs.writeFileSync(path.join(pack, 'tspec'), '#!/bin/sh\necho 1.2.0\n', { mode: 0o755 });
        fs.writeFileSync(path.join(pack, 'graph/org-task-graph.mjs'), GRAPH_MODULE_CONTENT);
        fs.writeFileSync(path.join(pack, 'graph/interface.json'), GRAPH_INTERFACE_CONTENT);
        fs.writeFileSync(path.join(pack, 'schemas/spec-driven/schema.yaml'), 'id: spec-driven\n');
        fs.writeFileSync(path.join(pack, 'LICENSE'), 'MIT\n');
        fs.symlinkSync('/etc/passwd', path.join(pack, 'schemas/escape'));
        execFileSync('tar', ['-czf', path.join(root, 'symlink-escape', 'releases', 'download', 'v1.2.0', target.archive), '-C', pack, 'tspec', 'graph', 'schemas', 'LICENSE']);
      },
    });

    feed('missing-graph-module', ['v1.2.0']);
    await release('missing-graph-module', 'v1.2.0', {
      reseal: true,
      mutate: (_dir, workspace) => {
        const target = selectedTarget();
        const pack = fs.mkdtempSync(path.join(workspace, 'missing-graph-pack-'));
        fs.mkdirSync(path.join(pack, 'graph'));
        fs.mkdirSync(path.join(pack, 'schemas/spec-driven'), { recursive: true });
        fs.writeFileSync(path.join(pack, 'tspec'), '#!/bin/sh\necho 1.2.0\n', { mode: 0o755 });
        fs.writeFileSync(path.join(pack, 'graph/interface.json'), GRAPH_INTERFACE_CONTENT);
        fs.writeFileSync(path.join(pack, 'schemas/spec-driven/schema.yaml'), 'id: spec-driven\n');
        fs.writeFileSync(path.join(pack, 'LICENSE'), 'MIT\n');
        execFileSync('tar', ['-czf', path.join(root, 'missing-graph-module', 'releases', 'download', 'v1.2.0', target.archive), '-C', pack, 'tspec', 'graph', 'schemas', 'LICENSE']);
      },
    });

    feed('mismatched-graph-interface', ['v1.2.0']);
    await release('mismatched-graph-interface', 'v1.2.0', {
      reseal: true,
      mutate: (_dir, workspace) => {
        const target = selectedTarget();
        const pack = fs.mkdtempSync(path.join(workspace, 'mismatched-graph-pack-'));
        fs.mkdirSync(path.join(pack, 'graph'));
        fs.mkdirSync(path.join(pack, 'schemas/spec-driven'), { recursive: true });
        fs.writeFileSync(path.join(pack, 'tspec'), '#!/bin/sh\necho 1.2.0\n', { mode: 0o755 });
        fs.writeFileSync(path.join(pack, 'graph/org-task-graph.mjs'), GRAPH_MODULE_CONTENT);
        fs.writeFileSync(path.join(pack, 'graph/interface.json'), `${JSON.stringify({
          schemaVersion: 1,
          entry: 'graph/org-task-graph.mjs',
          interfaceVersion: 'org-task-graph-v2',
          formatVersion: 3,
          releaseVersion: '1.2.0',
          nodeRequirement: NODE_REQUIREMENT,
          installEntry: 'graph/org-task-graph.mjs',
          installSchemas: 'schemas',
          installLicense: 'LICENSE',
        }, null, 2)}\n`);
        fs.writeFileSync(path.join(pack, 'schemas/spec-driven/schema.yaml'), 'id: spec-driven\n');
        fs.writeFileSync(path.join(pack, 'LICENSE'), 'MIT\n');
        execFileSync('tar', ['-czf', path.join(root, 'mismatched-graph-interface', 'releases', 'download', 'v1.2.0', target.archive), '-C', pack, 'tspec', 'graph', 'schemas', 'LICENSE']);
      },
    });

    // A complete, checksum-valid archive whose packaged binary reports the
    // wrong version: the installer must reject it after checking the package.
    feed('wrong-package-version', ['v1.2.0']);
    const wrongDir = path.join(root, 'wrong-package-version', 'releases', 'download', 'v1.2.0');
    const wrongWorkspace = fs.mkdtempSync(path.join(root, 'wrong-repack-'));
    fs.mkdirSync(path.join(wrongWorkspace, 'dist-bin/graph'), { recursive: true });
    fs.mkdirSync(path.join(wrongWorkspace, 'schemas/spec-driven/templates'), { recursive: true });
    fs.writeFileSync(path.join(wrongWorkspace, 'LICENSE'), 'MIT\n');
    fs.writeFileSync(path.join(wrongWorkspace, 'schemas/spec-driven/schema.yaml'), 'id: spec-driven\n');
    fs.writeFileSync(path.join(wrongWorkspace, 'schemas/spec-driven/templates/proposal.md'), '# Proposal\n');
    fs.writeFileSync(path.join(wrongWorkspace, 'dist-bin/graph/org-task-graph.mjs'), GRAPH_MODULE_CONTENT);
    fs.writeFileSync(path.join(wrongWorkspace, 'dist-bin/graph/interface.json'), GRAPH_INTERFACE_CONTENT);
    for (const asset of ASSETS) {
      fs.writeFileSync(path.join(wrongWorkspace, `dist-bin/${asset}`), '#!/bin/sh\necho 9.9.9\n', { mode: 0o755 });
    }
    await packageRelease({
      root: wrongWorkspace,
      targets: RELEASE_TARGETS.filter((target) => ASSETS.includes(`tspec-${target.asset}`)),
      version: '1.2.0',
      nodeRequirement: NODE_REQUIREMENT,
      outputDir: wrongDir,
    });
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('installs the latest stable release, ignoring newer prereleases', async () => {
    const result = await install('pinned');
    expect(result.code, result.out).toBe(0);
    expect(result.installed).toContain('echo 1.2.0');
    expect(result.out).not.toContain('beta');
    expect(result.installedGraphModule).toBe(GRAPH_MODULE_CONTENT);
    expect(result.installedGraphInterface).toMatchObject({
      entry: 'graph/org-task-graph.mjs',
      installEntry: 'graph/org-task-graph.mjs',
      installSchemas: 'schemas',
      installLicense: 'LICENSE',
      releaseVersion: '1.2.0',
    });
    expect(result.installedSchemas).toBe(true);
    expect(result.installedManifest).toBe(true);
    expect(result.leftovers.sort()).toEqual(['LICENSE', 'RELEASE-MANIFEST.json', 'graph', 'schemas']);
  });

  it('installs the declared module layout into a path with a space and non-ASCII characters', async () => {
    const rootWithSpaces = fs.mkdtempSync(path.join(root, 'install ü '));
    const bin = path.join(rootWithSpaces, 'bin ü');
    const result = await new Promise<{
      code: number;
      out: string;
      graphModule: boolean;
      graphInterface: boolean;
      schemas: boolean;
      manifest: boolean;
    }>((resolve) => {
      execFile(
        'sh',
        [installer],
        {
          env: {
            PATH: process.env.PATH,
            HOME: rootWithSpaces,
            TSPEC_RELEASES_URL: `${base}/current/releases`,
            TSPEC_DOWNLOAD_URL: `${base}/current/releases/download/v1.2.0`,
            TSPEC_VERSION: '1.2.0',
            TSPEC_INSTALL_DIR: bin,
          },
        },
        (error, stdout, stderr) => {
          resolve({
            code: error ? Number(error.code ?? 1) : 0,
            out: stdout + stderr,
            graphModule: fs.existsSync(path.join(bin, 'graph/org-task-graph.mjs')),
            graphInterface: fs.existsSync(path.join(bin, 'graph/interface.json')),
            schemas: fs.existsSync(path.join(bin, 'schemas/spec-driven/schema.yaml')),
            manifest: fs.existsSync(path.join(bin, 'RELEASE-MANIFEST.json')),
          });
        }
      );
    });
    expect(result.code, result.out).toBe(0);
    expect(result.graphModule).toBe(true);
    expect(result.graphInterface).toBe(true);
    expect(result.schemas).toBe(true);
    expect(result.manifest).toBe(true);
  });

  it('refuses a symlinked managed destination before writing outside the install root', async () => {
    const home = fs.mkdtempSync(path.join(root, 'symlink-destination-'));
    const bin = path.join(home, 'bin');
    const outside = path.join(home, 'outside');
    fs.mkdirSync(bin);
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(bin, 'graph'), 'dir');
    const result = await new Promise<{ code: number; out: string; outsideGraph: string | null }>((resolve) => {
      execFile(
        'sh',
        [installer],
        {
          env: {
            PATH: process.env.PATH,
            HOME: home,
            TSPEC_RELEASES_URL: `${base}/current/releases`,
            TSPEC_DOWNLOAD_URL: `${base}/current/releases/download/v1.2.0`,
            TSPEC_VERSION: '1.2.0',
            TSPEC_INSTALL_DIR: bin,
          },
        },
        (error, stdout, stderr) => {
          const outsideGraph = path.join(outside, 'graph/org-task-graph.mjs');
          resolve({
            code: error ? Number(error.code ?? 1) : 0,
            out: stdout + stderr,
            outsideGraph: fs.existsSync(outsideGraph) ? fs.readFileSync(outsideGraph, 'utf8') : null,
          });
        }
      );
    });
    expect(result.code, result.out).not.toBe(0);
    expect(result.out).toContain('refusing managed destination link');
    expect(result.out).not.toContain('Downloading');
    expect(result.outsideGraph).toBeNull();
  });

  it.each(['1.1.0', 'v1.1.0'])('installs the exact pinned version %s even when newer stable releases exist', async (version) => {
    const result = await install('pinned', { TSPEC_VERSION: version });
    expect(result.code, result.out).toBe(0);
    expect(result.installed).toContain('echo 1.1.0');
    expect(result.out).toContain('Downloading tspec-');
    expect(result.out).toContain('(1.1.0)');
  });

  it('keeps the fixed version requested by Core even when newer stable and prerelease releases exist', async () => {
    const result = await install('current', { TSPEC_VERSION: '1.1.0' });
    expect(result.code, result.out).toBe(0);
    expect(result.installed).toContain('echo 1.1.0');
    expect(result.out).not.toContain('(1.2.0)');
  });

  it('rejects a package whose reported version differs from the selected release and preserves the exact bytes', async () => {
    const result = await install('wrong-package-version', { TSPEC_VERSION: '1.2.0' }, 'existing-tspec');
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.out).toContain('reports version 9.9.9, expected 1.2.0');
  });

  it('allows a loopback asset base only with the exact version named by the fixture', async () => {
    const result = await install('current', {
      TSPEC_VERSION: '1.1.0',
      TSPEC_DOWNLOAD_URL: `${base}/current/releases/download/v1.1.0`,
    });
    expect(result.code, result.out).toBe(0);
    expect(result.installed).toContain('echo 1.1.0');

    const latest = await install('current', {
      TSPEC_DOWNLOAD_URL: `${base}/current/releases/download/v1.1.0`,
    }, 'existing-tspec');
    expect(latest.code).not.toBe(0);
    expect(latest.installed).toBe('existing-tspec');
    expect(latest.out).toContain('loopback fixtures must set TSPEC_VERSION');
  });

  it('installs the latest stable release when no version is given', async () => {
    const result = await install('current');
    expect(result.code, result.out).toBe(0);
    expect(result.installed).toContain('echo 1.2.0');
    expect(result.out).not.toContain('still being prepared');
  });

  it('ignores betas and scoped tags when choosing the latest stable release', async () => {
    const result = await install('noise');
    expect(result.code, result.out).toBe(0);
    expect(result.installed).toContain('echo 1.2.0');
  });

  it('stops when only prereleases are available and preserves the existing install', async () => {
    const result = await install('nothing-stable', {}, 'existing-tspec');
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.out).toContain('found no stable release');
    expect(result.out).not.toMatch(/npm install|@fission-ai\/openspec|OpenSpec/i);
    expect(result.out).not.toContain('Downloading');
  });

  it('stops with an empty release feed and preserves the existing install', async () => {
    const result = await install('empty', {}, 'existing-tspec');
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.out).toContain('found no stable release');
  });

  it('stops when the latest stable release has no standalone files instead of choosing an older version', async () => {
    const result = await install('incomplete-latest', {}, 'existing-tspec');
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.out).toContain('1.2.0');
    expect(result.out).toMatch(/missing from|no standalone files/);
    expect(result.out).not.toContain('Installed tspec');
  });

  it('stops when a pinned version is missing and preserves the existing install', async () => {
    const result = await install('current', { TSPEC_VERSION: '9.9.9' }, 'existing-tspec');
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.out).toContain('9.9.9');
    expect(result.out).toMatch(/missing from|no standalone files/);
  });

  it('refuses a prerelease version pin before downloading anything and preserves the existing install', async () => {
    const result = await install('pinned', { TSPEC_VERSION: '1.3.0-beta.1' }, 'existing-tspec');
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.out).toContain('not a formal release version');
    expect(result.out).not.toContain('Downloading');
  });

  it('rejects a release source that points to another project before downloading anything', async () => {
    const result = await install(
      'current',
      { TSPEC_RELEASES_URL: 'https://github.com/Fission-AI/OpenSpec/releases' },
      'existing-tspec'
    );
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.out).toContain('TSPEC_RELEASES_URL must point to');
    expect(result.out).toContain('https://github.com/gongshangzheng/torcho-spec/releases');
    expect(result.out).not.toContain('Downloading');
  });

  it('refuses a file that does not match SHA256SUMS and preserves the existing install', async () => {
    const result = await install('tampered', {}, 'existing-tspec');
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.out).toContain('checksum mismatch');
  });

  it('refuses a release without a formal manifest before downloading its archive', async () => {
    const result = await install('missing-manifest', {}, 'existing-tspec');
    expect(result.code, result.out).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.binaryExecuted).toBe(false);
    expect(result.out).toContain('release-manifest.json is missing for 1.2.0');
    expect(result.out).not.toContain('Downloading tspec-');
  });

  it('refuses a release without an independent package summary', async () => {
    const result = await install('missing-summary', {}, 'existing-tspec');
    expect(result.code, result.out).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.binaryExecuted).toBe(false);
    expect(result.out).toContain('release-summary.json is missing for 1.2.0');
  });

  it('refuses a manifest digest that differs from SHA256SUMS and preserves the install', async () => {
    const result = await install('mismatched-digest', {}, 'existing-tspec');
    expect(result.code, result.out).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.binaryExecuted).toBe(false);
    expect(result.out).toContain('does not match SHA256SUMS');
  });

  it('refuses a manifest target whose platform differs from the selected host', async () => {
    const result = await install('wrong-platform', {}, 'existing-tspec');
    expect(result.code, result.out).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.binaryExecuted).toBe(false);
    expect(result.out).toContain('does not match its platform, architecture, and libc');
  });

  it('refuses duplicate manifest records for the selected target', async () => {
    const result = await install('duplicate-target', {}, 'existing-tspec');
    expect(result.code, result.out).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.binaryExecuted).toBe(false);
    expect(result.out).toContain('duplicate target records');
  });

  it('refuses a manifest with a missing graph interface version', async () => {
    const result = await install('missing-interface-version', {}, 'existing-tspec');
    expect(result.code, result.out).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.binaryExecuted).toBe(false);
    expect(result.out).toContain('interfaceVersion is missing');
  });

  it('refuses an archive with a symlink escaping the package root and does not execute it', async () => {
    const result = await install('symlink-escape', {}, 'existing-tspec');
    expect(result.code, result.out).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.binaryExecuted).toBe(false);
    expect(result.out).toContain('archive contains a link, which is not allowed');
  });

  it('refuses an archive missing the declared graph module', async () => {
    const result = await install('missing-graph-module', {}, 'existing-tspec');
    expect(result.code, result.out).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.binaryExecuted).toBe(false);
    expect(result.out).toContain('archive is missing required file graph/org-task-graph.mjs');
  });

  it('refuses an archive whose graph interface disagrees with the manifest', async () => {
    const result = await install('mismatched-graph-interface', {}, 'existing-tspec');
    expect(result.code, result.out).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.binaryExecuted).toBe(false);
    expect(result.out).toContain('release graph interface interfaceVersion is org-task-graph-v2');
  });

  it('installs from a real release without Node.js or Python on PATH', async () => {
    const result = await install('current', {
      PATH: '/usr/bin:/bin',
      TSPEC_VERSION: '1.2.0',
    });
    expect(result.code, result.out).toBe(0);
    expect(result.installed).toContain('echo 1.2.0');
    expect(result.binaryExecuted).toBe(true);
    expect(result.out).not.toContain('command not found');
  });

  it.each([
    'http://localhost:80@evil.example/releases',
    'http://localhost@evil.example',
    'https://user@mirror.example.com',
    'http://user:pw@127.0.0.1@evil.example/',
    'http://127.0.0.1.evil.example/',
    'http://localhost.evil.example',
    'http://localhost:80.evil.example/',
    'http://[::1].evil.example/',
    'http://evil.example/?h=localhost',
    'ftp://localhost/',
  ])('refuses %s as a download source, before downloading anything', async (url) => {
    for (const variable of ['TSPEC_RELEASES_URL', 'TSPEC_DOWNLOAD_URL']) {
      const result = await install('current', { [variable]: url }, 'existing-tspec');
      expect(result.code).not.toBe(0);
      expect(result.out).toMatch(/must use https|invalid port/);
      expect(result.out).not.toContain('Downloading');
      expect(result.installed).toBe('existing-tspec');
    }
  });
});

describe('installer sources', () => {
  it('both scripts select formal releases only from this project and never fall back to upstream or npm', () => {
    const sh = fs.readFileSync(installer, 'utf8');
    const ps1 = fs.readFileSync(installerPs1, 'utf8');
    for (const script of [sh, ps1]) {
      expect(script).toContain('https://github.com/gongshangzheng/torcho-spec/releases');
      expect(script).toContain('TSPEC_VERSION');
      expect(script).toContain('TSPEC_RELEASES_URL');
      expect(script).toContain('TSPEC_INSTALL_DIR');
      expect(script).toContain('TSPEC_INSTALL_NAME');
      expect(script).toContain('TSPEC_DOWNLOAD_URL');
      expect(script).toContain('found no stable release');
      expect(script).toContain('not a formal release version');
      expect(script).toContain('tspec install:');
      expect(script).toContain('reports version $installed, expected');
      expect(script).toContain('loopback fixtures must set TSPEC_VERSION');
      expect(script).not.toContain('Fission-AI/OpenSpec');
      expect(script).not.toContain('@fission-ai/openspec');
      expect(script).not.toContain('OPENSPEC_');
      expect(script).not.toContain('openspec install:');
    }
    expect(sh).toContain('tspec-');
    expect(ps1).toContain('tspec-windows-');
    expect(ps1).toContain('Installed tspec');
    expect(ps1).toContain('.tspec-install-');
    expect(ps1).toContain('$version -eq \'latest\'');
    expect(ps1).toContain('reports version $installed');
    expect(ps1).toContain('release-manifest.json');
    expect(ps1).toContain('release-summary.json');
    expect(ps1).toContain('release manifest digest mismatch');
    expect(ps1).toContain('expected exactly one');
    expect(ps1).toContain('ReparsePoint');
    expect(ps1).toContain('$targetAsset = "windows-$arch"');
    expect(ps1).not.toContain('$targetAsset = $asset.Replace(\'.exe\', \'\')');

    const readme = fs.readFileSync(path.resolve('README.md'), 'utf8');
    const installPrompt = fs.readFileSync(path.resolve('install.md'), 'utf8');
    for (const [name, document] of [['README.md', readme], ['install.md', installPrompt]] as const) {
      expect(document, name).not.toContain('raw.githubusercontent.com/gongshangzheng/torcho-spec/main/scripts/binary');
      expect(document, name).toContain('git clone --branch <version>');
      expect(document, name).toContain('TSPEC_VERSION=<version>');
      expect(document, name).toContain("$env:TSPEC_VERSION = '<version>'");
    }
    expect(sh).not.toContain('raw.githubusercontent.com');
    expect(installPrompt).toContain('Do not offer a switch to the standalone install while its trusted installer is unavailable');
  });
});
