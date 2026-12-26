import { describe, expect, it } from 'vitest';
import {
  OrgTaskParseError,
  parseOrgTasksDocument,
} from '../../../src/core/parsers/org-tasks.js';
import { createRng } from '../../helpers/property.js';

const SAFE_ALPHABET = 'abcXYZ019 _-().,!/中文😀';

describe('Org task parser round-trip properties', () => {
  it('reconstructs BOM, mixed line endings, trailing newline, and raw lines byte-for-byte', () => {
    const rng = createRng(0x0a61);
    for (let example = 0; example < 120; example += 1) {
      const eols = ['\n', '\r\n', '\r'];
      const lines: Array<{ text: string; eol: string }> = [
        { text: '#+OPENSPEC_TASK_MODEL: workflow-v1', eol: rng.pick(eols) },
        { text: '#+TODO: TODO DOING | DONE CANCELLED', eol: rng.pick(eols) },
      ];
      const taskCount = rng.int(1, 4);
      for (let task = 0; task < taskCount; task += 1) {
        lines.push({ text: `* TODO Task ${task} ${rng.string(SAFE_ALPHABET, 8)}`, eol: rng.pick(eols) });
        lines.push({ text: ':PROPERTIES:', eol: rng.pick(eols) });
        lines.push({ text: `:ID: id-${example}-${task}`, eol: rng.pick(eols) });
        lines.push({ text: ':END:', eol: rng.pick(eols) });
        const bodyLines = rng.int(0, 3);
        for (let body = 0; body < bodyLines; body += 1) {
          lines.push({ text: `Body ${body}: ${rng.string(SAFE_ALPHABET, 16)}`, eol: rng.pick(eols) });
        }
      }
      const hasBom = rng.bool(0.4);
      const trailingNewline = rng.bool(0.5);
      let content = lines.map((line, index) =>
        line.text + (index === lines.length - 1 && !trailingNewline ? '' : line.eol)
      ).join('');
      if (hasBom) content = `\uFEFF${content}`;

      const doc = parseOrgTasksDocument(content, 'tasks.org');
      expect(doc.hasBom).toBe(hasBom);
      expect(doc.tasks).toHaveLength(taskCount);
      const rebuilt = `${doc.hasBom ? '\uFEFF' : ''}${doc.lines.map((line) => line.raw).join('')}`;
      expect(rebuilt, `seed example ${example}`).toBe(content);
    }
  });

  it('rejects duplicate task IDs with a source-line diagnostic', () => {
    for (let example = 0; example < 40; example += 1) {
      const rng = createRng(0x1d00 + example);
      const duplicateId = `dup-${rng.string(SAFE_ALPHABET, 6)}`;
      const content = [
        '#+OPENSPEC_TASK_MODEL: workflow-v1',
        `* TODO First ${rng.string(SAFE_ALPHABET, 6)}`,
        ':PROPERTIES:',
        `:ID: ${duplicateId}`,
        ':END:',
        `* TODO Second ${rng.string(SAFE_ALPHABET, 6)}`,
        ':PROPERTIES:',
        `:ID: ${duplicateId}`,
        ':END:',
        '',
      ].join(rng.bool() ? '\r\n' : '\n');
      expect(() => parseOrgTasksDocument(content, 'tasks.org')).toThrow(OrgTaskParseError);
    }
  });
});
