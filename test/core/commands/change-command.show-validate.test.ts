import { describe, it, expect } from 'vitest';
import {
  formatChangeShowText,
  isVisibleChangeSlug,
  parseArtifactFilter,
  type ChangeShowSummary,
} from '../../../src/commands/change.js';

describe('change show helpers', () => {
  it('validates visible change slugs and rejects traversal, dot-dirs, and archive', () => {
    expect(isVisibleChangeSlug('audio-sync')).toBe(true);
    expect(isVisibleChangeSlug('2026-fix')).toBe(true);
    for (const invalid of ['', '.', '..', 'archive', '.hidden', '../escape', 'a/b', 'a\\b']) {
      expect(isVisibleChangeSlug(invalid), invalid).toBe(false);
    }
  });

  it('parses and validates comma-separated --artifact filters', () => {
    expect(parseArtifactFilter('specs')).toEqual(['specs']);
    expect(parseArtifactFilter('specs,fsm,specs')).toEqual(['specs', 'fsm']);
    for (const invalid of ['', '   ', ',', 'specs,', ',specs', 'specs,,fsm']) {
      expect(() => parseArtifactFilter(invalid), invalid).toThrow(/Invalid --artifact/);
    }
  });

  it('wraps long ITEMS lists aligned to the ITEMS column and shows optional legend only when needed', () => {
    const summaries: ChangeShowSummary[] = [
      {
        change: 'audio-attention',
        state: 'active',
        progress: { completed: 0, total: 0 },
        startable: 0,
        dependencies: [],
        taskIssues: [],
        artifacts: [
          {
            id: 'specs',
            status: 'created',
            optional: false,
            items: ['alpha-capability', 'beta-capability', 'gamma-capability', 'delta-capability'],
          },
          {
            id: 'fsm',
            status: 'ready',
            optional: true,
            items: [],
          },
        ],
      },
    ];

    const withOptional = formatChangeShowText(summaries, { artifactsMode: true, terminalWidth: 50 });
    const lines = withOptional.split('\n');
    const itemsCol = lines[0]!.indexOf('ITEMS');
    expect(itemsCol).toBeGreaterThan(0);
    expect(lines[1]!.slice(itemsCol)).toContain('alpha-capability');
    expect(lines[2]!.startsWith(' '.repeat(itemsCol))).toBe(true);
    expect(withOptional).toContain('fsm?');
    expect(withOptional.match(/\? optional/g)).toHaveLength(1);

    const withoutOptional = formatChangeShowText(
      [{ ...summaries[0]!, artifacts: [summaries[0]!.artifacts![0]!] }],
      { artifactsMode: true, terminalWidth: 80 }
    );
    expect(withoutOptional).not.toContain('? optional');
  });
});
