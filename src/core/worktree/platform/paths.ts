import { spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import * as nodePath from 'node:path';

type Platform = NodeJS.Platform;

export interface AclVerdict {
  readonly state: 'private' | 'unsafe' | 'unverifiable';
  readonly detail: string;
}

export type InspectDirectoryAcl = (targetPath: string) => AclVerdict;

export interface PrivateDirectoryOptions {
  /** Test seam; production uses the native platform. */
  readonly platform?: NodeJS.Platform;
  readonly inspectAcl?: InspectDirectoryAcl;
}

const WINDOWS_ACL_SCRIPT = `
$ErrorActionPreference = 'Stop'
$target = $env:OPENSPEC_ACL_TARGET
$acl = Get-Acl -LiteralPath $target
$current = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
Write-Output ('ME|' + $current)
$owner = $acl.Owner
try {
  $ownerSid = (New-Object System.Security.Principal.NTAccount($owner)).Translate([System.Security.Principal.SecurityIdentifier]).Value
} catch {
  $ownerSid = ''
}
Write-Output ('OWNER|' + $ownerSid)
foreach ($entry in $acl.Access) {
  $sid = $entry.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value
  Write-Output ($sid + '|' + $entry.AccessControlType + '|' + $entry.FileSystemRights + '|' + $entry.IsInherited)
}
`.trim();

const TRUSTED_WINDOWS_SIDS = new Set(['S-1-5-18', 'S-1-5-32-544']);
const SID_PATTERN = /^S-\d+(?:-\d+)+$/u;

function pathApi(platform: Platform): nodePath.PlatformPath {
  return platform === 'win32' ? nodePath.win32 : nodePath.posix;
}

function assertPathInput(platform: Platform, value: string, label: string): void {
  if (typeof value !== 'string' || !value) throw new Error(`${label} must be a non-empty path`);
  if (value.includes('\0')) throw new Error(`${label} contains a NUL byte`);
  if (platform === 'win32') {
    if (/^[\\/]{2}[?.][\\/]/u.test(value)) {
      throw new Error(`${label} uses an extended or device path that cannot be verified`);
    }
    if (!/^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/u.test(value)) {
      throw new Error(`${label} must be a fully qualified absolute path: ${value}`);
    }
  }
}

/**
 * Return a relative path only when both canonical paths stay on the same platform root.
 * Windows drive changes, drive-relative input and paths escaping the root are refused.
 */
export function relativeWithin(root: string, target: string, platform: Platform = process.platform): string {
  assertPathInput(platform, root, 'root');
  assertPathInput(platform, target, 'target');
  const api = pathApi(platform);
  if (!api.isAbsolute(root)) throw new Error(`root must be an absolute path: ${root}`);
  if (!api.isAbsolute(target)) throw new Error(`target must be an absolute path: ${target}`);
  const canonicalRoot = api.resolve(root);
  const canonicalTarget = api.resolve(target);
  const relativePath = api.relative(canonicalRoot, canonicalTarget);
  if (!relativePath) return '';
  if (api.isAbsolute(relativePath) || relativePath === '..' || relativePath.startsWith(`..${api.sep}`)) {
    throw new Error(`target is outside root: ${target}`);
  }
  return relativePath;
}

function verdict(state: AclVerdict['state'], detail: string): AclVerdict {
  return { state, detail };
}

/**
 * Parse the SID-based report emitted by WINDOWS_ACL_SCRIPT. Localized account names are
 * intentionally not accepted: only the current user, SYSTEM and Administrators may be granted.
 */
export function parseWindowsAclReport(report: string): AclVerdict {
  let currentUser: string | undefined;
  let owner: string | undefined;
  const entries: { sid: string; allow: boolean }[] = [];
  for (const rawLine of report.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('ME|')) {
      if (currentUser !== undefined) return verdict('unverifiable', 'duplicate current user record');
      currentUser = line.slice('ME|'.length);
      if (!SID_PATTERN.test(currentUser)) return verdict('unverifiable', 'current user SID is malformed');
      continue;
    }
    if (line.startsWith('OWNER|')) {
      if (owner !== undefined) return verdict('unverifiable', 'duplicate owner record');
      owner = line.slice('OWNER|'.length);
      if (!SID_PATTERN.test(owner)) return verdict('unverifiable', 'owner SID is malformed');
      continue;
    }
    const parts = line.split('|');
    if (parts.length !== 4) return verdict('unverifiable', 'ACL entry is malformed');
    const [sid, accessType, , inherited] = parts;
    if (!SID_PATTERN.test(sid)) return verdict('unverifiable', 'ACL entry SID is malformed');
    if (accessType !== 'Allow' && accessType !== 'Deny') return verdict('unverifiable', 'ACL entry type is unknown');
    if (inherited !== 'True' && inherited !== 'False') {
      return verdict('unverifiable', 'ACL inheritance flag is unknown');
    }
    if (accessType === 'Deny') return verdict('unsafe', `ACL contains a deny entry for ${sid}`);
    entries.push({ sid, allow: true });
  }
  if (!currentUser) return verdict('unverifiable', 'current user SID is missing from the ACL report');
  if (!owner) return verdict('unverifiable', 'owner SID is missing from the ACL report');
  if (owner !== currentUser && !TRUSTED_WINDOWS_SIDS.has(owner)) {
    return verdict('unsafe', `ACL owner ${owner} is not trusted`);
  }
  if (!entries.length) return verdict('unsafe', 'ACL has no access entries');
  const unexpected = entries.find((entry) => entry.sid !== currentUser && !TRUSTED_WINDOWS_SIDS.has(entry.sid));
  if (unexpected) return verdict('unsafe', `ACL grants access to ${unexpected.sid}`);
  if (!entries.some((entry) => entry.sid === currentUser)) {
    return verdict('unsafe', 'ACL does not grant the current user access');
  }
  return verdict('private', 'ACL only grants the current user, SYSTEM and Administrators');
}

function runPowerShellAcl(targetPath: string): AclVerdict {
  for (const executable of ['powershell.exe', 'pwsh']) {
    const result = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_ACL_SCRIPT], {
      env: { ...process.env, OPENSPEC_ACL_TARGET: targetPath },
      encoding: 'utf8',
      timeout: 10000,
      maxBuffer: 256 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    });
    if (result.error && (result.error as NodeJS.ErrnoException).code === 'ENOENT') continue;
    if (result.error || result.signal || result.status !== 0) {
      return verdict(
        'unverifiable',
        `PowerShell ACL inspection failed: ${result.error?.message ?? result.signal ?? `exit ${result.status}`}`
      );
    }
    return parseWindowsAclReport(result.stdout ?? '');
  }
  return verdict('unverifiable', 'PowerShell ACL inspection is unavailable');
}

/** Throw for symlinks, non-directories, unsafe POSIX modes or unverifiable Windows ACLs. */
export function assertPrivateDirectory(targetPath: string, options: PrivateDirectoryOptions = {}): void {
  const platform = options.platform ?? process.platform;
  let info;
  try {
    info = lstatSync(targetPath);
  } catch (error) {
    throw new Error(`Cannot verify private directory ${targetPath}: ${(error as Error).message}`, { cause: error });
  }
  if (info.isSymbolicLink()) throw new Error(`Private directory must not be a symlink: ${targetPath}`);
  if (!info.isDirectory()) throw new Error(`Private path must be a directory: ${targetPath}`);
  if (platform === 'win32') {
    const inspect = options.inspectAcl ?? runPowerShellAcl;
    const result = inspect(targetPath);
    if (result.state !== 'private') {
      throw new Error(`Unsafe Windows directory ACL for ${targetPath}: ${result.detail}`);
    }
    return;
  }
  if ((info.mode & 0o077) !== 0) {
    throw new Error(`Private directory must not be group or world accessible: ${targetPath}`);
  }
  const getuid = process.getuid;
  if (typeof getuid === 'function' && info.uid !== getuid()) {
    throw new Error(`Private directory must be owned by the current user: ${targetPath}`);
  }
}
