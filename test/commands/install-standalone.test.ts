import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  installStandalone,
  checkSource,
  checkReleasesSource,
  removeCommandFor,
  resolveInstallTarget,
} from '../../src/commands/install-standalone.js';
import { findCopiesOnPath } from '../../src/utils/executable-path.js';
import { runCLI } from '../helpers/run-cli.js';

describe('tspec install', () => {
  describe('resolveInstallTarget', () => {
    it('uses the installers\' default folder', () => {
      expect(resolveInstallTarget({}, 'darwin', null)).toEqual({
        dir: path.join(os.homedir(), '.local', 'bin'),
        name: 'tspec',
      });
      expect(resolveInstallTarget({ LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, 'win32', null)).toEqual({
        dir: path.join('C:\\Users\\a\\AppData\\Local', 'Programs', 'tspec'),
        name: 'tspec.exe',
      });
    });

    it('reinstalls the standalone binary where it is, under its own name', () => {
      const binary = path.join(os.tmpdir(), 'tools', 'tspec-linux-x64');
      expect(resolveInstallTarget({}, 'linux', binary)).toEqual({
        dir: path.dirname(binary),
        name: 'tspec-linux-x64',
      });
    });

    it('honors TSPEC_INSTALL_DIR and resolves it to an absolute folder', () => {
      expect(resolveInstallTarget({ TSPEC_INSTALL_DIR: 'relative/bin' }, 'linux', '/x/tspec')).toEqual({
        dir: path.resolve('relative/bin'),
        name: 'tspec',
      });
    });
  });

  describe('removeCommandFor', () => {
    const global = (packageManager: string | null, location = '/usr/lib/node_modules/torcho-spec') =>
      ({ location, packageManager, scope: 'global' }) as Parameters<typeof removeCommandFor>[0];

    it('names the uninstall command of the package manager that owns the copy', () => {
      expect(removeCommandFor(global('npm'))).toBe('npm uninstall -g torcho-spec');
      expect(removeCommandFor(global('pnpm'))).toBe('pnpm remove -g torcho-spec');
      expect(removeCommandFor(global('yarn'))).toBe('yarn global remove torcho-spec');
      expect(removeCommandFor(global('bun'))).toBe('bun remove -g torcho-spec');
      expect(removeCommandFor(global('volta'))).toBe('volta uninstall torcho-spec');
    });

    it('sends the Homebrew formula to brew', () => {
      const cellar = '/opt/homebrew/Cellar/torcho-spec/0.1.0/libexec/lib/node_modules/torcho-spec';
      expect(removeCommandFor(global('homebrew', cellar))).toBe('brew uninstall torcho-spec');
    });

    it('suggests no npm command for a Nix store copy (#2186)', () => {
      const store = '/nix/store/abc123-openspec-2.1.0/lib/node_modules/@fission-ai/openspec';
      expect(removeCommandFor(global('nix', store))).toBeNull();
    });

    it('suggests nothing for copies that are not a global install', () => {
      expect(removeCommandFor({ location: '/p/node_modules/@fission-ai/openspec', packageManager: 'npm', scope: 'project' })).toBeNull();
      expect(removeCommandFor({ location: '/repo', packageManager: null, scope: 'source' })).toBeNull();
      expect(removeCommandFor({ location: null, packageManager: null, scope: 'standalone' })).toBeNull();
    });
  });

  describe('findCopiesOnPath', () => {
    let root: string;
    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-path-'));
    });
    afterEach(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });

    const place = (dir: string, name: string, mode = 0o755) => {
      fs.mkdirSync(path.join(root, dir), { recursive: true });
      fs.writeFileSync(path.join(root, dir, name), '', { mode });
      return path.join(root, dir, name);
    };

    it.skipIf(process.platform === 'win32')('lists runnable copies in PATH order, once each', () => {
      const first = place('a', 'tspec');
      place('b', 'tspec', 0o644); // not executable: a shell skips it
      const second = place('c', 'tspec');
      const pathValue = ['a', 'missing', 'b', 'c', 'a'].map((dir) => path.join(root, dir)).join(path.delimiter);

      expect(findCopiesOnPath(pathValue, 'linux')).toEqual([first, second]);
    });

    it('finds the Windows executable and npm\'s .cmd shim', () => {
      const exe = place('a', 'tspec.exe');
      const shim = place('b', 'tspec.cmd');
      const pathValue = [path.join(root, 'a'), path.join(root, 'b')].join(path.delimiter);

      expect(findCopiesOnPath(pathValue, 'win32')).toEqual([exe, shim]);
    });
  });

  describe('checkSource', () => {
    it('accepts https anywhere, and plain http only to this machine', () => {
      expect(checkSource('X', 'https://mirror.example.com/openspec/')).toBe('https://mirror.example.com/openspec');
      expect(checkSource('X', 'http://127.0.0.1:8765')).toBe('http://127.0.0.1:8765');
      expect(checkSource('X', 'http://localhost:9/x')).toBe('http://localhost:9/x');
      expect(checkSource('X', 'http://[::1]:8/x')).toBe('http://[::1]:8/x');
    });

    it.each([
      'http://localhost:80@evil.example/x',
      'http://localhost@evil.example',
      'https://user@mirror.example.com',
      'http://127.0.0.1.evil.example/',
      'http://localhost.evil.example',
      'http://mirror.example.com',
      'ftp://localhost/',
      'not a url',
    ])('refuses %s', (unsafe) => {
      expect(() => checkSource('TSPEC_DOWNLOAD_URL', unsafe)).toThrow('TSPEC_DOWNLOAD_URL');
    });
  });

  describe('checkReleasesSource', () => {
    it('accepts only this project\'s formal releases page or a loopback mirror', () => {
      expect(checkReleasesSource('https://github.com/gongshangzheng/torcho-spec/releases/'))
        .toBe('https://github.com/gongshangzheng/torcho-spec/releases');
      expect(checkReleasesSource('http://127.0.0.1:8765/site/releases')).toBe('http://127.0.0.1:8765/site/releases');
    });

    it.each([
      'https://github.com/Fission-AI/OpenSpec/releases',
      'https://github.com/other/project/releases',
      'https://mirror.example.com/gongshangzheng/torcho-spec/releases',
    ])('refuses %s', (source) => {
      expect(() => checkReleasesSource(source)).toThrow(
        'TSPEC_RELEASES_URL must point to https://github.com/gongshangzheng/torcho-spec/releases'
      );
    });
  });

  it('refuses a version that is not a formal release version, before downloading anything', async () => {
    await expect(installStandalone({ version: '1.2.3; rm -rf /' })).rejects.toThrow('Not a release version');
    await expect(installStandalone({ version: 'main' })).rejects.toThrow('Not a release version');
    await expect(installStandalone({ version: '1.2.3-beta.1' })).rejects.toThrow('Not a release version');
  });

  it('stops production installs with or without a version when no trusted release installer exists', async () => {
    await expect(installStandalone()).rejects.toThrow(
      'No trusted installer is published with the release assets yet'
    );
    await expect(installStandalone({ version: '1.2.0' })).rejects.toThrow(
      'No trusted installer is published with the release assets yet'
    );
  });

  it('real CLI production installs report the missing trusted installer and reject invalid versions', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-install-clean-'));
    const cleanEnv = {
      HOME: home,
      USERPROFILE: home,
      TSPEC_INSTALL_DIR: '',
      TSPEC_INSTALL_NAME: '',
      TSPEC_DOWNLOAD_URL: '',
      TSPEC_RELEASES_URL: '',
      TSPEC_VERSION: '',
    };
    try {
      for (const args of [['install'], ['install', '1.2.0']]) {
        const result = await runCLI(args, { env: cleanEnv });
        expect(result.exitCode, result.stdout + result.stderr).not.toBe(0);
        expect(result.stdout + result.stderr).toContain('No trusted installer is published with the release assets yet');
        expect(result.stdout + result.stderr).not.toContain('Downloading');
        expect(result.stdout + result.stderr).not.toContain('Set TSPEC_INSTALL_DIR');
        expect(fs.existsSync(path.join(home, '.local', 'bin', 'tspec'))).toBe(false);
      }

      const invalid = await runCLI(['install', 'main'], { env: cleanEnv });
      expect(invalid.exitCode).not.toBe(0);
      expect(invalid.stderr).toContain('Not a release version');
      expect(fs.existsSync(path.join(home, '.local', 'bin', 'tspec'))).toBe(false);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('aligns package metadata with this project\'s repository', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as {
      homepage?: string;
      repository?: { url?: string };
    };
    expect(pkg.homepage).toBe('https://github.com/gongshangzheng/torcho-spec');
    expect(pkg.repository?.url).toBe('https://github.com/gongshangzheng/torcho-spec');
  });
});
