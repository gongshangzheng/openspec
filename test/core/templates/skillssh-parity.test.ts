import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  generateSkillFiles,
  getSkillTemplates,
} from '../../../src/core/shared/skill-generation.js';
import { transformToSharedSkillReferences } from '../../../src/utils/command-references.js';
// @ts-expect-error - plain ESM helper shared with the generator script
import { SKILLS_DIR, stripVolatileFrontmatter } from '../../../scripts/skillssh-shared.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// The committed `skills/<name>/SKILL.md` tree is the skills.sh distribution
// (`npx skills add Fission-AI/OpenSpec`). It must match what the generator
// would produce from the live templates; regenerate with `pnpm generate:skills`.
describe('skills.sh distribution parity', () => {
  it('keeps committed skills/ in sync with the workflow templates', () => {
    for (const { template, dirName } of getSkillTemplates()) {
      for (const [file, content] of generateSkillFiles(template, 'skills.sh', transformToSharedSkillReferences)) {
        const committed = readFileSync(join(repoRoot, SKILLS_DIR, dirName, file), 'utf8');
        expect(committed, `${dirName}/${file} is stale — run \`pnpm generate:skills\``).toBe(
          stripVolatileFrontmatter(content)
        );
      }
    }
  });

  // Guard against extra, renamed, or symlinked entries that the per-template
  // loop above would never visit: the committed tree must be exactly what the
  // generator owns — README.md plus one real directory per template, each
  // holding exactly the files the generator writes for it.
  it('commits exactly the generated file set — no extra or symlinked entries', () => {
    const skillsRoot = join(repoRoot, SKILLS_DIR);
    const expectedDirs = getSkillTemplates()
      .map(({ dirName }) => dirName)
      .sort();

    const entries = readdirSync(skillsRoot, { withFileTypes: true });
    for (const entry of entries) {
      expect(entry.isSymbolicLink(), `skills/${entry.name} must not be a symlink`).toBe(false);
    }

    // Untracked OS droppings like .DS_Store would fail the exact-set check
    // without telling us anything about the published tree, so hidden *files*
    // are tolerated; hidden directories still fail the dirs assertion.
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
    const files = entries
      .filter((e) => e.isFile() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort();
    expect(dirs).toEqual(expectedDirs);
    expect(files).toEqual(['README.md']);

    for (const { template, dirName } of getSkillTemplates()) {
      const inner = readdirSync(join(skillsRoot, dirName), { withFileTypes: true, recursive: true })
        .filter((e) => !(e.isFile() && e.name.startsWith('.')));
      for (const entry of inner) {
        expect(entry.isSymbolicLink(), `skills/${dirName}/${entry.name} must not be a symlink`).toBe(false);
      }
      const committed = inner
        .filter((e) => e.isFile())
        .map((e) => relative(join(skillsRoot, dirName), join(e.parentPath, e.name)).split(sep).join('/'))
        .sort();
      const generated = [...generateSkillFiles(template, 'skills.sh').keys()].sort();
      expect(committed, `skills/${dirName} must contain only the generated files`).toEqual(generated);
    }
  });

  it('publishes one minimal skill that follows next, decision, and fsms/spec query instructions', () => {
    expect(getSkillTemplates().map(({ dirName }) => dirName)).toEqual(['tspec']);
    const content = readFileSync(join(repoRoot, SKILLS_DIR, 'tspec', 'SKILL.md'), 'utf8');
    expect(content).toContain('tspec change new "<name>"');
    expect(content).toContain('--clarified');
    expect(content).toContain('--artifacts proposal,specs,design,tasks');
    expect(content).not.toContain('tspec new change');
    expect(content).not.toMatch(/`tspec new\b/);
    expect(content).toContain('single-line `next`');
    expect(content).toContain('tspec decide <slug> --change "<name>" --reason "<why>"');
    expect(content).toContain('pause immediately');
    expect(content).toContain('fsms/<slug>.mmd');
    expect(content).toContain('tspec fsm list --json');
    expect(content).toContain('tspec spec search <query> --json');
  });
});
