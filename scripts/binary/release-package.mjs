import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const RELEASE_TARGETS = Object.freeze([
  Object.freeze({ asset: 'linux-x64', bunTarget: 'bun-linux-x64-baseline', platform: 'linux', architecture: 'x64', libc: 'glibc', archive: 'tspec-linux-x64.tar.gz', cliEntry: 'tspec' }),
  Object.freeze({ asset: 'linux-arm64', bunTarget: 'bun-linux-arm64', platform: 'linux', architecture: 'arm64', libc: 'glibc', archive: 'tspec-linux-arm64.tar.gz', cliEntry: 'tspec' }),
  Object.freeze({ asset: 'linux-x64-musl', bunTarget: 'bun-linux-x64-musl-baseline', platform: 'linux', architecture: 'x64', libc: 'musl', archive: 'tspec-linux-x64-musl.tar.gz', cliEntry: 'tspec' }),
  Object.freeze({ asset: 'linux-arm64-musl', bunTarget: 'bun-linux-arm64-musl', platform: 'linux', architecture: 'arm64', libc: 'musl', archive: 'tspec-linux-arm64-musl.tar.gz', cliEntry: 'tspec' }),
  Object.freeze({ asset: 'darwin-x64', bunTarget: 'bun-darwin-x64-baseline', platform: 'darwin', architecture: 'x64', archive: 'tspec-darwin-x64.tar.gz', cliEntry: 'tspec' }),
  Object.freeze({ asset: 'darwin-arm64', bunTarget: 'bun-darwin-arm64', platform: 'darwin', architecture: 'arm64', archive: 'tspec-darwin-arm64.tar.gz', cliEntry: 'tspec' }),
  Object.freeze({ asset: 'windows-x64', bunTarget: 'bun-windows-x64-baseline', platform: 'windows', architecture: 'x64', archive: 'tspec-windows-x64.zip', cliEntry: 'tspec.exe' }),
  Object.freeze({ asset: 'windows-arm64', bunTarget: 'bun-windows-arm64', platform: 'windows', architecture: 'arm64', archive: 'tspec-windows-arm64.zip', cliEntry: 'tspec.exe' }),
]);

export const GRAPH_MODULE_ENTRY = 'graph/org-task-graph.mjs';
export const GRAPH_INTERFACE_ENTRY = 'graph/interface.json';

function assertTargetsUnique(targets) {
  const assets = new Set();
  const archives = new Set();
  const runtimeTargets = new Set();
  for (const target of targets) {
    if (assets.has(target.asset)) throw new Error(`duplicate release asset "${target.asset}"`);
    if (archives.has(target.archive)) throw new Error(`duplicate release archive "${target.archive}"`);
    const runtimeKey = JSON.stringify([target.platform, target.architecture, target.libc ?? null]);
    if (runtimeTargets.has(runtimeKey)) {
      throw new Error(`duplicate runtime target ${target.platform}-${target.architecture}${target.libc ? `-${target.libc}` : ''}`);
    }
    assets.add(target.asset);
    archives.add(target.archive);
    runtimeTargets.add(runtimeKey);
  }
}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function writeFile(outputPath, content) {
  fs.writeFileSync(outputPath, content, { encoding: 'utf8', mode: 0o644 });
}

function readGraphInterface(root, graphModule) {
  const interfacePath = path.join(path.dirname(graphModule), 'interface.json');
  const raw = fs.readFileSync(interfacePath, 'utf8');
  const value = JSON.parse(raw);
  const missing = [];
  if (typeof value.interfaceVersion !== 'string' || value.interfaceVersion.length === 0) missing.push('interfaceVersion');
  if (!Number.isInteger(value.formatVersion)) missing.push('formatVersion');
  if (missing.length > 0) {
    throw new Error(
      `graph interface metadata is incomplete (missing ${missing.join(', ')}): ${toPosix(path.relative(root, interfacePath))}`
    );
  }
  return { interfaceVersion: value.interfaceVersion, formatVersion: value.formatVersion };
}

function assertPackageInputs(root, binaryDir, graphModule, schemasDir) {
  for (const input of [
    ['graph module', graphModule],
    ['schemas directory', schemasDir],
  ]) {
    if (!fs.existsSync(input[1])) {
      throw new Error(`${input[0]} does not exist: ${toPosix(path.relative(root, input[1]))}`);
    }
  }
  if (!fs.statSync(schemasDir).isDirectory()) {
    throw new Error(`schemas path is not a directory: ${toPosix(path.relative(root, schemasDir))}`);
  }
  return { binaryDir, graphModule, schemasDir };
}

async function createArchive(target, stageDir, archivePath) {
  const names = [target.cliEntry, 'graph', 'schemas', 'LICENSE'];
  if (target.platform === 'windows') {
    await execFileAsync('zip', ['-q', '-r', archivePath, ...names], { cwd: stageDir });
    return;
  }
  await execFileAsync('tar', ['-czf', archivePath, '-C', stageDir, ...names]);
}

function parseChecksums(content) {
  return new Map(
    content
      .trim()
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => {
        const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
        if (!match) throw new Error(`invalid SHA256SUMS line: ${line}`);
        return [match[2], match[1]];
      })
  );
}

export async function packageRelease({
  root,
  targets = RELEASE_TARGETS,
  binaryDir = path.join(root, 'dist-bin'),
  graphModule = path.join(root, 'dist-bin', 'graph', 'org-task-graph.mjs'),
  schemasDir = path.join(root, 'schemas'),
  version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
  nodeRequirement = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).engines.node,
  outputDir = path.join(root, 'dist-bin', 'release'),
} = {}) {
  assertTargetsUnique(targets);
  assertPackageInputs(root, binaryDir, graphModule, schemasDir);
  const graph = readGraphInterface(root, graphModule);
  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.mkdirSync(outputDir, { recursive: true });

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-release-'));
  const archivePaths = [];
  const targetRecords = [];
  try {
    for (const target of targets) {
      const binaryPath = path.join(binaryDir, `tspec-${target.asset}${target.asset.startsWith('windows') ? '.exe' : ''}`);
      if (!fs.existsSync(binaryPath)) {
        throw new Error(`missing CLI binary for ${target.asset}: ${toPosix(path.relative(root, binaryPath))}`);
      }

      fs.rmSync(stageDir, { recursive: true, force: true });
      fs.mkdirSync(path.join(stageDir, 'graph'), { recursive: true });
      fs.cpSync(schemasDir, path.join(stageDir, 'schemas'), { recursive: true });
      fs.copyFileSync(path.join(root, 'LICENSE'), path.join(stageDir, 'LICENSE'));
      fs.copyFileSync(graphModule, path.join(stageDir, GRAPH_MODULE_ENTRY));
      fs.copyFileSync(binaryPath, path.join(stageDir, target.cliEntry));
      if (target.platform !== 'windows') fs.chmodSync(path.join(stageDir, target.cliEntry), 0o755);

      const interfaceBytes = Buffer.from(`${JSON.stringify({
        schemaVersion: 1,
        entry: GRAPH_MODULE_ENTRY,
        interfaceVersion: graph.interfaceVersion,
        formatVersion: graph.formatVersion,
        releaseVersion: version,
        nodeRequirement,
      }, null, 2)}\n`, 'utf8');
      fs.writeFileSync(path.join(stageDir, GRAPH_INTERFACE_ENTRY), interfaceBytes, { mode: 0o644 });

      const archivePath = path.join(outputDir, target.archive);
      await createArchive(target, stageDir, archivePath);
      const packageSha256 = sha256(fs.readFileSync(archivePath));
      archivePaths.push(archivePath);
      targetRecords.push({
        asset: target.asset,
        platform: target.platform,
        architecture: target.architecture,
        ...(target.libc ? { libc: target.libc } : {}),
        archive: target.archive,
        cliEntry: target.cliEntry,
        packageSha256,
      });
    }
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  const manifest = {
    schemaVersion: 1,
    release: {
      project: 'torcho-spec',
      productName: 'Torcho Spec',
      command: 'tspec',
      version,
      nodeRequirement,
    },
    graph: {
      entry: GRAPH_MODULE_ENTRY,
      interfaceEntry: GRAPH_INTERFACE_ENTRY,
      interfaceVersion: graph.interfaceVersion,
      formatVersion: graph.formatVersion,
    },
    targets: targetRecords,
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  writeFile(path.join(outputDir, 'release-manifest.json'), manifestBytes);

  const checksums = targetRecords.map((target) => `${target.packageSha256}  ${target.archive}`).join('\n');
  writeFile(path.join(outputDir, 'SHA256SUMS'), `${checksums}\n`);

  const summary = {
    schemaVersion: 1,
    release: {
      project: manifest.release.project,
      version,
      manifestSha256: sha256(manifestBytes),
    },
    targets: targetRecords.map(({ asset, archive, packageSha256 }) => ({ asset, archive, packageSha256 })),
  };
  writeFile(path.join(outputDir, 'release-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);

  return { manifest, summary, archivePaths };
}

export async function verifyReleasePackages({
  root,
  outputDir = path.join(root, 'dist-bin', 'release'),
  expectedTargets = RELEASE_TARGETS,
} = {}) {
  assertTargetsUnique(expectedTargets);
  const manifest = JSON.parse(fs.readFileSync(path.join(outputDir, 'release-manifest.json'), 'utf8'));
  const summary = JSON.parse(fs.readFileSync(path.join(outputDir, 'release-summary.json'), 'utf8'));
  const checksums = parseChecksums(fs.readFileSync(path.join(outputDir, 'SHA256SUMS'), 'utf8'));

  const expectedAssets = expectedTargets.map((target) => target.asset).sort();
  const actualAssets = manifest.targets.map((target) => target.asset).sort();
  if (expectedAssets.join(',') !== actualAssets.join(',')) {
    throw new Error(`release targets do not match: expected ${expectedAssets.join(', ')}, found ${actualAssets.join(', ')}`);
  }
  assertTargetsUnique(manifest.targets);
  if (summary.release.manifestSha256 !== sha256(fs.readFileSync(path.join(outputDir, 'release-manifest.json')))) {
    throw new Error('release manifest digest mismatch');
  }

  for (const target of manifest.targets) {
    const expected = expectedTargets.find((candidate) => candidate.asset === target.asset);
    const archivePath = path.join(outputDir, target.archive);
    const actualDigest = sha256(fs.readFileSync(archivePath));
    if (target.packageSha256 !== actualDigest) {
      throw new Error(`package digest mismatch for ${target.asset}: expected ${target.packageSha256}, found ${actualDigest}`);
    }
    if (checksums.get(target.archive) !== actualDigest) {
      throw new Error(`SHA256SUMS mismatch for ${target.archive}`);
    }
    if (summary.targets.find((entry) => entry.asset === target.asset)?.packageSha256 !== actualDigest) {
      throw new Error(`release summary mismatch for ${target.asset}`);
    }
    if (target.archive !== expected.archive || target.cliEntry !== expected.cliEntry) {
      throw new Error(`release target contract mismatch for ${target.asset}`);
    }
  }

  return { manifest, summary, verifiedTargets: manifest.targets.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

function main() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(scriptDir, '../..');
  const all = process.argv.includes('--all');
  const selected = all
    ? RELEASE_TARGETS
    : RELEASE_TARGETS.filter((target) => target.asset === `${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`);
  if (selected.length !== 1) {
    console.error(`No release target for ${process.platform}-${process.arch}. Use --all or build the release from its platform job.`);
    process.exit(1);
  }
  return packageRelease({ root, targets: selected }).then(async (result) => {
    const verification = await verifyReleasePackages({ root, expectedTargets: selected });
    console.log(`Packaged and verified ${verification.verifiedTargets} release target in ${path.relative(root, path.join(root, 'dist-bin/release'))}`);
    for (const archivePath of result.archivePaths) console.log(path.relative(root, archivePath));
  });
}
