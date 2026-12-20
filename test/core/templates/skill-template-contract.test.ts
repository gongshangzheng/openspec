import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import {
  generateSkillFiles,
  getCommandTemplates,
  getSkillTemplates,
} from '../../../src/core/shared/skill-generation.js';

function frontmatter(content: string): Record<string, unknown> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(content);
  expect(match, 'generated skill is missing YAML frontmatter').not.toBeNull();
  return parseYaml(match![1]) as Record<string, unknown>;
}

describe('skill and command template contract', () => {
  it('generates valid frontmatter and reference files for every skill', () => {
    const entries = getSkillTemplates();
    expect(entries.length).toBeGreaterThan(0);

    for (const { dirName, template } of entries) {
      expect(template.name, dirName).toBe(dirName);
      expect(template.description.trim(), dirName).not.toBe('');
      expect(template.description, `${dirName} description must stay on one line`).not.toContain('\n');
      expect(template.instructions.trim(), dirName).not.toBe('');
      expect(template.instructions, `${dirName} instructions must use LF`).not.toContain('\r');

      const files = generateSkillFiles(template, 'contract-test');
      const skillFile = files.get('SKILL.md');
      expect(skillFile, dirName).toBeDefined();
      const header = frontmatter(skillFile!);
      expect(header.name, dirName).toBe(dirName);
      expect(String(header.description), dirName).not.toBe('');
      expect(header.allowedTools, dirName).toBeUndefined();
      expect(header.metadata, dirName).toBeTypeOf('object');

      for (const [relativePath, content] of files) {
        if (relativePath === 'SKILL.md') continue;
        expect(relativePath, dirName).toMatch(/^references\/[a-z0-9-]+\.md$/);
        expect(content.trim(), `${dirName}/${relativePath}`).not.toBe('');
      }
    }
  });

  it('keeps every command template paired with a workflow skill and non-empty metadata', () => {
    const workflowIds = new Set(getSkillTemplates().map(entry => entry.workflowId));
    const commandIds = new Set<string>();

    for (const { id, template } of getCommandTemplates()) {
      expect(commandIds.has(id), `duplicate command id ${id}`).toBe(false);
      commandIds.add(id);
      expect(template.name.trim(), id).not.toBe('');
      expect(template.description.trim(), id).not.toBe('');
      expect(template.category.trim(), id).not.toBe('');
      expect(template.tags.length, id).toBeGreaterThan(0);
      expect(template.content.trim(), id).not.toBe('');
      expect(template.content, `${id} must use LF`).not.toContain('\r');
      expect(workflowIds.has(id), id).toBe(true);
    }
  });
});
