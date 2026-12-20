import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ArchiveCommand } from '../../../src/core/archive.js';
import { formatLocalDate } from '../../../src/utils/date.js';
import { snapshotDirectory } from '../../helpers/fs-snapshot.js';
import { createRng } from '../../helpers/property.js';

describe('archive precondition atomicity properties', () => {
  let tempDir: string;
  const originalConsoleLog = console.log;
  const originalCwd = process.cwd();

  beforeEach(async () => {
    tempDir = realpathSync.native(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-archive-prop-')));
    await fs.mkdir(path.join(tempDir, 'openspec', 'changes', 'archive'), { recursive: true });
    await fs.mkdir(path.join(tempDir, 'openspec', 'specs'), { recursive: true });
    process.chdir(tempDir);
    console.log = () => {};
  });

  afterEach(async () => {
    console.log = originalConsoleLog;
    process.chdir(originalCwd);
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('leaves every file unchanged when the dated archive destination already exists', async () => {
    const rng = createRng(0xa710);
    const archiveCommand = new ArchiveCommand();
    const date = formatLocalDate();
    for (let example = 0; example < 20; example += 1) {
      const changeName = `change-${example}-${rng.string('abcdefghijklmnopqrstuvwxyz', 6)}`;
      const changeDir = path.join(tempDir, 'openspec', 'changes', changeName);
      const archivePath = path.join(tempDir, 'openspec', 'changes', 'archive', `${date}-${changeName}`);
      await fs.mkdir(changeDir, { recursive: true });
      await fs.mkdir(archivePath, { recursive: true });
      await fs.writeFile(path.join(changeDir, 'tasks.md'), `- [x] done ${rng.string('abc123', 8)}\n`);
      await fs.writeFile(path.join(changeDir, 'proposal.md'), `# proposal ${example}\n`);
      await fs.writeFile(path.join(archivePath, 'existing.txt'), `existing ${example}\n`);

      const before = snapshotDirectory(tempDir);
      await expect(
        archiveCommand.execute(changeName, { yes: true, noValidate: true, skipSpecs: true })
      ).rejects.toMatchObject({ diagnostic: { code: 'archive_target_exists' } });
      expect(snapshotDirectory(tempDir), `example ${example}`).toEqual(before);
    }
  }, 60_000);
});
