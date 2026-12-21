import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import { existsSync, readFileSync, readdirSync } from 'fs';
import os from 'os';
import path from 'path';
import { cliProjectRoot, runCLI } from '../helpers/run-cli.js';

const ROUTER = 'tspec';
const ROUTER_FILES = ['SKILL.md'];

const published = (file: string) => readFileSync(path.join(cliProjectRoot, 'skills', ROUTER, file), 'utf8');
const filesIn = (folder: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();

describe('the single tspec skill', { timeout: 60_000 }, () => {
  let box: string;
  let home: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(async () => {
    box = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-router-')));
    home = path.join(box, 'home');
    await fs.mkdir(home, { recursive: true });
    env = {
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_DATA_HOME: path.join(home, '.local', 'share'),
      XDG_STATE_HOME: path.join(home, '.local', 'state'),
      LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
      APPDATA: path.join(home, 'AppData', 'Roaming'),
      CODEX_HOME: path.join(home, '.codex'),
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    };
  });

  afterEach(async () => {
    await fs.rm(box, { recursive: true, force: true });
  });

  const project = async () => {
    const dir = path.join(box, 'app');
    await fs.mkdir(dir, { recursive: true });
    return dir;
  };
  const cli = async (cwd: string, ...args: string[]) => {
    const result = await runCLI(args, { cwd, env, timeoutMs: 60000 });
    expect(result.exitCode, result.stderr || result.stdout).toBe(0);
    return result;
  };
  const setWorkflows = async (workflows: string[]) => {
    const file = path.join(home, '.config', 'openspec', 'config.json');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ profile: 'custom', workflows }));
  };
  const expectPublished = (folder: string) => {
    expect(filesIn(folder)).toEqual(ROUTER_FILES);
    for (const file of ROUTER_FILES) {
      expect(readFileSync(path.join(folder, file), 'utf8').replace(/\r\n/g, '\n'), file).toBe(published(file));
    }
  };

  it('publishes only SKILL.md for tspec with next/decide discipline', () => {
    expect(filesIn(path.join(cliProjectRoot, 'skills', ROUTER))).toEqual(ROUTER_FILES);
    const skill = published('SKILL.md');
    expect(skill).toContain('single-line `next`');
    expect(skill).toContain('tspec decide <slug> --change "<name>" --reason "<why>"');
  });

  describe('in a project', () => {
    it('installs only the tspec skill for the project and its tool', async () => {
      const dir = await project();
      await cli(dir, 'init', '--scope', 'project', '--tools', 'claude');

      expect(readdirSync(path.join(dir, '.agents', 'skills')).filter((name) => !name.startsWith('.'))).toEqual([ROUTER]);
      expectPublished(path.join(dir, '.agents', 'skills', ROUTER));
      expectPublished(path.join(dir, '.claude', 'skills', ROUTER));
    });

    it('restores a tampered SKILL.md on update', async () => {
      const dir = await project();
      await cli(dir, 'init', '--scope', 'project', '--tools', 'claude');
      await fs.appendFile(path.join(dir, '.agents', 'skills', ROUTER, 'SKILL.md'), '\nLocal edit.\n');

      await cli(dir, 'update');

      expectPublished(path.join(dir, '.agents', 'skills', ROUTER));
      expectPublished(path.join(dir, '.claude', 'skills', ROUTER));
      expect((await runCLI(['update'], { cwd: dir, env, timeoutMs: 60000 })).stdout).toContain('up to date');
    });

    it('keeps only the tspec skill regardless of custom profile workflows', async () => {
      const dir = await project();
      await setWorkflows(['explore']);
      await cli(dir, 'init', '--scope', 'project', '--tools', 'claude');
      expect(readdirSync(path.join(dir, '.agents', 'skills')).filter((name) => !name.startsWith('.'))).toEqual([ROUTER]);
      expectPublished(path.join(dir, '.agents', 'skills', ROUTER));

      await setWorkflows([]);
      const update = await cli(dir, 'update');
      expect(readdirSync(path.join(dir, '.agents', 'skills')).filter((name) => !name.startsWith('.'))).toEqual([ROUTER]);
      expectPublished(path.join(dir, '.agents', 'skills', ROUTER));
      expect(update.stdout).not.toContain('router');
      expect((await cli(dir, 'update')).stdout).toContain('up to date');
    });
  });

  describe('for this machine', () => {
    const globalRouter = () => path.join(home, '.agents', 'skills', ROUTER);

    it('installs the single tspec skill once for the machine', async () => {
      const dir = await project();
      await cli(dir, 'init', '--scope', 'global', '--tools', 'claude');

      expectPublished(globalRouter());
      expectPublished(path.join(home, '.claude', 'skills', ROUTER));
      expect(existsSync(path.join(dir, '.agents'))).toBe(false);
    });

    it('restores a tampered global SKILL.md on update', async () => {
      const dir = await project();
      await cli(dir, 'init', '--scope', 'global', '--tools', 'claude');
      await fs.appendFile(path.join(globalRouter(), 'SKILL.md'), '\nLocal edit.\n');

      await cli(dir, 'update');

      expectPublished(globalRouter());
    });

    it('keeps the single tspec skill across custom and empty profile workflows', async () => {
      const dir = await project();
      await cli(dir, 'init', '--scope', 'global', '--tools', 'claude');

      await setWorkflows(['apply']);
      await cli(dir, 'update');
      expectPublished(globalRouter());
      expect(existsSync(path.join(home, '.agents', 'skills', 'openspec-propose'))).toBe(false);

      await setWorkflows([]);
      await cli(dir, 'update');
      expectPublished(globalRouter());
    });
  });
});
