import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

// scripts/binary/install.sh against a local stand-in for GitHub's releases
// page: its .atom feed plus /download/<tag>/<file>. The "binaries" are tiny
// scripts that print their version, so no real build is needed.
const installer = path.resolve('scripts/binary/install.sh');
const installerPs1 = path.resolve('scripts/binary/install.ps1');
const ASSETS = [
  'tspec-darwin-arm64',
  'tspec-darwin-x64',
  'tspec-linux-arm64',
  'tspec-linux-x64',
  'tspec-linux-arm64-musl',
  'tspec-linux-x64-musl',
];

describe.skipIf(process.platform === 'win32')('standalone installer (install.sh)', () => {
  let root: string;
  let server: http.Server;
  let base: string;

  /**
   * A release whose files are attached as .tar.gz archives. `complete: false`
   * leaves out SHA256SUMS, as mid-upload.
   */
  function release(site: string, tag: string, options: { complete?: boolean; tamper?: boolean } = {}) {
    const dir = path.join(root, site, 'releases', 'download', tag);
    fs.mkdirSync(dir, { recursive: true });
    const sums: string[] = [];
    for (const asset of ASSETS) {
      const file = `${asset}.tar.gz`;
      const pack = fs.mkdtempSync(path.join(root, 'pack-'));
      fs.writeFileSync(path.join(pack, 'tspec'), `#!/bin/sh\necho ${tag.replace(/^v/, '')}\n`);
      execFileSync('tar', ['-czf', path.join(dir, file), '-C', pack, 'tspec']);
      sums.push(`${createHash('sha256').update(fs.readFileSync(path.join(dir, file))).digest('hex')}  ${file}`);
      if (options.tamper) fs.appendFileSync(path.join(dir, file), '# changed\n');
    }
    if (options.complete !== false) fs.writeFileSync(path.join(dir, 'SHA256SUMS'), sums.join('\n') + '\n');
  }

  /** The releases feed, newest first, as GitHub lists it. */
  function feed(site: string, tags: string[]) {
    fs.mkdirSync(path.join(root, site), { recursive: true });
    const entries = tags.map(
      (tag) => `<entry><link rel="alternate" type="text/html" href="https://github.com/gongshangzheng/torcho-spec/releases/tag/${tag}"/></entry>`
    );
    fs.writeFileSync(path.join(root, site, 'releases.atom'), `<feed>${entries.join('')}</feed>`);
  }

  function install(site: string, env: Record<string, string> = {}, existing?: string) {
    const home = fs.mkdtempSync(path.join(root, 'home-'));
    const bin = path.join(home, 'bin');
    if (existing !== undefined) {
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'tspec'), existing);
    }
    return new Promise<{ code: number; out: string; installed: string | null; leftovers: string[] }>((resolve) => {
      execFile(
        'sh',
        [installer],
        {
          env: {
            PATH: process.env.PATH,
            HOME: home,
            TSPEC_RELEASES_URL: `${base}/${site}/releases`,
            TSPEC_INSTALL_DIR: bin,
            ...env,
          },
        },
        (error, stdout, stderr) => {
          const target = path.join(bin, 'tspec');
          resolve({
            code: error ? Number(error.code ?? 1) : 0,
            out: stdout + stderr,
            installed: fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null,
            leftovers: fs.existsSync(bin) ? fs.readdirSync(bin).filter((name) => name !== 'tspec') : [],
          });
        }
      );
    });
  }

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-installer-'));
    server = http.createServer((req, res) => {
      const file = path.join(root, decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname));
      // Read, rather than check and then read: missing files and folders are a 404.
      let body: Buffer;
      try {
        if (!file.startsWith(root + path.sep)) throw new Error('outside the site');
        body = fs.readFileSync(file);
      } catch {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    feed('current', ['v1.2.0', 'v1.1.0']);
    release('current', 'v1.2.0');
    release('current', 'v1.1.0');

    feed('pinned', ['v1.3.0-beta.1', 'v1.2.0', 'v1.1.0']);
    release('pinned', 'v1.3.0-beta.1');
    release('pinned', 'v1.2.0');
    release('pinned', 'v1.1.0');

    // The newest stable release has no standalone files; an older stable one
    // must not be selected in its place.
    feed('incomplete-latest', ['v1.2.0', 'v1.1.0']);
    release('incomplete-latest', 'v1.2.0', { complete: false });
    release('incomplete-latest', 'v1.1.0');

    feed('nothing-stable', ['v1.3.0-beta.1', 'v1.2.0-rc.1']);
    release('nothing-stable', 'v1.3.0-beta.1');
    release('nothing-stable', 'v1.2.0-rc.1');

    feed('empty', []);

    // Betas and the scoped tag changesets creates first are not stable v-tags.
    feed('noise', ['v1.3.0-beta.1', '%40fission-ai%2Fopenspec%401.3.0', 'v1.2.0']);
    release('noise', 'v1.3.0-beta.1');
    release('noise', 'v1.2.0');

    feed('tampered', ['v1.2.0']);
    release('tampered', 'v1.2.0', { tamper: true });

    // A complete, checksum-valid archive whose packaged binary reports the
    // wrong version: the installer must reject it after checking the package.
    feed('wrong-package-version', ['v1.2.0']);
    const wrongDir = path.join(root, 'wrong-package-version', 'releases', 'download', 'v1.2.0');
    fs.mkdirSync(wrongDir, { recursive: true });
    const wrongSums: string[] = [];
    for (const asset of ASSETS) {
      const file = `${asset}.tar.gz`;
      const pack = fs.mkdtempSync(path.join(root, 'wrong-pack-'));
      fs.writeFileSync(path.join(pack, 'tspec'), '#!/bin/sh\necho 9.9.9\n');
      execFileSync('tar', ['-czf', path.join(wrongDir, file), '-C', pack, 'tspec']);
      wrongSums.push(`${createHash('sha256').update(fs.readFileSync(path.join(wrongDir, file))).digest('hex')}  ${file}`);
    }
    fs.writeFileSync(path.join(wrongDir, 'SHA256SUMS'), wrongSums.join('\n') + '\n');
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('installs the latest stable release, ignoring newer prereleases', async () => {
    const result = await install('pinned');
    expect(result.code, result.out).toBe(0);
    expect(result.installed).toContain('echo 1.2.0');
    expect(result.out).not.toContain('beta');
  });

  it.each(['1.1.0', 'v1.1.0'])('installs the exact pinned version %s even when newer stable releases exist', async (version) => {
    const result = await install('pinned', { TSPEC_VERSION: version });
    expect(result.code, result.out).toBe(0);
    expect(result.installed).toContain('echo 1.1.0');
    expect(result.out).toContain('Downloading tspec-');
    expect(result.out).toContain('(1.1.0)');
  });

  it('keeps the fixed version requested by Core even when newer stable and prerelease releases exist', async () => {
    const result = await install('current', { TSPEC_VERSION: '1.1.0' });
    expect(result.code, result.out).toBe(0);
    expect(result.installed).toContain('echo 1.1.0');
    expect(result.out).not.toContain('(1.2.0)');
  });

  it('rejects a package whose reported version differs from the selected release and preserves the exact bytes', async () => {
    const result = await install('wrong-package-version', { TSPEC_VERSION: '1.2.0' }, 'existing-tspec');
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.out).toContain('reports version 9.9.9, expected 1.2.0');
  });

  it('allows a loopback asset base only with the exact version named by the fixture', async () => {
    const result = await install('current', {
      TSPEC_VERSION: '1.1.0',
      TSPEC_DOWNLOAD_URL: `${base}/current/releases/download/v1.1.0`,
    });
    expect(result.code, result.out).toBe(0);
    expect(result.installed).toContain('echo 1.1.0');

    const latest = await install('current', {
      TSPEC_DOWNLOAD_URL: `${base}/current/releases/download/v1.1.0`,
    }, 'existing-tspec');
    expect(latest.code).not.toBe(0);
    expect(latest.installed).toBe('existing-tspec');
    expect(latest.out).toContain('loopback fixtures must set TSPEC_VERSION');
  });

  it('installs the latest stable release when no version is given', async () => {
    const result = await install('current');
    expect(result.code, result.out).toBe(0);
    expect(result.installed).toContain('echo 1.2.0');
    expect(result.out).not.toContain('still being prepared');
  });

  it('ignores betas and scoped tags when choosing the latest stable release', async () => {
    const result = await install('noise');
    expect(result.code, result.out).toBe(0);
    expect(result.installed).toContain('echo 1.2.0');
  });

  it('stops when only prereleases are available and preserves the existing install', async () => {
    const result = await install('nothing-stable', {}, 'existing-tspec');
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.out).toContain('found no stable release');
    expect(result.out).not.toMatch(/npm install|@fission-ai\/openspec|OpenSpec/i);
    expect(result.out).not.toContain('Downloading');
  });

  it('stops with an empty release feed and preserves the existing install', async () => {
    const result = await install('empty', {}, 'existing-tspec');
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.out).toContain('found no stable release');
  });

  it('stops when the latest stable release has no standalone files instead of choosing an older version', async () => {
    const result = await install('incomplete-latest', {}, 'existing-tspec');
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.out).toContain('1.2.0');
    expect(result.out).toMatch(/missing from|no standalone files/);
    expect(result.out).not.toContain('Installed tspec');
  });

  it('stops when a pinned version is missing and preserves the existing install', async () => {
    const result = await install('current', { TSPEC_VERSION: '9.9.9' }, 'existing-tspec');
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.out).toContain('9.9.9');
    expect(result.out).toMatch(/missing from|no standalone files/);
  });

  it('refuses a prerelease version pin before downloading anything and preserves the existing install', async () => {
    const result = await install('pinned', { TSPEC_VERSION: '1.3.0-beta.1' }, 'existing-tspec');
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.out).toContain('not a formal release version');
    expect(result.out).not.toContain('Downloading');
  });

  it('rejects a release source that points to another project before downloading anything', async () => {
    const result = await install(
      'current',
      { TSPEC_RELEASES_URL: 'https://github.com/Fission-AI/OpenSpec/releases' },
      'existing-tspec'
    );
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.out).toContain('TSPEC_RELEASES_URL must point to');
    expect(result.out).toContain('https://github.com/gongshangzheng/torcho-spec/releases');
    expect(result.out).not.toContain('Downloading');
  });

  it('refuses a file that does not match SHA256SUMS and preserves the existing install', async () => {
    const result = await install('tampered', {}, 'existing-tspec');
    expect(result.code).not.toBe(0);
    expect(result.installed).toBe('existing-tspec');
    expect(result.leftovers).toEqual([]);
    expect(result.out).toContain('checksum mismatch');
  });

  it.each([
    'http://localhost:80@evil.example/releases',
    'http://localhost@evil.example',
    'https://user@mirror.example.com',
    'http://user:pw@127.0.0.1@evil.example/',
    'http://127.0.0.1.evil.example/',
    'http://localhost.evil.example',
    'http://localhost:80.evil.example/',
    'http://[::1].evil.example/',
    'http://evil.example/?h=localhost',
    'ftp://localhost/',
  ])('refuses %s as a download source, before downloading anything', async (url) => {
    for (const variable of ['TSPEC_RELEASES_URL', 'TSPEC_DOWNLOAD_URL']) {
      const result = await install('current', { [variable]: url }, 'existing-tspec');
      expect(result.code).not.toBe(0);
      expect(result.out).toMatch(/must use https|invalid port/);
      expect(result.out).not.toContain('Downloading');
      expect(result.installed).toBe('existing-tspec');
    }
  });
});

describe('installer sources', () => {
  it('both scripts select formal releases only from this project and never fall back to upstream or npm', () => {
    const sh = fs.readFileSync(installer, 'utf8');
    const ps1 = fs.readFileSync(installerPs1, 'utf8');
    for (const script of [sh, ps1]) {
      expect(script).toContain('https://github.com/gongshangzheng/torcho-spec/releases');
      expect(script).toContain('TSPEC_VERSION');
      expect(script).toContain('TSPEC_RELEASES_URL');
      expect(script).toContain('TSPEC_INSTALL_DIR');
      expect(script).toContain('TSPEC_INSTALL_NAME');
      expect(script).toContain('TSPEC_DOWNLOAD_URL');
      expect(script).toContain('found no stable release');
      expect(script).toContain('not a formal release version');
      expect(script).toContain('tspec install:');
      expect(script).toContain('reports version $installed, expected');
      expect(script).toContain('loopback fixtures must set TSPEC_VERSION');
      expect(script).not.toContain('Fission-AI/OpenSpec');
      expect(script).not.toContain('@fission-ai/openspec');
      expect(script).not.toContain('OPENSPEC_');
      expect(script).not.toContain('openspec install:');
    }
    expect(sh).toContain('tspec-');
    expect(ps1).toContain('tspec-windows-');
    expect(ps1).toContain('Installed tspec');
    expect(ps1).toContain('.tspec-install-');
    expect(ps1).toContain('$version -eq \'latest\'');
    expect(ps1).toContain('reports version $installed');

    const readme = fs.readFileSync(path.resolve('README.md'), 'utf8');
    const installPrompt = fs.readFileSync(path.resolve('install.md'), 'utf8');
    for (const [name, document] of [['README.md', readme], ['install.md', installPrompt]] as const) {
      expect(document, name).not.toContain('raw.githubusercontent.com/gongshangzheng/torcho-spec/main/scripts/binary');
      expect(document, name).toContain('git clone --branch <version>');
      expect(document, name).toContain('TSPEC_VERSION=<version>');
      expect(document, name).toContain("$env:TSPEC_VERSION = '<version>'");
    }
    expect(sh).not.toContain('raw.githubusercontent.com');
    expect(installPrompt).toContain('Do not offer a switch to the standalone install while its trusted installer is unavailable');
  });
});
