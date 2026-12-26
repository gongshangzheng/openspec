import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

describe('spec show (interactive behavior)', () => {
  const projectRoot = process.cwd();
  const testDir = path.join(projectRoot, 'test-spec-show-tmp');
  const tspecDir = path.join(testDir, 'tspec');
  const specsDir = path.join(tspecDir, 'specs');
  const bin = path.join(projectRoot, 'bin', 'tspec.js');

  beforeEach(async () => {
    await fs.mkdir(specsDir, { recursive: true });
    await fs.writeFile(path.join(tspecDir, 'config.yaml'), 'schema: spec-driven-org\n');
    const content = `#+TITLE: S1\n\n* Purpose\nX\n\n* Requirements\n\n** Requirement: R\nText\n`;
    await fs.mkdir(path.join(specsDir, 's1'), { recursive: true });
    await fs.writeFile(path.join(specsDir, 's1', 'spec.org'), content, 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(testDir, { recursive: true, force: true });
  });

  it('errors when no arg and non-interactive', () => {
    const originalCwd = process.cwd();
    const originalEnv = { ...process.env };
    try {
      process.chdir(testDir);
      process.env.OPEN_SPEC_INTERACTIVE = '0';
      let err: any;
      try {
        execFileSync('node', [bin, 'spec', 'show'], { encoding: 'utf-8' });
      } catch (e) { err = e; }
      expect(err).toBeDefined();
      expect(err.status).not.toBe(0);
      expect(err.stderr.toString()).toContain('Missing required argument <spec-id>');
    } finally {
      process.chdir(originalCwd);
      process.env = originalEnv;
    }
  });
});


