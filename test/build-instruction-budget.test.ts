import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import spawn from 'cross-spawn';

const repositoryRoot = path.resolve(import.meta.dirname, '..');

async function createBuildFixture(
  tscSource: string,
  guidanceSourceOverride?: string
): Promise<string> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-build-budget-'));
  await fs.writeFile(path.join(tempDir, 'package.json'), '{"type":"module"}\n');
  await fs.copyFile(path.join(repositoryRoot, 'build.js'), path.join(tempDir, 'build.js'));
  await fs.mkdir(path.join(tempDir, 'src', 'core'), { recursive: true });
  await fs.mkdir(path.join(tempDir, 'instructions'), { recursive: true });
  await fs.mkdir(path.join(tempDir, 'dist', 'core'), { recursive: true });

  const registrySource = [
    'export function buildDefaultDynamicInstructionEntries() {',
    "  return [{ key: 'test.guidance', command: 'tspec test', source: { root: process.cwd(), file: 'src/test.ts' }, segments: ['one two three four'] }];",
    '}',
  ].join('\n');
  const guidanceSource = [
    'export async function collectInstructionGuidance(_root, entries) {',
    '  return { diagnostics: [], budgetEntries: entries.map((entry) => ({ ...entry, dynamic: true })) };',
    '}',
    'export function findInstructionBudgetViolations(entries) {',
    '  return entries.map((entry) => ({ entry, words: 4, characters: 18, budget: 3 }));',
    '}',
    'export function formatInstructionBudgetWarning(violation) {',
    '  return `[instruction-budget] ${violation.entry.key} (${violation.entry.command}) at ${violation.entry.source.file}: ${violation.words} words (candidate English threshold ${violation.budget}).`;',
    '}',
  ].join('\n');

  const fakeTsc = [
    '#!/usr/bin/env node',
    "import { mkdirSync, writeFileSync } from 'node:fs';",
    'if (process.argv.includes("--version")) { console.log("Version 0.0.0"); process.exit(0); }',
    tscSource,
    'mkdirSync("dist/core", { recursive: true });',
    `writeFileSync("dist/core/instruction-guidance-registry.js", ${JSON.stringify(registrySource)});`,
    `writeFileSync("dist/core/instruction-guidance.js", ${JSON.stringify(guidanceSourceOverride ?? guidanceSource)});`,
  ].join('\n');
  await fs.mkdir(path.join(tempDir, 'node_modules', 'typescript', 'bin'), { recursive: true });
  await fs.writeFile(
    path.join(tempDir, 'node_modules', 'typescript', 'package.json'),
    '{"name":"typescript","version":"0.0.0","bin":{"tsc":"bin/tsc"}}\n'
  );
  await fs.writeFile(path.join(tempDir, 'node_modules', 'typescript', 'bin', 'tsc'), fakeTsc);
  return tempDir;
}

describe('build instruction budget warning', () => {
  it('warns without failing the build', async () => {
    const tempDir = await createBuildFixture('console.log("fake tsc");');
    try {
      const result = spawn.sync(process.execPath, ['build.js'], {
        cwd: tempDir,
        encoding: 'utf-8',
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('Build completed successfully');
      expect(result.stderr).toContain('[instruction-budget] test.guidance');
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('keeps the original compile error and emits no budget warning', async () => {
    const tempDir = await createBuildFixture(
      'console.error("fake tsc error");\nprocess.exit(2);'
    );
    try {
      const result = spawn.sync(process.execPath, ['build.js'], {
        cwd: tempDir,
        encoding: 'utf-8',
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('fake tsc error');
      expect(result.stderr).toContain('Build failed');
      expect(result.stderr).not.toContain('[instruction-budget]');
      expect(result.stderr).not.toContain('Build completed successfully');
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('fails the build when the budget checker throws', async () => {
    const tempDir = await createBuildFixture(
      'console.log("fake tsc");',
      [
        'export async function collectInstructionGuidance() {',
        '  throw new Error("budget checker failure");',
        '}',
        'export function findInstructionBudgetViolations() { return []; }',
        'export function formatInstructionBudgetWarning() { return ""; }',
      ].join('\n')
    );
    try {
      const result = spawn.sync(process.execPath, ['build.js'], {
        cwd: tempDir,
        encoding: 'utf-8',
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('[instruction-budget] check failed: budget checker failure');
      expect(result.stderr).not.toContain('Build completed successfully');
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
