import os from 'node:os';
import path from 'node:path';
import { getStandaloneBinaryPath, type CliInstallInfo } from '../core/version-check.js';

// Release selection uses this project's formal GitHub Releases page. A
// trusted installer artifact is not available yet; until it is published with
// release assets, this command must stop instead of executing a branch script.
const OFFICIAL_RELEASES_URL = 'https://github.com/gongshangzheng/torcho-spec/releases';
const TRUSTED_INSTALLER_MISSING =
  'No trusted installer is published with the release assets yet; run the installer from a checked-out release tag instead.';
const RELEASE_VERSION = /^v?\d{1,10}\.\d{1,10}\.\d{1,10}$/;

export interface InstallTarget {
  dir: string;
  name: string;
}

/**
 * Where the installer will put the binary. Mirrors install.sh and install.ps1,
 * and is passed to them explicitly so both sides agree. The standalone binary
 * reinstalls itself where it is, under its own name.
 */
export function resolveInstallTarget(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  standalonePath: string | null = getStandaloneBinaryPath()
): InstallTarget {
  const defaultName = platform === 'win32' ? 'tspec.exe' : 'tspec';
  if (env.TSPEC_INSTALL_DIR) {
    return { dir: path.resolve(env.TSPEC_INSTALL_DIR), name: env.TSPEC_INSTALL_NAME || defaultName };
  }
  if (standalonePath) {
    return { dir: path.dirname(standalonePath), name: path.basename(standalonePath) };
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return { dir: path.join(localAppData, 'Programs', 'tspec'), name: defaultName };
  }
  return { dir: path.join(os.homedir(), '.local', 'bin'), name: defaultName };
}

/** The command that removes a package-manager install, or null when there is nothing to remove. */
export function removeCommandFor(install: CliInstallInfo): string | null {
  if (install.scope !== 'global') return null;
  switch (install.packageManager) {
    case 'homebrew':
      return 'brew uninstall torcho-spec';
    case 'npm':
      return 'npm uninstall -g torcho-spec';
    case 'pnpm':
      return 'pnpm remove -g torcho-spec';
    case 'yarn':
      return 'yarn global remove torcho-spec';
    case 'bun':
      return 'bun remove -g torcho-spec';
    case 'volta':
      return 'volta uninstall torcho-spec';
    default:
      return null;
  }
}

/**
 * Checks a download source given through the environment. Release files and
 * SHA256SUMS come from the same place, so a remote plain-HTTP source could
 * swap both: only https, or http to this machine. The host is parsed, not
 * prefix-matched, and a user part (http://localhost:80@evil.example/) is
 * refused.
 */
export function checkSource(label: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} is not a URL: ${value}`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))) {
    throw new Error(`${label} must use https (or http to localhost): ${value}`);
  }
  return url.href.replace(/\/+$/, '');
}

/** Release selection accepts only this project's GitHub Releases, or loopback for tests. */
export function checkReleasesSource(value: string): string {
  const href = checkSource('TSPEC_RELEASES_URL', value);
  const url = new URL(href);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const official = url.origin === 'https://github.com'
    && url.pathname.replace(/\/+$/, '') === '/gongshangzheng/torcho-spec/releases';
  if (!local && !official) {
    throw new Error(`TSPEC_RELEASES_URL must point to ${OFFICIAL_RELEASES_URL}: ${value}`);
  }
  return href;
}

function assertReleaseVersion(value: string): void {
  if (!RELEASE_VERSION.test(value)) {
    throw new Error(`Not a formal release version: ${value}. Use a stable version like 0.1.0, or leave it out for the latest stable release.`);
  }
}

export async function installStandalone(options: { version?: string } = {}): Promise<void> {
  const { version } = options;
  if (version && version !== 'latest' && !RELEASE_VERSION.test(version)) {
    throw new Error(`Not a release version: ${version}. Use a stable version like 0.1.0, or leave it out for the latest stable release.`);
  }

  throw new Error(TRUSTED_INSTALLER_MISSING);
}
