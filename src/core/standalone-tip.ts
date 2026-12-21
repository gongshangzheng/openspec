/**
 * One-time note telling package-manager users that the standalone install
 * exists. It only offers: people who chose npm may have a reason, so it is
 * shown once, never repeated, and never changes anything.
 */
import * as fs from 'node:fs';
import { isCiEnvironment } from '../utils/ci.js';
import { getGlobalConfigPath } from './global-config.js';
import { writeFileAtomically } from './file-state.js';
import { getCliInstallInfo, getStandaloneBinaryPath } from './version-check.js';

export const STANDALONE_TIP_MESSAGE =
  "Tip: OpenSpec also comes as a standalone app that runs without Node.js. To switch, run 'openspec install'.";

function readRawConfig(): Record<string, unknown> | null {
  const configPath = getGlobalConfigPath();
  if (!fs.existsSync(configPath)) {
    return {};
  }
  const parsed: unknown = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

async function markConfigFlag(key: string, value: unknown = true): Promise<void> {
  const configPath = getGlobalConfigPath();
  const current = readRawConfig() ?? {};
  await writeFileAtomically(
    configPath,
    JSON.stringify({ ...current, [key]: value }, null, 2) + '\n'
  );
}

/** Never throws: a hint must not break a command. */
export async function maybeShowStandaloneTip(options: { silent?: boolean } = {}): Promise<void> {
  if (isCiEnvironment() || getStandaloneBinaryPath()) {
    return;
  }
  try {
    const raw = readRawConfig();
    if (raw === null || raw.standaloneTipSeen === true || options.silent) {
      return;
    }
    // Project dependencies, npx runs and source checkouts have nothing to switch.
    if (getCliInstallInfo().scope !== 'global') {
      return;
    }
    // Record before printing: if the flag cannot be saved, staying quiet beats
    // repeating the note on every run.
    await markConfigFlag('standaloneTipSeen');
    console.error(`\n${STANDALONE_TIP_MESSAGE}`);
  } catch {
    // Silent failure - a hint must never break the CLI.
  }
}
