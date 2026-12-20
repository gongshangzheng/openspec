import { describe, expect, it } from 'vitest';
import { fingerprintGeneratedContent } from '../../../src/core/shared/generated-fingerprint.js';

const skill = (version: string, body: string, eol = '\n') =>
  ['---', 'name: openspec-propose', 'metadata:', `  generatedBy: "${version}"`, '---', body, ''].join(eol);

describe('generated file fingerprints', () => {
  it('ignores the release version, line endings, and a BOM', () => {
    const base = fingerprintGeneratedContent(skill('1.0.0', 'Propose a change.'));
    expect(fingerprintGeneratedContent(skill('1.16.0', 'Propose a change.'))).toBe(base);
    expect(fingerprintGeneratedContent(skill('1.0.0', 'Propose a change.', '\r\n'))).toBe(base);
    expect(fingerprintGeneratedContent('﻿' + skill('1.0.0', 'Propose a change.'))).toBe(base);
  });

  it('treats any change to the body or a custom generatedBy as material', () => {
    const base = fingerprintGeneratedContent(skill('1.0.0', 'Propose a change.'));
    expect(fingerprintGeneratedContent(skill('1.0.0', 'Propose a change!'))).not.toBe(base);
    expect(fingerprintGeneratedContent(skill('my-fork', 'Propose a change.'))).not.toBe(base);
  });
});
