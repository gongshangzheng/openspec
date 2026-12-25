import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { packageRelease, RELEASE_TARGETS, verifyReleasePackages } from '../scripts/binary/release-package.mjs';

const execFileAsync = promisify(execFile);

const target = RELEASE_TARGETS[0];
const graphModuleContent = 'export const ORG_TASK_GRAPH_FORMAT_VERSION = 3;\n';
const graphInterfaceContent = `${JSON.stringify({ schemaVersion: 1, interfaceVersion: 'org-task-graph-v3', formatVersion: 3 }, null, 2)}\n`;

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
    });
    expect(packaged.manifest.targets).toEqual([{
      asset: 'linux-x64',
      platform: 'linux',
      architecture: 'x64',
      libc: 'glibc',
      archive: 'tspec-linux-x64.tar.gz',
      cliEntry: 'tspec',
      packageSha256: packaged.manifest.targets[0].packageSha256,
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
