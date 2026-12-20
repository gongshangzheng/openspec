import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { escapeYamlValue, formatTagsArray } from '../../../src/core/command-generation/yaml.js';
import { BOUNDARY_STRINGS, YAML_ALPHABET, createRng } from '../../helpers/property.js';

describe('YAML frontmatter serialization properties', () => {
  it('escapeYamlValue round-trips boundary and random strings through a YAML parser', () => {
    const rng = createRng(0x89a1);
    const samples = [
      ...BOUNDARY_STRINGS,
      ...Array.from({ length: 400 }, () => rng.string(YAML_ALPHABET, 32)),
    ];
    for (const value of samples) {
      const parsed = parse(`description: ${escapeYamlValue(value)}\n`) as { description?: unknown };
      expect(parsed.description, JSON.stringify(value)).toBe(value);
      expect(typeof parsed.description).toBe('string');
    }
  });

  it('formatTagsArray round-trips arbitrary tag lists as YAML string arrays', () => {
    const rng = createRng(0x4b17);
    for (let example = 0; example < 150; example += 1) {
      const tags = Array.from(
        { length: rng.int(0, 4) },
        () => (rng.bool(0.2) ? rng.pick(BOUNDARY_STRINGS) : rng.string(YAML_ALPHABET, 20))
      );
      const parsed = parse(`tags: ${formatTagsArray(tags)}\n`) as { tags?: unknown };
      expect(parsed.tags, JSON.stringify(tags)).toEqual(tags);
    }
  });
});
