#!/usr/bin/env node

import { execFileSync } from 'child_process';
import { existsSync, rmSync } from 'fs';
import { createRequire } from 'module';
import { resolve } from 'path';
import { pathToFileURL } from 'url';

const require = createRequire(import.meta.url);

const runTsc = (args = []) => {
  const tscPath = require.resolve('typescript/bin/tsc');
  execFileSync(process.execPath, [tscPath, ...args], { stdio: 'inherit' });
};

const checkInstructionBudgets = async () => {
  const registryModule = resolve('dist/core/instruction-guidance-registry.js');
  const guidanceModule = resolve('dist/core/instruction-guidance.js');
  if (!existsSync(registryModule) || !existsSync(guidanceModule)) {
    const sourceRegistry = resolve('src/core/instruction-guidance-registry.ts');
    const sourceGuidance = resolve('src/core/instruction-guidance.ts');
    if (existsSync(sourceRegistry) && existsSync(sourceGuidance)) {
      throw new Error(
        'compiled instruction guidance modules are missing after a successful TypeScript build.'
      );
    }
    console.error(
      '[instruction-budget] check skipped: compiled instruction guidance modules are absent from this fixture.'
    );
    return;
  }
  const { buildDefaultDynamicInstructionEntries } = await import(
    pathToFileURL(registryModule).href
  );
  const { collectInstructionGuidance, findInstructionBudgetViolations, formatInstructionBudgetWarning } =
    await import(pathToFileURL(guidanceModule).href);
  const summary = await collectInstructionGuidance(
    'instructions',
    buildDefaultDynamicInstructionEntries()
  );
  for (const diagnostic of summary.diagnostics) {
    console.warn(
      `[instruction-registry] ${diagnostic.path}${diagnostic.line ? `:${diagnostic.line}` : ''}: ${diagnostic.message}`
    );
  }
  for (const violation of findInstructionBudgetViolations(summary.budgetEntries)) {
    console.warn(formatInstructionBudgetWarning(violation));
  }
};

console.log('🔨 Building torcho-spec...\n');

// Clean dist directory
if (existsSync('dist')) {
  console.log('Cleaning dist directory...');
  rmSync('dist', { recursive: true, force: true });
}

// Run TypeScript compiler (use local version explicitly)
console.log('Compiling TypeScript...');
try {
  runTsc(['--version']);
  runTsc();
} catch {
  console.error('\n❌ Build failed!');
  process.exit(1);
}

try {
  await checkInstructionBudgets();
} catch (error) {
  console.error(
    `[instruction-budget] check failed: ${error instanceof Error ? error.message : String(error)}`
  );
  process.exit(1);
}

console.log('\n✅ Build completed successfully!');
