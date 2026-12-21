import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const run = promisify(execFile);
const cli = path.resolve('bin/tspec.js');

describe('single skill update', () => {
  let root: string;
  let project: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-single-skill-'));
    project = path.join(root, 'project');
    fs.mkdirSync(project);
    env = { ...process.env, HOME: path.join(root, 'home'), USERPROFILE: path.join(root, 'home'), XDG_CONFIG_HOME: path.join(root, 'config'), NO_COLOR: '1', OPEN_SPEC_INTERACTIVE: '0' };
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('installs the tspec skill and leaves a second update current', async () => {
    const init = await run(process.execPath, [cli, 'init', '--tools', 'claude', '--scope', 'project'], { cwd: project, env });
    expect(fs.existsSync(path.join(project, '.agents/skills/tspec/SKILL.md')), `${init.stdout}\n${init.stderr}`).toBe(true);
    await run(process.execPath, [cli, 'update'], { cwd: project, env });
    const second = await run(process.execPath, [cli, 'update'], { cwd: project, env });
    expect(second.stdout).toContain('up to date');
    expect(second.stdout).not.toContain('config sync');
  });
});
