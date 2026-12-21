import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { getGlobalDataDir } from '../../../src/core/global-config.js';
import {
  STORE_METADATA_DIR_NAME,
  STORE_METADATA_FILE_NAME,
  STORE_REGISTRY_FILE_NAME,
  STORES_DIR_NAME,
  getStoreMetadataDir,
  getStoreMetadataPath,
  getStoreRegistryPath,
  getStoresDir,
  isStoreRoot,
  isValidStoreId,
  listStoreRegistryEntries,
  parseStoreMetadataState,
  parseStoreRegistryState,
  readStoreMetadataState,
  readStoreRegistryState,
  readOptionalStoreMetadataState,
  validateStoreId,
} from '../../../src/core/store/index.js';

describe('store foundation', () => {
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-store-foundation-'));
    originalEnv = { ...process.env };
  });

  afterEach(() => {
    process.env = originalEnv;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('path helpers', () => {
    it('exposes store constants', () => {
      expect(STORE_METADATA_DIR_NAME).toBe('.openspec-store');
      expect(STORE_METADATA_FILE_NAME).toBe('store.yaml');
      expect(STORES_DIR_NAME).toBe('stores');
      expect(STORE_REGISTRY_FILE_NAME).toBe('registry.yaml');
    });

    it('returns registry and metadata paths', () => {
      process.env.XDG_DATA_HOME = tempDir;
      const storeRoot = path.join(tempDir, 'acme-context');

      expect(getStoresDir()).toBe(path.join(tempDir, 'tspec', 'stores'));
      expect(getStoreRegistryPath()).toBe(
        path.join(tempDir, 'tspec', 'stores', 'registry.yaml')
      );
      expect(getStoreMetadataDir(storeRoot)).toBe(
        path.join(storeRoot, '.openspec-store')
      );
      expect(getStoreMetadataPath(storeRoot)).toBe(
        path.join(storeRoot, '.openspec-store', 'store.yaml')
      );
    });

    it('uses global data dir options for registry locations', () => {
      const dataDir = getGlobalDataDir({
        env: {},
        platform: 'linux',
        homedir: '/home/tabish',
      });

      expect(getStoresDir({ globalDataDir: dataDir })).toBe(
        '/home/tabish/.local/share/tspec/stores'
      );
      expect(getStoreRegistryPath({ globalDataDir: dataDir })).toBe(
        '/home/tabish/.local/share/tspec/stores/registry.yaml'
      );
    });

    it('preserves Windows-style store root strings when building metadata paths', () => {
      expect(getStoreMetadataPath('D:\\repos\\acme-context')).toBe(
        'D:\\repos\\acme-context\\.openspec-store\\store.yaml'
      );
    });
  });

  describe('id validation', () => {
    it('accepts kebab-case store ids', () => {
      expect(validateStoreId('acme')).toBe('acme');
      expect(isValidStoreId('acme-context')).toBe(true);
      expect(isValidStoreId('context2')).toBe(true);
    });

    it('rejects ids that are not safe kebab-case folder names', () => {
      for (const invalidId of [
        '',
        '.',
        '..',
        'bad/name',
        'bad\\name',
        'Acme',
        'acme_context',
        'acme.context',
        'acme context',
        '-acme',
        'acme-',
        'acme--context',
      ]) {
        expect(isValidStoreId(invalidId)).toBe(false);
      }
    });
  });

  describe('registry parsing', () => {
    it('parses a strict Git/local store registry', () => {
      const registry = parseStoreRegistryState(`version: 1
stores:
  zeta-context:
    backend:
      type: git
      local_path: /repos/zeta-context
  acme-context:
    backend:
      type: git
      local_path: /repos/acme-context
      remote: git@github.com:acme/context.git
      branch: main
`);

      expect(registry.stores['acme-context'].backend).toEqual({
        type: 'git',
        local_path: '/repos/acme-context',
        remote: 'git@github.com:acme/context.git',
        branch: 'main',
      });
      expect(listStoreRegistryEntries(registry).map((entry) => entry.id)).toEqual([
        'acme-context',
        'zeta-context',
      ]);
    });

    it('rejects invalid registry structure and ids', () => {
      expect(() =>
        parseStoreRegistryState(`version: 2
stores: {}
`)
      ).toThrow(/Invalid store registry state/u);

      expect(() =>
        parseStoreRegistryState(`version: 1
stores:
  Acme:
    backend:
      type: git
      local_path: /repos/acme
`)
      ).toThrow(/Invalid store id/u);

      expect(() =>
        parseStoreRegistryState(`version: 1
stores:
  acme:
    backend:
      type: memory
      local_path: /repos/acme
`)
      ).toThrow(/Invalid store registry state/u);

      expect(() =>
        parseStoreRegistryState(`version: 1
stores:
  acme:
    backend:
      type: git
      local_path: ""
`)
      ).toThrow(/Invalid store registry state/u);
    });

    it('rejects unknown registry fields', () => {
      expect(() =>
        parseStoreRegistryState(`version: 1
stores: {}
extra: true
`)
      ).toThrow(/Invalid store registry state/u);
    });
  });

  describe('metadata parsing', () => {
    it('parses portable store metadata', () => {
      const metadata = parseStoreMetadataState(`version: 1
id: acme-context
remote: git@github.com:acme/context.git
`);

      expect(metadata).toEqual({
        version: 1,
        id: 'acme-context',
        remote: 'git@github.com:acme/context.git',
      });
    });

    it('rejects invalid metadata state', () => {
      expect(() => parseStoreMetadataState('version: nope\n')).toThrow(
        /Invalid store metadata state/u
      );
      expect(() =>
        parseStoreMetadataState('version: 1\nid: Acme\n')
      ).toThrow(/Store id must be kebab-case/u);
    });
  });

  describe('registry IO', () => {
    it('returns null for a missing local registry', async () => {
      await expect(
        readStoreRegistryState({ globalDataDir: tempDir })
      ).resolves.toBeNull();
    });

    it('reads the machine-local registry', async () => {
      const registryPath = getStoreRegistryPath({ globalDataDir: tempDir });
      fs.mkdirSync(path.dirname(registryPath), { recursive: true });
      fs.writeFileSync(
        registryPath,
        `version: 1
stores:
  acme-context:
    backend:
      type: git
      local_path: /repos/acme-context
`
      );

      const registry = await readStoreRegistryState({ globalDataDir: tempDir });
      expect(registry?.stores['acme-context'].backend.local_path).toBe('/repos/acme-context');
    });
  });

  describe('store metadata IO', () => {
    it('reads portable metadata inside the store root', async () => {
      const storeRoot = path.join(tempDir, 'acme-context');
      fs.mkdirSync(getStoreMetadataDir(storeRoot), { recursive: true });
      fs.writeFileSync(
        getStoreMetadataPath(storeRoot),
        'version: 1\nid: acme-context\n'
      );

      await expect(isStoreRoot(storeRoot)).resolves.toBe(true);
      await expect(readStoreMetadataState(storeRoot)).resolves.toEqual({
        version: 1,
        id: 'acme-context',
      });
      await expect(readOptionalStoreMetadataState(storeRoot)).resolves.toEqual({
        version: 1,
        id: 'acme-context',
      });
    });

    it('returns null only when optional metadata is missing', async () => {
      const storeRoot = path.join(tempDir, 'acme-context');
      await expect(readOptionalStoreMetadataState(storeRoot)).resolves.toBeNull();

      fs.mkdirSync(path.dirname(getStoreMetadataPath(storeRoot)), { recursive: true });
      fs.writeFileSync(getStoreMetadataPath(storeRoot), 'version: nope\n');

      await expect(readOptionalStoreMetadataState(storeRoot)).rejects.toThrow(
        /Invalid store metadata state/u
      );
    });
  });
});
