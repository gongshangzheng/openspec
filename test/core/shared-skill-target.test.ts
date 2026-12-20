import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import {
  formatSkillToolList,
  isToolListed,
  readSkillToolList,
  skillToolListPath,
} from '../../src/core/shared-skill-target.js';
import type { FileView } from '../../src/core/file-view.js';

describe('the list of tools set up in a project', () => {
  let project: string;

  beforeEach(async () => {
    project = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-tool-list-')));
  });

  afterEach(async () => {
    await fs.rm(project, { recursive: true, force: true });
  });

  async function write(rel: string, content: string) {
    const file = path.join(project, rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }

  it('lives in .agents/skills and lists one sorted id per line', () => {
    expect(skillToolListPath(project)).toBe(path.join(project, '.agents', 'skills', '.openspec-target'));
    expect(formatSkillToolList(['kiro', 'claude', 'cursor', 'claude'])).toBe('claude\ncursor\nkiro\n');
  });

  it('reads every listed tool and ignores ids it does not know', async () => {
    await write('.agents/skills/.openspec-target', 'claude\r\ncursor\n\nnot-a-tool\n');
    expect(readSkillToolList(project)).toEqual(['claude', 'cursor']);
    expect(isToolListed(project, 'cursor')).toBe(true);
    expect(isToolListed(project, 'codex')).toBe(false);
  });

  it('reads the single id a release before 2.0 wrote', async () => {
    await write('.agents/skills/.openspec-target', 'codex\n');
    expect(readSkillToolList(project)).toEqual(['codex']);
  });

  it('never infers a tool from a skill OpenSpec did not write', async () => {
    await write('.agents/skills/openspec-explore/SKILL.md', 'Run `$openspec-propose`.');
    expect(readSkillToolList(project)).toEqual([]);
  });

  describe('a folder `npx skills add` filled, with no list file', () => {
    const lock = (skills: Record<string, unknown>) => write('skills-lock.json', JSON.stringify({ version: 2, skills }));

    it('reads it as set up for the agents that share .agents/skills when the lock file names OpenSpec', async () => {
      await write('.agents/skills/openspec-explore/SKILL.md', 'Any wording at all.');
      for (const source of [
        'Fission-AI/OpenSpec',
        'fission-ai/openspec',
        'Fission-AI/OpenSpec/skills',
        'https://github.com/Fission-AI/OpenSpec.git',
        'git@github.com:Fission-AI/OpenSpec.git',
      ]) {
        await lock({ 'openspec-explore': { source, sourceType: 'github' } });
        expect(readSkillToolList(project), source).toEqual(['agents']);
      }
    });

    it('reads nothing when the lock file names another source or another skill', async () => {
      await write('.agents/skills/openspec-explore/SKILL.md', 'Any wording at all.');
      await lock({ 'openspec-explore': { source: 'someone/openspec-fork' } });
      expect(readSkillToolList(project)).toEqual([]);
      await lock({ 'other-skill': { source: 'Fission-AI/OpenSpec' } });
      expect(readSkillToolList(project)).toEqual([]);
    });

    it('reads nothing when the recorded skill is no longer in the folder', async () => {
      await lock({ 'openspec-explore': { source: 'Fission-AI/OpenSpec' } });
      expect(readSkillToolList(project)).toEqual([]);
      await write('.agents/skills/openspec-propose/SKILL.md', 'Any wording at all.');
      expect(readSkillToolList(project)).toEqual([]);
    });

    it('reads nothing from a lock file that does not parse', async () => {
      await write('.agents/skills/openspec-explore/SKILL.md', 'Any wording at all.');
      await write('skills-lock.json', '{ not json');
      expect(readSkillToolList(project)).toEqual([]);
      await write('skills-lock.json', 'null');
      expect(readSkillToolList(project)).toEqual([]);
    });

    it('leaves a list file in charge', async () => {
      await write('.agents/skills/openspec-explore/SKILL.md', 'Any wording at all.');
      await lock({ 'openspec-explore': { source: 'Fission-AI/OpenSpec' } });
      await write('.agents/skills/.openspec-target', 'cursor\n');
      expect(readSkillToolList(project)).toEqual(['cursor']);
    });
  });

  it('lists nothing for a project without one, and never guesses from the shared wording', async () => {
    expect(readSkillToolList(project)).toEqual([]);
    await write('.agents/skills/openspec-explore/SKILL.md', 'Run `openspec-propose`.');
    expect(readSkillToolList(project)).toEqual([]);
  });

  it('reads through the view it is given, not the disk', async () => {
    const view: FileView = {
      exists: (p) => p === skillToolListPath(project),
      read: () => 'kiro\n',
      isDirectory: () => false,
    };
    expect(readSkillToolList(project, view)).toEqual(['kiro']);
    expect(readSkillToolList(project)).toEqual([]);
  });

});
