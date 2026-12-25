import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { packageRelease, RELEASE_TARGETS, verifyReleasePackages } from '../scripts/binary/release-package.mjs';
import { verifyInstalledModule } from '../scripts/binary/verify-installed-module.mjs';

const execFileAsync = promisify(execFile);

const target = RELEASE_TARGETS[0];
const graphModuleContent = 'export async function loadProjectedOrgTaskGraph() { return {}; }\n';
const graphInterfaceContent = `${JSON.stringify({
  schemaVersion: 1,
  entry: 'graph/org-task-graph.mjs',
  interfaceVersion: 'org-task-graph-v3',
  formatVersion: 3,
  releaseVersion: '1.2.3',
  nodeRequirement: '>=22.20.0',
  installEntry: 'graph/org-task-graph.mjs',
  installSchemas: 'schemas',
  installLicense: 'LICENSE',
}, null, 2)}\n`;

function createReleaseRoot(root: string, graphContent = graphModuleContent): string {
  fs.mkdirSync(path.join(root, 'dist-bin/graph'), { recursive: true });
  fs.mkdirSync(path.join(root, 'schemas/spec-driven/templates'), { recursive: true });
  fs.writeFileSync(path.join(root, 'LICENSE'), 'MIT\n');
  fs.writeFileSync(path.join(root, 'schemas/spec-driven/schema.yaml'), 'id: spec-driven\n');
  fs.writeFileSync(path.join(root, 'schemas/spec-driven/templates/proposal.md'), '# Proposal\n');
  fs.writeFileSync(path.join(root, 'dist-bin/graph/org-task-graph.mjs'), graphContent);
  fs.writeFileSync(path.join(root, 'dist-bin/graph/interface.json'), graphInterfaceContent);
  fs.writeFileSync(path.join(root, `dist-bin/tspec-${target.asset}`), `#!/bin/sh\necho standalone\n`);
  return root;
}

async function runPackage(root: string, graphContent = graphModuleContent) {
  createReleaseRoot(root, graphContent);
  return packageRelease({
    root,
    targets: [target],
    version: '1.2.3',
    nodeRequirement: '>=22.20.0',
    outputDir: path.join(root, 'release'),
  });
}

function releaseFile(root: string, name: string): string {
  return path.join(root, 'release', name);
}

function readReleaseJson(root: string, name: string) {
  return JSON.parse(fs.readFileSync(releaseFile(root, name), 'utf8'));
}

function writeReleaseJson(root: string, name: string, value: unknown) {
  fs.writeFileSync(releaseFile(root, name), `${JSON.stringify(value, null, 2)}\n`);
}

function replaceArchiveWithGraphResource(root: string, graphContent: string) {
  const pack = fs.mkdtempSync(path.join(root, 'repack-'));
  fs.writeFileSync(path.join(pack, 'tspec'), '#!/bin/sh\necho standalone\n');
  fs.mkdirSync(path.join(pack, 'graph'));
  fs.writeFileSync(path.join(pack, 'graph/org-task-graph.mjs'), graphContent);
  fs.writeFileSync(path.join(pack, 'graph/interface.json'), graphInterfaceContent);
  fs.writeFileSync(path.join(pack, 'LICENSE'), 'MIT\n');
  fs.cpSync(path.join(root, 'schemas'), path.join(pack, 'schemas'), { recursive: true });
  execFileSync('tar', ['-czf', releaseFile(root, target.archive), '-C', pack, 'tspec', 'graph', 'schemas', 'LICENSE']);
  fs.rmSync(pack, { recursive: true, force: true });
}

function unpackRelease(root: string, name: string): string {
  const unpacked = path.join(root, `unpacked-${name}`);
  fs.mkdirSync(unpacked);
  execFileSync('tar', ['-xzf', releaseFile(root, target.archive), '-C', unpacked]);
  return unpacked;
}

async function stageArchiveLayout(root: string, name: string): Promise<string> {
  const layout = unpackRelease(root, name);
  fs.copyFileSync(releaseFile(root, 'release-manifest.json'), path.join(layout, 'RELEASE-MANIFEST.json'));
  return layout;
}

describe('release packaging', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-release-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('defines one archive for each unique runtime target', () => {
    expect(RELEASE_TARGETS).toHaveLength(8);
    expect(new Set(RELEASE_TARGETS.map((entry) => entry.asset)).size).toBe(8);
    expect(new Set(RELEASE_TARGETS.map((entry) => entry.archive)).size).toBe(8);
    expect(new Set(RELEASE_TARGETS.map((entry) => JSON.stringify([entry.platform, entry.architecture, entry.libc ?? null]))).size).toBe(8);
  });

  it('packages every declared target with its own archive when all are selected', async () => {
    createReleaseRoot(root);
    for (const entry of RELEASE_TARGETS) {
      if (entry.asset !== target.asset) {
        fs.writeFileSync(path.join(root, `dist-bin/tspec-${entry.asset}${entry.platform === 'windows' ? '.exe' : ''}`), '#!/bin/sh\necho standalone\n');
      }
    }
    const packaged = await packageRelease({
      root,
      targets: RELEASE_TARGETS,
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    });
    expect(packaged.manifest.targets).toHaveLength(8);
    const verification = await verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: RELEASE_TARGETS,
    });
    expect(verification.verifiedTargets).toBe(8);
  });

  it('verifies one named asset while keeping the other manifests and archives intact', async () => {
    createReleaseRoot(root);
    for (const entry of RELEASE_TARGETS) {
      if (entry.asset !== target.asset) {
        fs.writeFileSync(path.join(root, `dist-bin/tspec-${entry.asset}${entry.platform === 'windows' ? '.exe' : ''}`), '#!/usr/bin/env sh\ntrue\n');
      }
    }
    await packageRelease({
      root,
      targets: RELEASE_TARGETS,
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    });
    fs.appendFileSync(releaseFile(root, RELEASE_TARGETS[1].archive), '# changed\n');
    const verification = await verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: RELEASE_TARGETS,
      assets: [target.asset],
    });
    expect(verification.verifiedTargets).toBe(1);
  });

  it('rejects a named asset that the manifest or build matrix does not declare', async () => {
    await runPackage(root);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
      assets: ['linux-x64-typo'],
    })).rejects.toThrow('release targets do not match: manifest is missing linux-x64-typo');
  });

  it('rejects an empty explicit verification set instead of reporting zero targets as success', async () => {
    await runPackage(root);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
      assets: [],
    })).rejects.toThrow('no release assets were selected for verification');
  });

  it('matches the lower-case archive and executable names to each platform', async () => {
    const expected = [
      ['linux-x64', 'linux', 'x64', 'glibc', 'tspec-linux-x64.tar.gz', 'tspec'],
      ['linux-arm64', 'linux', 'arm64', 'glibc', 'tspec-linux-arm64.tar.gz', 'tspec'],
      ['linux-x64-musl', 'linux', 'x64', 'musl', 'tspec-linux-x64-musl.tar.gz', 'tspec'],
      ['linux-arm64-musl', 'linux', 'arm64', 'musl', 'tspec-linux-arm64-musl.tar.gz', 'tspec'],
      ['darwin-x64', 'darwin', 'x64', undefined, 'tspec-darwin-x64.tar.gz', 'tspec'],
      ['darwin-arm64', 'darwin', 'arm64', undefined, 'tspec-darwin-arm64.tar.gz', 'tspec'],
      ['windows-x64', 'windows', 'x64', undefined, 'tspec-windows-x64.zip', 'tspec.exe'],
      ['windows-arm64', 'windows', 'arm64', undefined, 'tspec-windows-arm64.zip', 'tspec.exe'],
    ];
    expect(RELEASE_TARGETS.map((target) => [
      target.asset, target.platform, target.architecture, target.libc, target.archive, target.cliEntry,
    ])).toEqual(expected);
  });

  it('packages the CLI, graph module, interface metadata, and schemas into one verified archive', async () => {
    const packaged = await runPackage(root);
    const verification = await verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    });

    expect(verification.verifiedTargets).toBe(1);
    expect(packaged.manifest.release).toEqual({
      project: 'torcho-spec',
      productName: 'Torcho Spec',
      command: 'tspec',
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
    });
    expect(packaged.manifest.graph).toEqual({
      entry: 'graph/org-task-graph.mjs',
      interfaceEntry: 'graph/interface.json',
      interfaceVersion: 'org-task-graph-v3',
      formatVersion: 3,
      installEntry: 'graph/org-task-graph.mjs',
      installSchemas: 'schemas',
      installLicense: 'LICENSE',
    });
    expect(packaged.manifest.targets).toEqual([{
      asset: 'linux-x64',
      platform: 'linux',
      architecture: 'x64',
      libc: 'glibc',
      archive: 'tspec-linux-x64.tar.gz',
      cliEntry: 'tspec',
      graphModule: 'graph/org-task-graph.mjs',
      graphInterface: 'graph/interface.json',
      installedModule: 'graph/org-task-graph.mjs',
      installedSchemas: 'schemas',
      installedLicense: 'LICENSE',
      packageSha256: packaged.manifest.targets[0].packageSha256,
      releaseVersion: '1.2.3',
      nodeRequirement: '>=22.20.0',
      interfaceVersion: 'org-task-graph-v3',
      formatVersion: 3,
    }]);

    const unpacked = path.join(root, 'unpacked');
    fs.mkdirSync(unpacked);
    await execFileAsync('tar', ['-xzf', path.join(root, 'release', target.archive), '-C', unpacked]);
    expect(fs.readFileSync(path.join(unpacked, 'tspec'), 'utf8')).toContain('echo standalone');
    expect(fs.readFileSync(path.join(unpacked, 'graph/org-task-graph.mjs'), 'utf8')).toBe(graphModuleContent);
    expect(JSON.parse(fs.readFileSync(path.join(unpacked, 'graph/interface.json'), 'utf8'))).toEqual({
      schemaVersion: 1,
      entry: 'graph/org-task-graph.mjs',
      interfaceVersion: 'org-task-graph-v3',
      formatVersion: 3,
      releaseVersion: '1.2.3',
      nodeRequirement: '>=22.20.0',
      installEntry: 'graph/org-task-graph.mjs',
      installSchemas: 'schemas',
      installLicense: 'LICENSE',
    });
    expect(fs.readFileSync(path.join(unpacked, 'schemas/spec-driven/schema.yaml'), 'utf8')).toContain('spec-driven');
    expect(fs.readFileSync(path.join(unpacked, 'schemas/spec-driven/templates/proposal.md'), 'utf8')).toContain('# Proposal');
    expect(fs.readFileSync(path.join(unpacked, 'LICENSE'), 'utf8')).toBe('MIT\n');

    const summary = JSON.parse(fs.readFileSync(path.join(root, 'release/release-summary.json'), 'utf8'));
    expect(summary.targets).toEqual([{
      asset: target.asset,
      archive: target.archive,
      packageSha256: packaged.manifest.targets[0].packageSha256,
    }]);
  });

  it('changes the package digest when a packaged graph resource changes', async () => {
    const first = await runPackage(root);
    const changed = await runPackage(root, `${graphModuleContent}export const releaseSource = 'changed';\n`);
    expect(changed.manifest.targets[0].packageSha256).not.toBe(first.manifest.targets[0].packageSha256);
  });

  it('verifies the staged archive layout used by CI', async () => {
    await runPackage(root);
    const layout = await stageArchiveLayout(root, 'ci-layout');
    const verified = await verifyInstalledModule({
      installDir: layout,
      cliEntry: 'tspec',
      version: '1.2.3',
      manifestPath: path.join(layout, 'RELEASE-MANIFEST.json'),
      asset: target.asset,
    });
    expect(verified.graphModulePath).toBe(path.join(layout, 'graph/org-task-graph.mjs'));
    expect(verified.graphInterface.installEntry).toBe('graph/org-task-graph.mjs');
  });

  it('rejects an installed module with an interface that disagrees with the manifest without fallback', async () => {
    await runPackage(root);
    const unpacked = unpackRelease(root, 'interface-mismatch');
    fs.copyFileSync(releaseFile(root, 'release-manifest.json'), path.join(unpacked, 'RELEASE-MANIFEST.json'));
    const interfacePath = path.join(unpacked, 'graph/interface.json');
    const value = JSON.parse(fs.readFileSync(interfacePath, 'utf8'));
    value.interfaceVersion = 'org-task-graph-v2';
    fs.writeFileSync(interfacePath, `${JSON.stringify(value, null, 2)}\n`);
    await expect(verifyInstalledModule({
      installDir: unpacked,
      cliEntry: 'tspec',
      version: '1.2.3',
      manifestPath: releaseFile(root, 'release-manifest.json'),
      asset: target.asset,
    })).rejects.toThrow('interfaceVersion is org-task-graph-v3, expected org-task-graph-v2');
  });

  it('rejects missing schemas, a case-mismatched module, and an absent installed manifest', async () => {
    for (const [label, mutate, message] of [
      ['schemas', (dir: string) => fs.rmSync(path.join(dir, 'schemas'), { recursive: true }), 'schemas is missing exact name schemas'],
      ['case', (dir: string) => {
        fs.renameSync(path.join(dir, 'graph/org-task-graph.mjs'), path.join(dir, 'graph/ORG-TASK-GRAPH.mjs'));
      }, 'graph/org-task-graph.mjs is missing exact name org-task-graph.mjs'],
      ['manifest', (dir: string) => fs.rmSync(path.join(dir, 'RELEASE-MANIFEST.json')), 'RELEASE-MANIFEST.json is missing'],
    ] as const) {
      await runPackage(root);
      const unpacked = unpackRelease(root, label);
      fs.copyFileSync(releaseFile(root, 'release-manifest.json'), path.join(unpacked, 'RELEASE-MANIFEST.json'));
      mutate(unpacked);
      await expect(verifyInstalledModule({
        installDir: unpacked,
        cliEntry: 'tspec',
        version: '1.2.3',
        manifestPath: releaseFile(root, 'release-manifest.json'),
        asset: target.asset,
      })).rejects.toThrow(message);
      fs.rmSync(root, { recursive: true, force: true });
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-release-'));
    }
  });

  it('recomputes the digest of the assembled archive independently of the manifest record', async () => {
    const packaged = await runPackage(root);
    const bytes = fs.readFileSync(releaseFile(root, target.archive));
    expect(packaged.manifest.targets[0].packageSha256).toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('changes the package digest when only the packaged graph resource changes', async () => {
    await runPackage(root);
    replaceArchiveWithGraphResource(root, `${graphModuleContent}export const graphRepack = 'changed';\n`);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('package digest mismatch');
  });

  it('rejects a package that no longer matches its manifest and checksums', async () => {
    await runPackage(root);
    fs.appendFileSync(path.join(root, 'release', target.archive), 'changed bytes\n');
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('package digest mismatch');
  });

  it('rejects duplicate runtime targets before packaging', async () => {
    await expect(packageRelease({
      root,
      targets: [target, { ...target, asset: 'linux-x64-duplicate', archive: 'tspec-duplicate.tar.gz' }],
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    })).rejects.toThrow('duplicate runtime target linux-x64');
  });

  it('rejects duplicate manifest records at verification without a stable copy', async () => {
    await runPackage(root);
    const manifest = readReleaseJson(root, 'release-manifest.json');
    manifest.targets.push({ ...manifest.targets[0], asset: 'linux-x64-copy', archive: 'tspec-linux-x64-copy.tar.gz' });
    writeReleaseJson(root, 'release-manifest.json', manifest);
    const summary = readReleaseJson(root, 'release-summary.json');
    summary.release.manifestSha256 = createHash('sha256').update(fs.readFileSync(releaseFile(root, 'release-manifest.json'))).digest('hex');
    writeReleaseJson(root, 'release-summary.json', summary);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('duplicate runtime target linux-x64');
  });

  it('rejects a manifest target whose platform, architecture, or libc differs from the build target', async () => {
    for (const [field, change] of [
      ['platform', (manifest: any) => { manifest.targets[0].platform = 'windows'; delete manifest.targets[0].libc; }],
      ['architecture', (manifest: any) => { manifest.targets[0].architecture = 'arm64'; }],
      ['libc', (manifest: any) => { manifest.targets[0].libc = 'musl'; }],
    ] as const) {
      await runPackage(root);
      const manifest = readReleaseJson(root, 'release-manifest.json');
      change(manifest);
      writeReleaseJson(root, 'release-manifest.json', manifest);
      const summary = readReleaseJson(root, 'release-summary.json');
      summary.release.manifestSha256 = createHash('sha256').update(fs.readFileSync(releaseFile(root, 'release-manifest.json'))).digest('hex');
      writeReleaseJson(root, 'release-summary.json', summary);
      await expect(verifyReleasePackages({
        root,
        outputDir: path.join(root, 'release'),
        expectedTargets: [target],
      })).rejects.toThrow(`release target contract mismatch for ${target.asset}: ${field} is`);
      fs.rmSync(root, { recursive: true, force: true });
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-release-'));
    }
  });

  it('rejects a target record that disagrees with the release version, module entry, interface, or runtime requirement', async () => {
    for (const [field, value, message] of [
      ['releaseVersion', '9.9.9', 'releaseVersion is "9.9.9", expected 1.2.3'],
      ['nodeRequirement', '>=24.0.0', 'nodeRequirement is ">=24.0.0", expected >=22.20.0'],
      ['graphModule', 'graph/other.mjs', 'graphModule is "graph/other.mjs", expected graph/org-task-graph.mjs'],
      ['graphInterface', 'graph/other.json', 'graphInterface is "graph/other.json", expected graph/interface.json'],
      ['installedModule', 'graph/other.mjs', 'installedModule is "graph/other.mjs", expected graph/org-task-graph.mjs'],
      ['installedSchemas', 'resources', 'installedSchemas is "resources", expected schemas'],
      ['installedLicense', 'NOTICE', 'installedLicense is "NOTICE", expected LICENSE'],
      ['interfaceVersion', 'org-task-graph-v2', 'interfaceVersion is "org-task-graph-v2", expected org-task-graph-v3'],
      ['formatVersion', 2, 'formatVersion is 2, expected 3'],
    ] as const) {
      await runPackage(root);
      const manifest = readReleaseJson(root, 'release-manifest.json');
      manifest.targets[0][field] = value;
      writeReleaseJson(root, 'release-manifest.json', manifest);
      const summary = readReleaseJson(root, 'release-summary.json');
      summary.release.manifestSha256 = createHash('sha256').update(fs.readFileSync(releaseFile(root, 'release-manifest.json'))).digest('hex');
      writeReleaseJson(root, 'release-summary.json', summary);
      await expect(verifyReleasePackages({
        root,
        outputDir: path.join(root, 'release'),
        expectedTargets: [target],
      })).rejects.toThrow(message);
      fs.rmSync(root, { recursive: true, force: true });
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-release-'));
    }
  });

  it('rejects a non-Linux target that declares a Linux libc', async () => {
    createReleaseRoot(root);
    fs.writeFileSync(path.join(root, 'dist-bin/tspec-darwin-arm64'), '#!/bin/sh\necho standalone\n');
    await expect(packageRelease({
      root,
      targets: [{ ...RELEASE_TARGETS[5], libc: 'glibc' }],
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    })).rejects.toThrow('declares libc "glibc" on darwin');
  });

  it('rejects a Linux target without a supported libc', async () => {
    createReleaseRoot(root);
    await expect(packageRelease({
      root,
      targets: [{ ...target, libc: undefined }],
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    })).rejects.toThrow('has invalid libc');
  });

  it('rejects a missing manifest, summary, checksums, or archive with a named diagnostic', async () => {
    for (const [name, message] of [
      ['release-manifest.json', 'release-manifest.json is missing'],
      ['release-summary.json', 'release-summary.json is missing'],
      ['SHA256SUMS', 'SHA256SUMS is missing'],
      [target.archive, `release archive ${target.archive} is missing`],
    ] as const) {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-release-'));
      await runPackage(root);
      fs.rmSync(releaseFile(root, name));
      await expect(verifyReleasePackages({
        root,
        outputDir: path.join(root, 'release'),
        expectedTargets: [target],
      })).rejects.toThrow(message);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a checksum list that omits or duplicates a target', async () => {
    await runPackage(root);
    const packaged = readReleaseJson(root, 'release-manifest.json');
    const digest = packaged.targets[0].packageSha256;
    fs.writeFileSync(releaseFile(root, 'SHA256SUMS'), '');
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('SHA256SUMS is empty');
    fs.writeFileSync(releaseFile(root, 'SHA256SUMS'), `${digest}  ${target.archive}\n${digest}  ${target.archive}\n`);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow(`duplicate SHA256SUMS entry: ${target.archive}`);
    fs.writeFileSync(releaseFile(root, 'SHA256SUMS'), `${digest}  tspec-linux-x64-copy.tar.gz\n`);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('SHA256SUMS targets do not match manifest');
  });

  it('rejects a summary that omits a target or changes its digest', async () => {
    await runPackage(root);
    const summary = readReleaseJson(root, 'release-summary.json');
    summary.targets = [];
    writeReleaseJson(root, 'release-summary.json', summary);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('release summary targets are missing');
    writeReleaseJson(root, 'release-summary.json', {
      ...summary,
      targets: [{ asset: target.asset, archive: target.archive, packageSha256: '0'.repeat(64) }],
    });
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow(`release summary mismatch for ${target.asset}`);
  });

  it('rejects a manifest with an unexpected project, version, or graph interface', async () => {
    for (const [change, message] of [
      [(manifest: any) => { manifest.release.project = 'other-project'; }, 'expected torcho-spec'],
      [(manifest: any) => { manifest.release.productName = 'Other'; }, 'expected Torcho Spec'],
      [(manifest: any) => { manifest.release.command = 'other'; }, 'expected tspec'],
      [(manifest: any) => { manifest.release.version = ''; }, 'release manifest version is missing'],
      [(manifest: any) => { manifest.graph.entry = 'graph/other.mjs'; }, 'expected graph/org-task-graph.mjs'],
      [(manifest: any) => { manifest.graph.interfaceEntry = ''; }, 'expected graph/interface.json'],
      [(manifest: any) => { manifest.graph.installEntry = 'graph/other.mjs'; }, 'expected graph/org-task-graph.mjs'],
      [(manifest: any) => { manifest.graph.installSchemas = 'resources'; }, 'expected schemas'],
      [(manifest: any) => { manifest.graph.installLicense = 'NOTICE'; }, 'expected LICENSE'],
      [(manifest: any) => { manifest.graph.formatVersion = '3'; }, 'formatVersion is missing'],
    ] as const) {
      await runPackage(root);
      const manifest = readReleaseJson(root, 'release-manifest.json');
      change(manifest);
      writeReleaseJson(root, 'release-manifest.json', manifest);
      await expect(verifyReleasePackages({
        root,
        outputDir: path.join(root, 'release'),
        expectedTargets: [target],
      })).rejects.toThrow(message);
      fs.rmSync(root, { recursive: true, force: true });
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-release-'));
    }
  });

  it('rejects a manifest edited after the summary was written', async () => {
    await runPackage(root);
    const manifest = readReleaseJson(root, 'release-manifest.json');
    manifest.targets[0].packageSha256 = '0'.repeat(64);
    writeReleaseJson(root, 'release-manifest.json', manifest);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('release manifest digest mismatch');
  });

  it('rejects an unknown manifest schema version without reading older fields', async () => {
    await runPackage(root);
    const manifest = readReleaseJson(root, 'release-manifest.json');
    manifest.schemaVersion = 2;
    writeReleaseJson(root, 'release-manifest.json', manifest);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('unsupported release manifest schemaVersion 2');
  });

  it('rejects duplicate assets and archives before packaging', async () => {
    createReleaseRoot(root);
    await expect(packageRelease({
      root,
      targets: [target, { ...target, asset: 'linux-x64', archive: 'tspec-other.tar.gz', libc: 'musl' }],
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    })).rejects.toThrow('duplicate release asset "linux-x64"');
    await expect(packageRelease({
      root,
      targets: [target, { ...target, asset: 'linux-other', archive: target.archive, libc: 'musl' }],
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    })).rejects.toThrow(`duplicate release archive "${target.archive}"`);
  });

  it('fails when a selected CLI binary is missing', async () => {
    createReleaseRoot(root);
    await expect(packageRelease({
      root,
      targets: [{ ...target, asset: 'darwin-arm64', archive: 'tspec-darwin-arm64.tar.gz' }],
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    })).rejects.toThrow('missing CLI binary');
  });

  it('rejects interface.json missing interfaceVersion or formatVersion without fallback', async () => {
    for (const [label, metadata, expectedField] of [
      ['interfaceVersion', { schemaVersion: 1, formatVersion: 3 }, 'interfaceVersion'],
      ['formatVersion', { schemaVersion: 1, interfaceVersion: 'org-task-graph-v3' }, 'formatVersion'],
    ] as const) {
      const caseRoot = path.join(root, `missing-${label}`);
      createReleaseRoot(caseRoot);
      fs.writeFileSync(
        path.join(caseRoot, 'dist-bin/graph/interface.json'),
        `${JSON.stringify(metadata, null, 2)}\n`
      );
      await expect(packageRelease({
        root: caseRoot,
        targets: [target],
        version: '1.2.3',
        nodeRequirement: '>=22.20.0',
        outputDir: path.join(caseRoot, 'release'),
        ...({ graphInterfaceVersion: 'org-task-graph-v3', graphFormatVersion: 3 } as Record<string, unknown>),
      })).rejects.toThrow(`graph interface metadata is incomplete (missing ${expectedField})`);
    }
  });
});
