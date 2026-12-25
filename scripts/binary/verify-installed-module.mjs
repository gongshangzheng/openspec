import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const INSTALLED_GRAPH_MODULE = 'graph/org-task-graph.mjs';
export const INSTALLED_GRAPH_INTERFACE = 'graph/interface.json';
export const INSTALLED_SCHEMAS_DIR = 'schemas';
export const INSTALLED_LICENSE = 'LICENSE';
export const INSTALLED_MANIFEST = 'RELEASE-MANIFEST.json';

const REQUIRED_LAYOUT = Object.freeze([
  ['graph', 'directory'],
  [INSTALLED_GRAPH_MODULE, 'file'],
  [INSTALLED_GRAPH_INTERFACE, 'file'],
  [INSTALLED_SCHEMAS_DIR, 'directory'],
  [INSTALLED_LICENSE, 'file'],
]);

function assertString(value, label) {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} is missing`);
}

function exactEntry(directory, name, label) {
  if (!fs.existsSync(directory)) throw new Error(`${label} is missing`);
  const entry = fs.readdirSync(directory).find((candidate) => candidate === name);
  if (!entry) throw new Error(`${label} is missing exact name ${name}`);
  const entryPath = path.join(directory, name);
  const stat = fs.lstatSync(entryPath);
  if (stat.isSymbolicLink()) throw new Error(`${label} must not be a symbolic link: ${entryPath}`);
  return { entryPath, stat };
}

function assertExactRelativePath(root, relativePath, kind) {
  let directory = root;
  for (const name of relativePath.split('/')) {
    const { entryPath, stat } = exactEntry(directory, name, relativePath);
    directory = entryPath;
    if (name === relativePath.split('/').at(-1)) {
      if (kind === 'file' && !stat.isFile()) throw new Error(`${relativePath} is not a regular file`);
      if (kind === 'directory' && !stat.isDirectory()) throw new Error(`${relativePath} is not a directory`);
    }
  }
  return directory;
}

function assertResources(root) {
  const schemas = assertExactRelativePath(root, INSTALLED_SCHEMAS_DIR, 'directory');
  const entries = fs.readdirSync(schemas, { recursive: true });
  if (entries.length === 0) throw new Error('schemas directory is empty');
  for (const relativePath of entries) {
    const entryPath = path.join(schemas, relativePath);
    if (fs.lstatSync(entryPath).isSymbolicLink()) {
      throw new Error(`schemas must not contain symbolic links: ${entryPath}`);
    }
  }
  const schemaFiles = entries.filter((relativePath) => path.basename(relativePath) === 'schema.yaml');
  if (schemaFiles.length === 0) throw new Error('schemas does not contain any schema.yaml');
  return schemas;
}

function readInterface(root) {
  const interfacePath = assertExactRelativePath(root, INSTALLED_GRAPH_INTERFACE, 'file');
  let value;
  try {
    value = JSON.parse(fs.readFileSync(interfacePath, 'utf8'));
  } catch (error) {
    throw new Error(`graph interface is not valid JSON: ${error.message}`);
  }
  if (value.schemaVersion !== 1) throw new Error(`graph interface has unsupported schemaVersion ${value.schemaVersion}`);
  if (value.entry !== INSTALLED_GRAPH_MODULE) {
    throw new Error(`graph interface entry is ${value.entry}, expected ${INSTALLED_GRAPH_MODULE}`);
  }
  assertString(value.interfaceVersion, 'graph interface interfaceVersion');
  if (!Number.isInteger(value.formatVersion)) throw new Error('graph interface formatVersion is missing');
  assertString(value.releaseVersion, 'graph interface releaseVersion');
  assertString(value.nodeRequirement, 'graph interface nodeRequirement');
  if (value.installEntry !== INSTALLED_GRAPH_MODULE) {
    throw new Error(`graph interface installEntry is ${value.installEntry}, expected ${INSTALLED_GRAPH_MODULE}`);
  }
  if (value.installSchemas !== INSTALLED_SCHEMAS_DIR) {
    throw new Error(`graph interface installSchemas is ${value.installSchemas}, expected ${INSTALLED_SCHEMAS_DIR}`);
  }
  if (value.installLicense !== INSTALLED_LICENSE) {
    throw new Error(`graph interface installLicense is ${value.installLicense}, expected ${INSTALLED_LICENSE}`);
  }
  return value;
}

function assertManifestTarget(target, cliEntry, version, graphInterface) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    throw new Error('release manifest has no target for the installed asset');
  }
  if (target.cliEntry !== cliEntry) {
    throw new Error(`release target cliEntry is ${target.cliEntry}, expected ${cliEntry}`);
  }
  if (target.graphModule !== INSTALLED_GRAPH_MODULE) {
    throw new Error(`release target graphModule is ${target.graphModule}, expected ${INSTALLED_GRAPH_MODULE}`);
  }
  if (target.graphInterface !== INSTALLED_GRAPH_INTERFACE) {
    throw new Error(`release target graphInterface is ${target.graphInterface}, expected ${INSTALLED_GRAPH_INTERFACE}`);
  }
  if (target.installedModule !== INSTALLED_GRAPH_MODULE) {
    throw new Error(`release target installedModule is ${target.installedModule}, expected ${INSTALLED_GRAPH_MODULE}`);
  }
  if (target.installedSchemas !== INSTALLED_SCHEMAS_DIR) {
    throw new Error(`release target installedSchemas is ${target.installedSchemas}, expected ${INSTALLED_SCHEMAS_DIR}`);
  }
  if (target.installedLicense !== INSTALLED_LICENSE) {
    throw new Error(`release target installedLicense is ${target.installedLicense}, expected ${INSTALLED_LICENSE}`);
  }
  if (target.releaseVersion !== version) {
    throw new Error(`release target releaseVersion is ${target.releaseVersion}, expected ${version}`);
  }
  if (target.interfaceVersion !== graphInterface.interfaceVersion) {
    throw new Error(
      `release target interfaceVersion is ${target.interfaceVersion}, expected ${graphInterface.interfaceVersion}`
    );
  }
  if (target.formatVersion !== graphInterface.formatVersion) {
    throw new Error(`release target formatVersion is ${target.formatVersion}, expected ${graphInterface.formatVersion}`);
  }
  if (target.nodeRequirement !== graphInterface.nodeRequirement) {
    throw new Error(
      `release target nodeRequirement is ${target.nodeRequirement}, expected ${graphInterface.nodeRequirement}`
    );
  }
}

export async function verifyInstalledModule({
  installDir,
  cliEntry,
  version,
  manifestPath,
  asset,
  importModule = true,
}) {
  assertString(installDir, 'install directory');
  assertString(cliEntry, 'CLI entry');
  assertString(version, 'release version');
  const root = path.resolve(installDir);
  const rootStat = fs.lstatSync(root);
  if (rootStat.isSymbolicLink()) throw new Error(`install directory must not be a symbolic link: ${root}`);
  if (!rootStat.isDirectory()) throw new Error(`install directory is not a directory: ${root}`);

  const cliPath = assertExactRelativePath(root, cliEntry, 'file');
  for (const [relativePath, kind] of REQUIRED_LAYOUT) {
    assertExactRelativePath(root, relativePath, kind);
  }
  const graphModulePath = path.join(root, INSTALLED_GRAPH_MODULE);
  const graphInterfacePath = path.join(root, INSTALLED_GRAPH_INTERFACE);
  const schemasPath = assertResources(root);
  const graphInterface = readInterface(root);
  if (graphInterface.releaseVersion !== version) {
    throw new Error(
      `graph interface releaseVersion is ${graphInterface.releaseVersion}, expected ${version}`
    );
  }
  if (asset !== undefined) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const target = manifest.targets?.find((entry) => entry.asset === asset);
    assertManifestTarget(target, cliEntry, version, graphInterface);
    if (manifest.graph?.installEntry !== INSTALLED_GRAPH_MODULE) {
      throw new Error(`release manifest graph installEntry is ${manifest.graph?.installEntry}, expected ${INSTALLED_GRAPH_MODULE}`);
    }
    if (manifest.graph?.installSchemas !== INSTALLED_SCHEMAS_DIR) {
      throw new Error(`release manifest graph installSchemas is ${manifest.graph?.installSchemas}, expected ${INSTALLED_SCHEMAS_DIR}`);
    }
    if (manifest.graph?.installLicense !== INSTALLED_LICENSE) {
      throw new Error(`release manifest graph installLicense is ${manifest.graph?.installLicense}, expected ${INSTALLED_LICENSE}`);
    }
  }
  const installedManifest = path.join(root, INSTALLED_MANIFEST);
  if (asset !== undefined) {
    if (!fs.existsSync(installedManifest)) throw new Error(`${INSTALLED_MANIFEST} is missing`);
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(installedManifest, 'utf8'));
    } catch (error) {
      throw new Error(`${INSTALLED_MANIFEST} is not valid JSON: ${error.message}`);
    }
    if (manifest.graph?.installEntry !== INSTALLED_GRAPH_MODULE) {
      throw new Error(
        `${INSTALLED_MANIFEST} graph installEntry is ${manifest.graph?.installEntry}, expected ${INSTALLED_GRAPH_MODULE}`
      );
    }
    if (manifest.graph?.installSchemas !== INSTALLED_SCHEMAS_DIR) {
      throw new Error(
        `${INSTALLED_MANIFEST} graph installSchemas is ${manifest.graph?.installSchemas}, expected ${INSTALLED_SCHEMAS_DIR}`
      );
    }
    if (manifest.graph?.installLicense !== INSTALLED_LICENSE) {
      throw new Error(
        `${INSTALLED_MANIFEST} graph installLicense is ${manifest.graph?.installLicense}, expected ${INSTALLED_LICENSE}`
      );
    }
  }
  if (importModule) {
    const moduleUrl = `${pathToFileURL(graphModulePath).href}?verify=${Date.now()}`;
    const module = await import(moduleUrl);
    if (typeof module.loadProjectedOrgTaskGraph !== 'function') {
      throw new Error('installed graph module does not export loadProjectedOrgTaskGraph');
    }
  }
  return {
    installDir: root,
    cliPath,
    graphModulePath,
    graphInterfacePath,
    schemasPath,
    graphInterface,
  };
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const installDir = argument('--install-dir');
  const cliEntry = argument('--cli');
  const version = argument('--version');
  if (!installDir || !cliEntry || !version) {
    console.error('Usage: verify-installed-module.mjs --install-dir <dir> --cli <name> --version <version> [--manifest <path> --asset <asset>]');
    process.exit(2);
  }
  const manifestPath = argument('--manifest');
  const asset = argument('--asset');
  if ((manifestPath && !asset) || (!manifestPath && asset)) {
    console.error('--manifest and --asset must be supplied together');
    process.exit(2);
  }
  verifyInstalledModule({ installDir, cliEntry, version, manifestPath, asset }).then((result) => {
    console.log(`Verified installed module at ${result.graphModulePath}`);
  }).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
