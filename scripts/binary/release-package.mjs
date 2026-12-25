import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const SCHEMA_VERSION = 1;
const RELEASE_PROJECT = 'torcho-spec';
const PRODUCT_NAME = 'Torcho Spec';
const COMMAND = 'tspec';
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const PLATFORM_NAMES = new Set(['linux', 'darwin', 'windows']);
const ARCHITECTURE_NAMES = new Set(['x64', 'arm64']);
const LINUX_LIBC_NAMES = new Set(['glibc', 'musl']);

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
export const INSTALLED_MODULE_ENTRY = 'graph/org-task-graph.mjs';
export const INSTALLED_SCHEMAS_ENTRY = 'schemas';
export const INSTALLED_LICENSE_ENTRY = 'LICENSE';

function assertTargetsUnique(targets) {
  if (!Array.isArray(targets) || targets.length === 0) throw new Error('release targets are missing');
  const assets = new Set();
  const archives = new Set();
  const runtimeTargets = new Set();
  for (const target of targets) {
    if (target === null || typeof target !== 'object' || Array.isArray(target)) {
      throw new Error('release target is not an object');
    }
    for (const field of ['asset', 'platform', 'architecture', 'archive', 'cliEntry']) {
      assertString(target[field], `release target ${field}`);
    }
    if (!PLATFORM_NAMES.has(target.platform)) throw new Error(`unsupported release platform "${target.platform}"`);
    if (!ARCHITECTURE_NAMES.has(target.architecture)) {
      throw new Error(`unsupported release architecture "${target.architecture}"`);
    }
    if (target.platform === 'linux') {
      if (!LINUX_LIBC_NAMES.has(target.libc)) {
        throw new Error(`release target ${target.asset} has invalid libc "${target.libc ?? ''}"`);
      }
    } else if (target.libc !== undefined) {
      throw new Error(`release target ${target.asset} declares libc "${target.libc}" on ${target.platform}`);
    }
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

function assertString(value, label) {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} is missing`);
}

function assertSha256(value, label) {
  assertString(value, label);
  if (!SHA256_PATTERN.test(value)) throw new Error(`${label} is not a SHA-256 digest`);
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

function readJsonFile(filePath, label) {
  let bytes;
  try {
    bytes = fs.readFileSync(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`${label} is missing`);
    throw error;
  }
  try {
    return { value: JSON.parse(bytes.toString('utf8')), bytes };
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error.message}`);
  }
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

function assertPackageInputs(root, binaryDir, graphModule, schemasDir, licensePath) {
  if (!fs.existsSync(binaryDir) || !fs.statSync(binaryDir).isDirectory()) {
    throw new Error(`binary directory does not exist: ${toPosix(path.relative(root, binaryDir))}`);
  }
  for (const input of [
    ['graph module', graphModule],
    ['schemas directory', schemasDir],
    ['LICENSE', licensePath],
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
  const checksums = new Map();
  const lines = content.split('\n').filter((line) => line.length > 0);
  if (lines.length === 0) throw new Error('SHA256SUMS is empty');
  for (const line of lines) {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
    if (!match) throw new Error(`invalid SHA256SUMS line: ${line}`);
    const [, digest, file] = match;
    if (checksums.has(file)) throw new Error(`duplicate SHA256SUMS entry: ${file}`);
    checksums.set(file, digest);
  }
  return checksums;
}

function assertManifest(manifest) {
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('release manifest is not an object');
  }
  if (manifest.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`unsupported release manifest schemaVersion ${manifest.schemaVersion}`);
  }
  if (manifest.release === null || typeof manifest.release !== 'object') {
    throw new Error('release manifest release metadata is missing');
  }
  const { release, graph } = manifest;
  if (release.project !== RELEASE_PROJECT) {
    throw new Error(`release manifest project is "${release.project}", expected ${RELEASE_PROJECT}`);
  }
  if (release.productName !== PRODUCT_NAME) {
    throw new Error(`release manifest productName is "${release.productName}", expected ${PRODUCT_NAME}`);
  }
  if (release.command !== COMMAND) {
    throw new Error(`release manifest command is "${release.command}", expected ${COMMAND}`);
  }
  assertString(release.version, 'release manifest version');
  assertString(release.nodeRequirement, 'release manifest nodeRequirement');
  if (graph === null || typeof graph !== 'object') throw new Error('release manifest graph metadata is missing');
  if (graph.entry !== GRAPH_MODULE_ENTRY) {
    throw new Error(`release manifest graph entry is "${graph.entry}", expected ${GRAPH_MODULE_ENTRY}`);
  }
  if (graph.interfaceEntry !== GRAPH_INTERFACE_ENTRY) {
    throw new Error(`release manifest graph interfaceEntry is "${graph.interfaceEntry}", expected ${GRAPH_INTERFACE_ENTRY}`);
  }
  assertString(graph.interfaceVersion, 'release manifest graph interfaceVersion');
  if (!Number.isInteger(graph.formatVersion)) throw new Error('release manifest graph formatVersion is missing');
  if (graph.installEntry !== INSTALLED_MODULE_ENTRY) {
    throw new Error(`release manifest graph installEntry is "${graph.installEntry}", expected ${INSTALLED_MODULE_ENTRY}`);
  }
  if (graph.installSchemas !== INSTALLED_SCHEMAS_ENTRY) {
    throw new Error(`release manifest graph installSchemas is "${graph.installSchemas}", expected ${INSTALLED_SCHEMAS_ENTRY}`);
  }
  if (graph.installLicense !== INSTALLED_LICENSE_ENTRY) {
    throw new Error(`release manifest graph installLicense is "${graph.installLicense}", expected ${INSTALLED_LICENSE_ENTRY}`);
  }
  assertTargetsUnique(manifest.targets);
  for (const target of manifest.targets) {
    assertSha256(target.packageSha256, `release target ${target.asset} packageSha256`);
    if (target.releaseVersion !== release.version) {
      throw new Error(`release target ${target.asset} releaseVersion is "${target.releaseVersion}", expected ${release.version}`);
    }
    if (target.nodeRequirement !== release.nodeRequirement) {
      throw new Error(`release target ${target.asset} nodeRequirement is "${target.nodeRequirement}", expected ${release.nodeRequirement}`);
    }
    if (target.graphModule !== graph.entry) {
      throw new Error(`release target ${target.asset} graphModule is "${target.graphModule}", expected ${graph.entry}`);
    }
    if (target.graphInterface !== graph.interfaceEntry) {
      throw new Error(`release target ${target.asset} graphInterface is "${target.graphInterface}", expected ${graph.interfaceEntry}`);
    }
    if (target.installedModule !== graph.installEntry) {
      throw new Error(`release target ${target.asset} installedModule is "${target.installedModule}", expected ${graph.installEntry}`);
    }
    if (target.installedSchemas !== graph.installSchemas) {
      throw new Error(`release target ${target.asset} installedSchemas is "${target.installedSchemas}", expected ${graph.installSchemas}`);
    }
    if (target.installedLicense !== graph.installLicense) {
      throw new Error(`release target ${target.asset} installedLicense is "${target.installedLicense}", expected ${graph.installLicense}`);
    }
    if (target.interfaceVersion !== graph.interfaceVersion) {
      throw new Error(`release target ${target.asset} interfaceVersion is "${target.interfaceVersion}", expected ${graph.interfaceVersion}`);
    }
    if (target.formatVersion !== graph.formatVersion) {
      throw new Error(`release target ${target.asset} formatVersion is ${JSON.stringify(target.formatVersion)}, expected ${graph.formatVersion}`);
    }
  }
}

function assertSummary(summary, manifest, manifestBytes) {
  if (summary === null || typeof summary !== 'object' || Array.isArray(summary)) {
    throw new Error('release summary is not an object');
  }
  if (summary.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`unsupported release summary schemaVersion ${summary.schemaVersion}`);
  }
  if (summary.release === null || typeof summary.release !== 'object') {
    throw new Error('release summary release metadata is missing');
  }
  if (summary.release.project !== manifest.release.project) {
    throw new Error(`release summary project is "${summary.release.project}", expected ${manifest.release.project}`);
  }
  if (summary.release.version !== manifest.release.version) {
    throw new Error(`release summary version is "${summary.release.version}", expected ${manifest.release.version}`);
  }
  assertSha256(summary.release.manifestSha256, 'release summary manifestSha256');
  if (summary.release.manifestSha256 !== sha256(manifestBytes)) throw new Error('release manifest digest mismatch');

  if (!Array.isArray(summary.targets) || summary.targets.length === 0) {
    throw new Error('release summary targets are missing');
  }
  const summaryAssets = new Set();
  const summaryArchives = new Set();
  for (const target of summary.targets) {
    if (target === null || typeof target !== 'object' || Array.isArray(target)) {
      throw new Error('release summary target is not an object');
    }
    for (const field of ['asset', 'archive']) assertString(target[field], `release summary target ${field}`);
    assertSha256(target.packageSha256, `release summary target ${target.asset} packageSha256`);
    if (summaryAssets.has(target.asset)) throw new Error(`duplicate release summary asset "${target.asset}"`);
    if (summaryArchives.has(target.archive)) throw new Error(`duplicate release summary archive "${target.archive}"`);
    summaryAssets.add(target.asset);
    summaryArchives.add(target.archive);
  }

  const manifestAssets = manifest.targets.map((target) => target.asset);
  const missing = manifestAssets.filter((asset) => !summaryAssets.has(asset));
  const unexpected = [...summaryAssets].filter((asset) => !manifestAssets.includes(asset));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      `release summary targets do not match manifest (missing ${missing.join(', ') || 'none'}; unexpected ${unexpected.join(', ') || 'none'})`
    );
  }
  const summaryByAsset = new Map(summary.targets.map((target) => [target.asset, target]));
  for (const target of manifest.targets) {
    const actual = summaryByAsset.get(target.asset);
    if (actual.archive !== target.archive || actual.packageSha256 !== target.packageSha256) {
      throw new Error(`release summary mismatch for ${target.asset}`);
    }
  }
}

function assertChecksums(checksums, manifest) {
  const manifestArchives = new Set(manifest.targets.map((target) => target.archive));
  const missing = [...manifestArchives].filter((archive) => !checksums.has(archive));
  const unexpected = [...checksums.keys()].filter((archive) => !manifestArchives.has(archive));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      `SHA256SUMS targets do not match manifest (missing ${missing.join(', ') || 'none'}; unexpected ${unexpected.join(', ') || 'none'})`
    );
  }
}

function assertTargetContract(target, expected) {
  for (const field of ['platform', 'architecture', 'libc', 'archive', 'cliEntry']) {
    const actualValue = field === 'libc' ? target.libc ?? null : target[field];
    const expectedValue = field === 'libc' ? expected.libc ?? null : expected[field];
    if (actualValue !== expectedValue) {
      throw new Error(
        `release target contract mismatch for ${target.asset}: ${field} is ${JSON.stringify(actualValue)}, expected ${JSON.stringify(expectedValue)}`
      );
    }
  }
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
  assertString(version, 'release version');
  assertString(nodeRequirement, 'release node requirement');
  assertPackageInputs(root, binaryDir, graphModule, schemasDir, path.join(root, 'LICENSE'));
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
        schemaVersion: SCHEMA_VERSION,
        entry: GRAPH_MODULE_ENTRY,
        interfaceVersion: graph.interfaceVersion,
        formatVersion: graph.formatVersion,
        releaseVersion: version,
        nodeRequirement,
        installEntry: INSTALLED_MODULE_ENTRY,
        installSchemas: INSTALLED_SCHEMAS_ENTRY,
        installLicense: INSTALLED_LICENSE_ENTRY,
      }, null, 2)}\n`, 'utf8');
      fs.writeFileSync(path.join(stageDir, GRAPH_INTERFACE_ENTRY), interfaceBytes, { mode: 0o644 });
      if (!fs.existsSync(path.join(stageDir, INSTALLED_SCHEMAS_ENTRY))) {
        throw new Error(`staged package is missing ${INSTALLED_SCHEMAS_ENTRY}`);
      }
      const schemaEntries = fs.readdirSync(path.join(stageDir, INSTALLED_SCHEMAS_ENTRY), { recursive: true });
      if (!schemaEntries.some((entry) => path.basename(entry) === 'schema.yaml')) {
        throw new Error(`staged package ${INSTALLED_SCHEMAS_ENTRY} has no schema.yaml`);
      }
      if (!fs.existsSync(path.join(stageDir, INSTALLED_LICENSE_ENTRY))) {
        throw new Error(`staged package is missing ${INSTALLED_LICENSE_ENTRY}`);
      }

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
        graphModule: GRAPH_MODULE_ENTRY,
        graphInterface: GRAPH_INTERFACE_ENTRY,
        installedModule: INSTALLED_MODULE_ENTRY,
        installedSchemas: INSTALLED_SCHEMAS_ENTRY,
        installedLicense: INSTALLED_LICENSE_ENTRY,
        packageSha256,
        releaseVersion: version,
        nodeRequirement,
        interfaceVersion: graph.interfaceVersion,
        formatVersion: graph.formatVersion,
      });
    }
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  const manifest = {
    schemaVersion: SCHEMA_VERSION,
    release: {
      project: RELEASE_PROJECT,
      productName: PRODUCT_NAME,
      command: COMMAND,
      version,
      nodeRequirement,
    },
    graph: {
      entry: GRAPH_MODULE_ENTRY,
      interfaceEntry: GRAPH_INTERFACE_ENTRY,
      interfaceVersion: graph.interfaceVersion,
      formatVersion: graph.formatVersion,
      installEntry: INSTALLED_MODULE_ENTRY,
      installSchemas: INSTALLED_SCHEMAS_ENTRY,
      installLicense: INSTALLED_LICENSE_ENTRY,
    },
    targets: targetRecords,
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  writeFile(path.join(outputDir, 'release-manifest.json'), manifestBytes);

  const checksums = targetRecords.map((target) => `${target.packageSha256}  ${target.archive}`).join('\n');
  writeFile(path.join(outputDir, 'SHA256SUMS'), `${checksums}\n`);

  const summary = {
    schemaVersion: SCHEMA_VERSION,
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
  assets,
} = {}) {
  const manifestFile = readJsonFile(path.join(outputDir, 'release-manifest.json'), 'release-manifest.json');
  assertManifest(manifestFile.value);
  const summary = readJsonFile(path.join(outputDir, 'release-summary.json'), 'release-summary.json').value;
  assertSummary(summary, manifestFile.value, manifestFile.bytes);
  let checksumsText;
  try {
    checksumsText = fs.readFileSync(path.join(outputDir, 'SHA256SUMS'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('SHA256SUMS is missing');
    throw error;
  }
  const checksums = parseChecksums(checksumsText);
  const manifest = manifestFile.value;
  assertChecksums(checksums, manifest);

  const actualAssets = manifest.targets.map((target) => target.asset).sort();
  const verifiedAssets = assets ?? expectedTargets.map((target) => target.asset);
  assertTargetsUnique(expectedTargets);
  if (verifiedAssets.length === 0) throw new Error('no release assets were selected for verification');
  const verifiedSet = new Set(verifiedAssets);
  if (verifiedSet.size !== verifiedAssets.length) throw new Error('duplicate verified release asset');
  const missing = verifiedAssets.filter((asset) => !actualAssets.includes(asset));
  if (missing.length > 0) {
    throw new Error(`release targets do not match: manifest is missing ${missing.join(', ')}`);
  }
  if (assets === undefined) {
    const expectedAssets = expectedTargets.map((target) => target.asset).sort();
    if (expectedAssets.join(',') !== actualAssets.join(',')) {
      throw new Error(`release targets do not match: expected ${expectedAssets.join(', ')}, found ${actualAssets.join(', ')}`);
    }
  }
  const expectedByAsset = new Map(expectedTargets.map((target) => [target.asset, target]));

  for (const target of manifest.targets.filter((entry) => verifiedAssets.includes(entry.asset))) {
    const expected = expectedByAsset.get(target.asset);
    if (!expected) throw new Error(`no build target is declared for release asset ${target.asset}`);
    assertTargetContract(target, expected);
    const archivePath = path.join(outputDir, target.archive);
    if (!fs.existsSync(archivePath)) throw new Error(`release archive ${target.archive} is missing`);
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
  }

  return { manifest, summary, verifiedTargets: verifiedAssets.length };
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
  const verifyOnly = process.argv.includes('--verify');
  const named = process.argv.slice(2).filter((argument) => !argument.startsWith('--'));
  const selected = all
    ? RELEASE_TARGETS
    : named.length > 0
      ? RELEASE_TARGETS.filter((target) => named.includes(target.asset))
      : RELEASE_TARGETS.filter((target) => target.asset === `${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`);
  const unknown = named.filter((asset) => !RELEASE_TARGETS.some((target) => target.asset === asset));
  if (unknown.length > 0) {
    console.error(`Unknown release assets: ${unknown.join(', ')}. Known: ${RELEASE_TARGETS.map((target) => target.asset).join(', ')}`);
    process.exit(1);
  }
  if (selected.length === 0) {
    console.error(`No release target for ${process.platform}-${process.arch}. Name an asset or use --all.`);
    process.exit(1);
  }
  if (verifyOnly) {
    return verifyReleasePackages({ root, expectedTargets: selected, ...(all ? {} : { assets: selected.map((target) => target.asset) }) }).then((verification) => {
      console.log(`Verified ${verification.verifiedTargets} release targets in ${path.relative(root, path.join(root, 'dist-bin/release'))}`);
    });
  }
  return packageRelease({ root, targets: selected }).then(async (result) => {
    const verification = await verifyReleasePackages({ root, expectedTargets: selected });
    console.log(`Packaged and verified ${verification.verifiedTargets} release target in ${path.relative(root, path.join(root, 'dist-bin/release'))}`);
    for (const archivePath of result.archivePaths) console.log(path.relative(root, archivePath));
  });
}
