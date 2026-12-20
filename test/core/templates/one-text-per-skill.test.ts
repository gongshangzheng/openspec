import { describe, expect, it } from 'vitest';

import { generateSkillContent, getSkillTemplates } from '../../../src/core/shared/skill-generation.js';

describe('single tspec skill', () => {
  it('returns the same skill text when the router is selected', () => {
    const all = getSkillTemplates();
    const selected = getSkillTemplates(['router']);
    expect(all.map(({ dirName }) => dirName)).toEqual(['tspec']);
    expect(selected).toEqual(all);
    expect(generateSkillContent(selected[0].template, 'TEST')).toContain('tspec decide');
  });

  it('returns no skill when the router is not selected', () => {
    expect(getSkillTemplates(['explore', 'apply'])).toEqual([]);
  });
});
