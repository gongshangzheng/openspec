import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  hasProjectConfigDrift,
  hasToolProfileOrDeliveryDrift,
  WORKFLOW_TO_SKILL_DIR,
} from '../../src/core/profile-sync-drift.js';
import { CORE_WORKFLOWS, withRouter } from '../../src/core/profiles.js';
import { CommandAdapterRegistry } from '../../src/core/command-generation/index.js';

/**
 * Claude's skill as 2.0 writes it: the one shared copy in .agents/skills, a
 * link to it from .claude/skills, and Claude listed as set up.
 */
function writeSkill(projectDir: string, workflowId: string): void {
  const skillDirName = WORKFLOW_TO_SKILL_DIR[workflowId as keyof typeof WORKFLOW_TO_SKILL_DIR];
  const sharedDir = path.join(projectDir, '.agents', 'skills', skillDirName);
  fs.mkdirSync(sharedDir, { recursive: true });
  fs.writeFileSync(path.join(sharedDir, 'SKILL.md'), `name: ${skillDirName}\n`);
  fs.writeFileSync(path.join(projectDir, '.agents', 'skills', '.openspec-target'), 'claude\n');
  const linkPath = path.join(projectDir, '.claude', 'skills', skillDirName);
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(
    process.platform === 'win32' ? sharedDir : path.join('..', '..', '.agents', 'skills', skillDirName),
    linkPath,
    process.platform === 'win32' ? 'junction' : 'dir'
  );
}

function writeCommand(projectDir: string, workflowId: string): void {
  const adapter = CommandAdapterRegistry.get('claude');
  if (!adapter) throw new Error('Claude adapter unavailable in test environment');
  const cmdPath = adapter.getFilePath(workflowId);
  const fullPath = path.isAbsolute(cmdPath) ? cmdPath : path.join(projectDir, cmdPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, `# ${workflowId}\n`);
}

function setupCoreSkills(projectDir: string): void {
  // The router is installed with every profile.
  for (const workflow of withRouter(CORE_WORKFLOWS)) {
    writeSkill(projectDir, workflow);
  }
}

function setupCoreCommands(projectDir: string): void {
  for (const workflow of CORE_WORKFLOWS) {
    writeCommand(projectDir, workflow);
  }
}

describe('profile sync drift detection', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-profile-sync-drift-test-'));
    fs.mkdirSync(path.join(tempDir, 'openspec'), { recursive: true });
    vi.stubEnv('HOME', path.join(tempDir, 'home'));
    vi.stubEnv('USERPROFILE', path.join(tempDir, 'home'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('recognizes the single tspec skill without reporting drift', () => {
    writeSkill(tempDir, 'router');
    expect(hasToolProfileOrDeliveryDrift(tempDir, 'claude', ['router'], 'skills')).toBe(false);
  });

  it('does not report drift for skills-only delivery when only kept command files remain', () => {
    // Cleanup leaves edited or older-version command files on disk. Counting
    // them as drift would re-sync on every update without ever clearing them.
    setupCoreSkills(tempDir);
    setupCoreCommands(tempDir);

    const hasDrift = hasProjectConfigDrift(tempDir, CORE_WORKFLOWS, 'skills');
    expect(hasDrift).toBe(false);
  });

  it('ignores the delivery setting: current skills and edited command files are no drift', () => {
    // OpenSpec 2.0 installs skills only, whatever `delivery` says. Command
    // files the user edited are kept, so they are not work for update either.
    setupCoreSkills(tempDir);
    setupCoreCommands(tempDir);
    for (const delivery of ['both', 'skills', 'commands'] as const) {
      expect(hasProjectConfigDrift(tempDir, CORE_WORKFLOWS, delivery), delivery).toBe(false);
    }
  });

  it('detects drift when required profile workflow files are missing', () => {
    writeSkill(tempDir, 'explore');

    const hasDrift = hasProjectConfigDrift(tempDir, CORE_WORKFLOWS, 'both');
    expect(hasDrift).toBe(true);
  });

  it('returns false when project files match core profile and delivery', () => {
    setupCoreSkills(tempDir);
    setupCoreCommands(tempDir);

    const hasDrift = hasProjectConfigDrift(tempDir, CORE_WORKFLOWS, 'both');
    expect(hasDrift).toBe(false);
  });

  it('detects drift when extra workflows are installed for both delivery', () => {
    setupCoreSkills(tempDir);
    setupCoreCommands(tempDir);
    writeSkill(tempDir, 'new');
    writeCommand(tempDir, 'new');

    const hasDrift = hasProjectConfigDrift(tempDir, CORE_WORKFLOWS, 'both');
    expect(hasDrift).toBe(true);
  });

});
