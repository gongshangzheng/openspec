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
  const outputRegistryModule = resolve('dist/core/output-budget-registry.js');
  const outputExceptionsModule = resolve('dist/core/output-budget-exceptions.js');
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
  if (!existsSync(outputRegistryModule) || !existsSync(outputExceptionsModule)) {
    throw new Error('compiled output budget modules are missing after a successful TypeScript build.');
  }
  const { findInstructionBudgetViolations, formatInstructionBudgetWarning } =
    await import(pathToFileURL(guidanceModule).href);
  const { collectDefaultOutputBudgetEntries } = await import(pathToFileURL(outputRegistryModule).href);
  const { applyOutputBudgetExceptions, OUTPUT_BUDGET_EXCEPTIONS_VERSION } =
    await import(pathToFileURL(outputExceptionsModule).href);
  if (OUTPUT_BUDGET_EXCEPTIONS_VERSION !== 1) {
    throw new Error(`unsupported output budget exception table version: ${OUTPUT_BUDGET_EXCEPTIONS_VERSION}`);
  }
  const outputBudget = await collectDefaultOutputBudgetEntries();
  for (const diagnostic of outputBudget.diagnostics) {
    console.warn(
      `[instruction-registry] ${diagnostic.path}${diagnostic.line ? `:${diagnostic.line}` : ''}: ${diagnostic.message}`
    );
  }
  if (outputBudget.diagnostics.length > 0) {
    throw new Error(`instruction guidance registry contains ${outputBudget.diagnostics.length} diagnostics.`);
  }
  const application = applyOutputBudgetExceptions(
    findInstructionBudgetViolations(outputBudget.entries)
  );
  if (application.invalidExceptions.length > 0) {
    throw new Error(application.invalidExceptions.join(' '));
  }
  for (const violation of application.unregisteredViolations) {
    console.warn(formatInstructionBudgetWarning(violation));
  }
  for (const violation of application.exemptViolations) {
    console.warn(
      `[output-budget-exception] ${violation.entry.key} (${violation.entry.command}): ` +
      `${violation.units} units are within the registered cap ${violation.budget}.`
    );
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
