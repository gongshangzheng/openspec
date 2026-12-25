import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import spawn from 'cross-spawn';

const repositoryRoot = path.resolve(import.meta.dirname, '..');

async function createBuildFixture(
  tscSource: string,
  guidanceSourceOverride?: string,
  outputRegistrySourceOverride?: string,
  outputExceptionsSourceOverride?: string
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
  const outputRegistrySource = [
    'export async function collectDefaultOutputBudgetEntries() {',
    '  return { entries: [{ key: "test.guidance", command: "tspec test", source: { root: process.cwd(), file: "src/test.ts", line: 1 }, segments: ["one two three four"] }], diagnostics: [] };',
    '}',
  ].join('\n');
  const outputExceptionsSource = [
    'export const OUTPUT_BUDGET_EXCEPTIONS_VERSION = 1;',
    'export function applyOutputBudgetExceptions(violations) {',
    '  return { unregisteredViolations: violations, exemptViolations: [], invalidExceptions: [] };',
    '}',
  ].join('\n');
  const guidanceSource = [
    'export async function collectInstructionGuidance(_root, entries) {',
    '  return { diagnostics: [], budgetEntries: entries.map((entry) => ({ ...entry, dynamic: true })) };',
    '}',
    'export function findInstructionBudgetViolations(entries) {',
    '  return entries.map((entry) => ({ entry, units: 4, characters: 18, bytes: 18, budget: 3 }));',
    '}',
    'export function formatInstructionBudgetWarning(violation) {',
    '  return `[instruction-budget] ${violation.entry.key} (${violation.entry.command}) at ${violation.entry.source.file}: ${violation.units} units, ${violation.characters} characters, ${violation.bytes} bytes (budget ${violation.budget}); no text was truncated.`;',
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
    `writeFileSync("dist/core/output-budget-registry.js", ${JSON.stringify(outputRegistrySourceOverride ?? outputRegistrySource)});`,
    `writeFileSync("dist/core/output-budget-exceptions.js", ${JSON.stringify(outputExceptionsSourceOverride ?? outputExceptionsSource)});`,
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
      expect(result.stderr).toContain('4 units, 18 characters, 18 bytes');
      expect(result.stderr).toContain('no text was truncated');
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
      undefined,
      [
        'export async function collectDefaultOutputBudgetEntries() {',
        '  throw new Error("budget checker failure");',
        '}',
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

  it('fails the build when the exception table is invalid', async () => {
    const tempDir = await createBuildFixture(
      'console.log("fake tsc");',
      undefined,
      undefined,
      [
        'export const OUTPUT_BUDGET_EXCEPTIONS_VERSION = 1;',
        'export function applyOutputBudgetExceptions() {',
        '  return { unregisteredViolations: [], exemptViolations: [], invalidExceptions: ["invalid exception table"] };',
        '}',
      ].join('\n')
    );
    try {
      const result = spawn.sync(process.execPath, ['build.js'], {
        cwd: tempDir,
        encoding: 'utf-8',
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('[instruction-budget] check failed: invalid exception table');
      expect(result.stderr).not.toContain('Build completed successfully');
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
