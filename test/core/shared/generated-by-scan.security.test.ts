import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { extractGeneratedByVersion } from '../../../src/core/shared/tool-detection.js';

/**
 * Both scans used an `m`-anchored `^\s*`, where `\s` crosses newlines, so the
 * engine re-scanned the whole whitespace run from every line start - work
 * quadratic in the size of the run, so a hostile (or merely malformed)
 * SKILL.md of a few hundred KB stalled `openspec update` for many seconds and
 * a larger one for minutes. These bound the work instead of asserting an
 * exact time.
 */
describe('generatedBy scanning is not super-linear', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-generated-by-scan-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // The blowup is in the *failing* scan: with no `generatedBy:` to find, the
  // engine retries the whole whitespace run from every line start.
  it('gives up on a whitespace-heavy skill file quickly', () => {
    const skillFile = path.join(tempDir, 'SKILL.md');
    // 250 KB of ` \n`. The old scan is quadratic in the length of the
    // whitespace run, so this size leaves a reverted implementation tens of
    // times over the bound below rather than the ~2x a smaller input gave;
    // the linear scan is unaffected by the size.
    fs.writeFileSync(skillFile, ' \n'.repeat(128_000));

    const start = Date.now();
    const version = extractGeneratedByVersion(skillFile);
    const elapsed = Date.now() - start;

    expect(version).toBeNull();
    expect(elapsed).toBeLessThan(500);
  });

  it('keeps the matching semantics it had before', () => {
    const cases: [string, string | null][] = [
      ['generatedBy: 1.2.3\n', '1.2.3'],
      ['metadata:\n  generatedBy: "1.2.3"\n', '1.2.3'],
      ["  generatedBy: '1.2.3'  \n", '1.2.3'],
      ['---\r\nmetadata:\r\n  generatedBy: "1.2.3"\r\n---\r\n', '1.2.3'],
      ['generatedBy:\n', null],
      ['no version here\n', null],
    ];

    for (const [content, expected] of cases) {
      const skillFile = path.join(tempDir, 'SKILL.md');
      fs.writeFileSync(skillFile, content);
      expect(extractGeneratedByVersion(skillFile)).toBe(expected);
    }
  });
});
