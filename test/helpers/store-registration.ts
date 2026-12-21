import * as fs from 'node:fs';
import * as path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { getGlobalDataDir } from '../../src/core/global-config.js';
import {
  getStoreMetadataPath,
  getStoreRegistryPath,
  readStoreRegistryState,
  type StoreMetadataState,
  type StorePathOptions,
  type StoreRegistryState,
} from '../../src/core/store/foundation.js';

export async function writeStoreRegistryState(
  state: StoreRegistryState,
  options: StorePathOptions = {}
): Promise<void> {
  const registryPath = getStoreRegistryPath(options);
  fs.mkdirSync(path.dirname(registryPath), { recursive: true });
  fs.writeFileSync(
    registryPath,
    stringifyYaml({ version: 1, stores: state.stores }),
    'utf-8'
  );
}

export async function writeStoreMetadataState(
  storeRoot: string,
  state: StoreMetadataState
): Promise<void> {
  const metadataPath = getStoreMetadataPath(storeRoot);
  fs.mkdirSync(path.dirname(metadataPath), { recursive: true });
  fs.writeFileSync(
    metadataPath,
    stringifyYaml({
      version: 1,
      id: state.id,
      ...(state.remote !== undefined ? { remote: state.remote } : {}),
    }),
    'utf-8'
  );
}

export interface RegisterStoreFixtureInput {
  id: string;
  localPath: string;
  remote?: string;
  branch?: string;
  cwd?: string;
  globalDataDir?: string;
}

export async function registerStore(input: RegisterStoreFixtureInput): Promise<{ id: string; storeRoot: string }> {
  const globalDataDir = input.globalDataDir ?? getGlobalDataDir();
  const resolved = path.resolve(input.cwd ?? process.cwd(), input.localPath);
  const storeRoot = fs.existsSync(resolved) ? fs.realpathSync.native(resolved) : resolved;
  const registry = await readStoreRegistryState({ globalDataDir }).catch(() => null);
  const stores = { ...(registry?.stores ?? {}) };
  stores[input.id] = {
    backend: {
      type: 'git',
      local_path: storeRoot,
      ...(input.remote !== undefined ? { remote: input.remote } : {}),
      ...(input.branch !== undefined ? { branch: input.branch } : {}),
    },
  };
  await writeStoreRegistryState({ version: 1, stores }, { globalDataDir });

  if (!fs.existsSync(getStoreMetadataPath(storeRoot))) {
    await writeStoreMetadataState(storeRoot, { version: 1, id: input.id });
  }
  return { id: input.id, storeRoot };
}
