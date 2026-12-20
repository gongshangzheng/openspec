import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileSystemUtils } from '../../../src/utils/file-system.js';
import { createRng } from '../../helpers/property.js';

const SAFE_SEGMENTS = ['a', 'b', 'c', 'file.txt', 'nested', '中文', 'space name'];

describe('path containment properties', () => {
  let tempDir: string;
  let root: string;
  let outside: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-path-prop-'));
    root = path.join(tempDir, 'project');
    outside = path.join(tempDir, 'outside');
    await fs.mkdir(path.join(root, 'a', 'b'), { recursive: true });
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, 'secret.txt'), 'outside');
    await fs.symlink(outside, path.join(root, 'link-out'));
    await fs.symlink(path.join(root, 'a', 'b'), path.join(root, 'link-in'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('canonicalizeExistingPath is idempotent for existing, missing, and aliased paths', async () => {
    const rng = createRng(0xc001);
    const candidates = [
      root,
      path.join(root, 'a', 'b'),
      path.join(root, 'link-in'),
      path.join(root, 'link-out'),
      path.join(outside, 'secret.txt'),
      path.join(root, 'missing', 'leaf.txt'),
    ];
    for (let example = 0; example < 120; example += 1) {
      const segments = Array.from({ length: rng.int(1, 4) }, () => rng.pick(SAFE_SEGMENTS));
      candidates.push(path.join(root, ...segments));
      candidates.push(path.join(root, 'a', '..', ...segments));
    }
    for (const candidate of candidates) {
      const once = FileSystemUtils.canonicalizeExistingPath(candidate);
      expect(FileSystemUtils.canonicalizeExistingPath(once), candidate).toBe(once);
    }
  });

  it('allows targets canonically inside the root and refuses lexical or symlink escapes', async () => {
    const rng = createRng(0x5afe);
    for (let example = 0; example < 120; example += 1) {
      const safeSegments = Array.from({ length: rng.int(0, 4) }, () => rng.pick(SAFE_SEGMENTS));
      const safe = path.join(root, 'a', 'b', ...safeSegments);
      expect(() => FileSystemUtils.assertPathWithin(root, safe), safe).not.toThrow();
      expect(() => FileSystemUtils.assertPathWithin(root, path.join(root, 'link-in', ...safeSegments))).not.toThrow();

      const outsideTarget = path.join(outside, ...safeSegments);
      expect(() => FileSystemUtils.assertPathWithin(root, outsideTarget), outsideTarget).toThrow(/outside the allowed directory/u);
      expect(() => FileSystemUtils.assertPathWithin(root, path.join(root, 'link-out', ...safeSegments))).toThrow(/outside the allowed directory/u);
      expect(() => FileSystemUtils.assertPathWithin(root, `${root}-sibling/${safeSegments.join('/')}`)).toThrow(/outside the allowed directory/u);
      expect(() => FileSystemUtils.assertPathWithin(root, path.join(root, 'a', '..', '..', ...safeSegments))).toThrow(/outside the allowed directory/u);
    }
  });

  it('resolveProjectArtifactPath accepts only contained relative paths', () => {
    const rng = createRng(0xa2b3);
    for (let example = 0; example < 100; example += 1) {
      const relative = path.join(...Array.from({ length: rng.int(1, 4) }, () => rng.pick(SAFE_SEGMENTS)));
      expect(FileSystemUtils.resolveProjectArtifactPath(root, relative)).toBe(path.join(root, relative));
      expect(() => FileSystemUtils.resolveProjectArtifactPath(root, path.resolve(root, relative))).toThrow(/Refusing to manage an artifact outside the project/u);
      expect(() => FileSystemUtils.resolveProjectArtifactPath(root, path.join('..', 'outside', relative))).toThrow(/outside the allowed directory/u);
    }
  });
});
