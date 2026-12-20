import * as fs from 'node:fs';
import * as path from 'node:path';

/** Minimal healthy OpenSpec root layout shared by slice test suites. */
export function createOpenSpecRoot(rootDir: string): void {
  fs.mkdirSync(path.join(rootDir, 'tspec', 'specs'), { recursive: true });
  fs.mkdirSync(path.join(rootDir, 'tspec', 'changes', 'archive'), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'tspec', 'config.yaml'), 'schema: spec-driven\n');
}

/** Writes a spec file under the root's openspec/specs/<id>/spec.md. */
export function writeSpec(rootDir: string, specId: string, body: string): void {
  const specDir = path.join(rootDir, 'tspec', 'specs', specId);
  fs.mkdirSync(specDir, { recursive: true });
  fs.writeFileSync(path.join(specDir, 'spec.md'), body);
}
