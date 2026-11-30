import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const HELPER_FILES = [
  'bounded-runner.py',
  'capacity-probe.py',
  'closeout-probe.py',
  'generic-adapter.mjs',
  'gpu.py',
  'observe-progress.py',
  'preserve-runtime.py',
  'remote-resources.py',
] as const;

describe('worktree remote helpers packaging', () => {
  it('ships all 8 remote helpers in src and compiled dist directories', () => {
    const repoRoot = path.resolve(process.cwd());
    const srcDir = path.join(repoRoot, 'src', 'core', 'worktree', 'remote', 'helpers');
    const distDir = path.join(repoRoot, 'dist', 'core', 'worktree', 'remote', 'helpers');

    for (const fileName of HELPER_FILES) {
      const srcPath = path.join(srcDir, fileName);
      const distPath = path.join(distDir, fileName);
      expect(existsSync(srcPath), `Missing source helper: ${srcPath}`).toBe(true);
      expect(existsSync(distPath), `Missing dist helper: ${distPath}`).toBe(true);
      expect(readFileSync(distPath, 'utf8')).toBe(readFileSync(srcPath, 'utf8'));
    }
  });
});
