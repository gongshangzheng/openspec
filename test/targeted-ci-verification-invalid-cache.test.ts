import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { runHelper } from './helpers/targeted-verification-evidence.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const helperPath = path.join(projectRoot, 'scripts/ci/targeted-verification-evidence.mjs');

describe('targeted verification evidence helper', () => {
  it('rejects an ambiguous dependency-cache observation without writing evidence', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'targeted-evidence-invalid-'));
    const arguments_ = [
      'finish', '--mode', 'cold', '--state-directory', tempRoot,
      '--commit-sha', '0123456789abcdef0123456789abcdef01234567',
      '--workflow-name', 'Targeted Windows Graph Verification',
      '--run-id', '123', '--run-attempt', '1', '--runner-os', 'Windows',
      '--cache-hit', 'miss', '--artifact-path', path.join(tempRoot, 'evidence.json'),
      '--summary-path', path.join(tempRoot, 'summary.md'), '--result', 'failure',
    ];
    const result = await runHelper(arguments_);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Cache hit must be true or false');
    expect(await fs.readdir(tempRoot)).toEqual([]);
  });
});
