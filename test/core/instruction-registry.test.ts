import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  collectInstructionRegistry,
  instructionKeyFromRelativePath,
  listInstructionChildren,
  loadInstructionIndex,
  readInstructionPage,
} from '../../src/core/instruction-registry.js';

const temporaryDirectories: string[] = [];

async function createProject(): Promise<string> {
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'instruction-registry-'));
  temporaryDirectories.push(projectRoot);
  const instructionRoot = path.join(projectRoot, 'instructions');
  await fs.mkdir(path.join(instructionRoot, 'task', 'dependency'), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(instructionRoot, 'task', 'dependency.md'),
    '---\ndescription: Parent page.\n---\nRead `tspec instructions task.dependency.example1 --content` separately.\n',
    'utf8'
  );
  await fs.writeFile(
    path.join(instructionRoot, 'task', 'dependency', 'example1.md'),
    '---\ndescription: Example page.\n---\nExample body.\n',
    'utf8'
  );
  return instructionRoot;
}

async function writePage(
  instructionRoot: string,
  relativeSegments: string[],
  raw: string
): Promise<void> {
  const pagePath = path.join(instructionRoot, ...relativeSegments);
  await fs.mkdir(path.dirname(pagePath), { recursive: true });
  await fs.writeFile(pagePath, raw, 'utf8');
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true }))
  );
});

describe('Instruction registry reader', () => {
  it('maps POSIX and Windows relative paths to the same semantic key shape', () => {
    expect(instructionKeyFromRelativePath(path.posix.join('specs', 'requirement.md'))).toBe('specs.requirement');
    expect(instructionKeyFromRelativePath(path.win32.join('specs', 'requirement.md'))).toBe('specs.requirement');
    expect(instructionKeyFromRelativePath(path.win32.join('specs', 'requirement', 'example1.md'))).toBe(
      'specs.requirement.example1'
    );
    expect(() => instructionKeyFromRelativePath(path.posix.join('specs', 'topic.md'), 'directory')).toThrow(
      /dots, separators, or hidden-file syntax/
    );
    expect(() => instructionKeyFromRelativePath(path.win32.join('specs', 'bad.key.md'))).toThrow(
      /dots, separators, or hidden-file syntax/
    );
    expect(() => instructionKeyFromRelativePath(path.win32.join('specs', 'topic.md'), 'directory')).toThrow(
      /dots, separators, or hidden-file syntax/
    );
  });

  it('indexes deep keys and merges a page with its same-key directory', async () => {
    const instructionRoot = await createProject();
    const index = await loadInstructionIndex(instructionRoot);

    expect([...index.pages.keys()].sort()).toEqual(['task.dependency', 'task.dependency.example1']);
    expect(index.directories.has('task.dependency')).toBe(true);
    expect(listInstructionChildren(index)).toEqual([
      { key: 'task', description: undefined, hasChildren: true },
    ]);
    expect(listInstructionChildren(index, 'task')).toEqual([
      { key: 'task.dependency', description: 'Parent page.', hasChildren: true },
    ]);
    expect(listInstructionChildren(index, 'task.dependency')).toEqual([
      { key: 'task.dependency.example1', description: 'Example page.', hasChildren: false },
    ]);
  });

  it('reads one page body without loading linked example bodies', async () => {
    const instructionRoot = await createProject();
    const index = await loadInstructionIndex(instructionRoot);
    const page = await readInstructionPage(index, 'task.dependency');

    expect(page).toEqual({
      key: 'task.dependency',
      description: 'Parent page.',
      content: 'Read `tspec instructions task.dependency.example1 --content` separately.\n',
    });
  });

  it('filters restricted pages from public listing and reads as unknown', async () => {
    const instructionRoot = await createProject();
    await writePage(
      instructionRoot,
      ['restricted', 'leaf.md'],
      '---\ndescription: Restricted leaf.\nvisibility: restricted\n---\nRestricted body.\n'
    );
    await writePage(
      instructionRoot,
      ['partly-restricted', 'visible.md'],
      '---\ndescription: Visible sibling.\n---\nVisible body.\n'
    );
    await writePage(
      instructionRoot,
      ['partly-restricted', 'hidden.md'],
      '---\ndescription: Hidden sibling.\nvisibility: restricted\n---\nHidden body.\n'
    );
    await writePage(
      instructionRoot,
      ['mixed', 'page.md'],
      '---\ndescription: Hidden parent page.\nvisibility: restricted\n---\nHidden parent body.\n'
    );
    await writePage(
      instructionRoot,
      ['mixed', 'page', 'visible.md'],
      '---\ndescription: Visible child.\n---\nVisible child body.\n'
    );
    const index = await loadInstructionIndex(instructionRoot);

    expect(listInstructionChildren(index).map((child) => child.key)).toEqual([
      'mixed',
      'partly-restricted',
      'task',
    ]);
    expect(listInstructionChildren(index, 'partly-restricted')).toEqual([
      { key: 'partly-restricted.visible', description: 'Visible sibling.', hasChildren: false },
    ]);
    expect(listInstructionChildren(index, 'mixed')).toEqual([
      { key: 'mixed.page', description: undefined, hasChildren: true },
    ]);
    expect(() => listInstructionChildren(index, 'restricted')).toThrow(
      /Unknown Instruction key 'restricted'\./
    );
    await expect(readInstructionPage(index, 'restricted.leaf')).rejects.toMatchObject({
      diagnostic: { code: 'unknown_instruction_key' },
    });
    await expect(readInstructionPage(index, 'partly-restricted.hidden')).rejects.toMatchObject({
      diagnostic: { code: 'unknown_instruction_key' },
    });
    await expect(readInstructionPage(index, 'missing')).rejects.toMatchObject({
      diagnostic: { code: 'unknown_instruction_key' },
    });
  });

  it('rejects invalid key segments and descriptions', async () => {
    const instructionRoot = await createProject();
    await fs.writeFile(
      path.join(instructionRoot, 'task', 'dependency', 'bad.key.md'),
      '---\ndescription: Invalid.\n---\nBody.\n',
      'utf8'
    );

    await expect(loadInstructionIndex(instructionRoot)).rejects.toMatchObject({
      diagnostic: { code: 'invalid_instruction_key' },
    });
  });

  it('collects multiple precise diagnostics without stopping at the first invalid page', async () => {
    const root = await createProject();
    await writePage(root, ['invalid.md'], '---\nvisibility: restricted\n---\nBody.\n');
    await writePage(
      root,
      ['reference.md'],
      '---\ndescription: A page with a dangling pointer.\n---\nRead `tspec instructions missing.key --content`.\n'
    );
    const registry = await collectInstructionRegistry(root);

    expect(registry.diagnostics).toEqual([
      {
        severity: 'error',
        code: 'invalid_instruction_description',
        path: 'invalid.md',
        line: 2,
        message: "Instruction source 'invalid.md' requires a non-empty one-line description.",
      },
      {
        severity: 'error',
        code: 'dangling_instruction_reference',
        path: 'reference.md',
        line: 4,
        message: "Instruction source 'reference.md' references unregistered key 'missing.key'.",
      },
    ]);
    expect(registry.pages.has('task.dependency')).toBe(true);
  });

  it('keeps trailing punctuation out of dotted reference keys', async () => {
    const root = await createProject();
    await writePage(
      root,
      ['root.md'],
      '---\ndescription: Root page.\n---\nSee tspec instructions root. Also read `tspec instructions task.dependency,` and `tspec instructions missing.key.`.\n'
    );
    const registry = await collectInstructionRegistry(root);

    expect(registry.pages.get('root')?.references).toEqual([
      { key: 'root', line: 4 },
      { key: 'task.dependency', line: 4 },
      { key: 'missing.key', line: 4 },
    ]);
    expect(registry.diagnostics).toEqual([
      {
        severity: 'error',
        code: 'dangling_instruction_reference',
        path: 'root.md',
        line: 4,
        message: "Instruction source 'root.md' references unregistered key 'missing.key'.",
      },
    ]);
  });

  it('rejects directory names containing dots instead of stripping .md', async () => {
    const root = await createProject();
    await writePage(
      root,
      ['topic.md', 'child.md'],
      '---\ndescription: Child page.\n---\nChild body.\n'
    );
    const registry = await collectInstructionRegistry(root);

    expect(registry.pages.has('topic')).toBe(false);
    expect(registry.pages.has('topic.md')).toBe(false);
    expect(registry.pages.has('topic.md.child')).toBe(false);
    expect(registry.directories.has('topic')).toBe(false);
    expect(registry.diagnostics.map(({ code, path: diagnosticPath }) => ({
      code,
      path: diagnosticPath,
    }))).toEqual([
      { code: 'invalid_instruction_key', path: 'topic.md' },
      { code: 'invalid_instruction_key', path: 'topic.md/child.md' },
    ]);
  });

  it('reports public references to restricted keys with body line locations', async () => {
    const root = await createProject();
    await fs.writeFile(
      path.join(root, 'task', 'dependency', 'example1.md'),
      '---\ndescription: Example page.\nvisibility: restricted\n---\nRestricted example.\n',
      'utf8'
    );
    const registry = await collectInstructionRegistry(root);

    expect(registry.diagnostics).toEqual([
      {
        severity: 'error',
        code: 'restricted_instruction_reference',
        path: 'task/dependency.md',
        line: 4,
        message: "Public Instruction source 'task/dependency.md' references restricted key 'task.dependency.example1'.",
      },
    ]);
    expect(registry.pages.get('task.dependency.example1')?.visibility).toBe('restricted');
  });

  it('reports invalid YAML and an empty body at their source locations', async () => {
    const root = await createProject();
    await writePage(root, ['invalid-yaml.md'], '---\ndescription: [unclosed\n---\nBody.\n');
    await writePage(root, ['empty.md'], '---\ndescription: Empty body.\n---\n');
    const registry = await collectInstructionRegistry(root);

    expect(registry.diagnostics.map(({ code, path: diagnosticPath, line }) => ({
      code,
      path: diagnosticPath,
      line,
    }))).toEqual([
      { code: 'empty_instruction_content', path: 'empty.md', line: 4 },
      { code: 'invalid_instruction_front_matter', path: 'invalid-yaml.md', line: 2 },
    ]);
  });
});
