import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeAdapter } from '../src/core/command-generation/adapters/claude.js';
import { AI_TOOLS, SKILL_LINKED_TOOL_IDS } from '../src/core/config.js';
import { SHARED_SKILLS_ROOT } from '../src/core/shared/skill-paths.js';
import { CORE_WORKFLOWS } from '../src/core/profiles.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SETUP = fs.readFileSync(
  path.join(REPO_ROOT, 'docs-lab', 'start', 'setup.md'),
  'utf-8'
);
const PROFILES = fs.readFileSync(
  path.join(REPO_ROOT, 'docs-lab', 'customize', 'profiles.md'),
  'utf-8'
);
const CORE_SECTION = PROFILES.split('## The core set')[1].split(
  '## Expanding the set: optional workflows'
)[0];

describe('setup documentation', () => {
  it('keeps the Claude Code paths and recovery commands aligned with OpenSpec', () => {
    const claude = AI_TOOLS.find((tool) => tool.value === 'claude');
    const claudeCommandPath = claudeAdapter.getFilePath('<id>').split(path.sep).join('/');

    expect(claude?.skillsDir).toBeDefined();
    // Claude's skills are links in its own folder to the one shared copy.
    expect(SKILL_LINKED_TOOL_IDS.has('claude')).toBe(true);
    expect(SETUP).toContain(`\`${claude?.skillsDir}/skills/openspec-*\`, which link to \`${SHARED_SKILLS_ROOT}/skills/openspec-*\``);
    // 2.0 installs skills only: the recovery is a plain update, never a
    // command path or a delivery switch.
    expect(SETUP).not.toContain(`\`${claudeCommandPath}\``);
    expect(SETUP).not.toContain('openspec config set delivery');
    expect(SETUP).toContain('openspec update');
    expect(SETUP).toContain('`/openspec-propose`');
  });

  it('lists every workflow in the core profile', () => {
    for (const workflow of CORE_WORKFLOWS) {
      expect(CORE_SECTION).toContain(`\`${workflow}\``);
    }
  });
});
