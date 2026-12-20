import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';

import {
  findOrgAbsoluteHomePathViolations,
  findOrgEmphasisViolations,
} from '../../src/core/validation/org-markup.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');
const artifactsRoot = path.join(projectRoot, 'openspec');

function isArchivedArtifact(file: string): boolean {
  return file.split(path.sep).includes('archive');
}

async function collectOrgFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.org')) found.push(full);
    }
  };
  await walk(root);
  return found;
}

describe('Org emphasis markup in artifacts', () => {
  it('detects a marker opened with ~ and closed with =', () => {
    expect(findOrgEmphasisViolations('识别 ~switch= 子命令')).toEqual([
      { line: 1, detail: 'emphasis opened with "~" and closed with "=": ~switch=' },
    ]);
  });

  it('detects an absolute home path outside archive history', () => {
    expect(findOrgAbsoluteHomePathViolations('见 /Users/alice/repo/a.ts')).toEqual([
      { line: 1, detail: 'absolute home path "/Users/alice" is not allowed; write it as ~$HOME/...~' },
    ]);
    expect(findOrgAbsoluteHomePathViolations('提及 /Users/ 路径但不带用户名')).toEqual([]);
  });

  it('accepts matched markers, comparisons, home paths, and keyword lines', () => {
    const clean = [
      '#+TITLE: Sample',
      '* Requirement: Sample',
      '- *WHEN* 用户执行 =/worktree switch <target>=',
      '- *THEN* 结果写入 ~$HOME/.pi/sessions~ 且 ~agentHost !== "orca"~',
      '- *AND* 优先级为 ~CLI --root > 全局配置 > 默认 ~/.worktrees~',
      '- *AND* 设置 =process.exitCode = 1=',
    ].join('\n');
    expect(findOrgEmphasisViolations(clean)).toEqual([]);
  });

  it('keeps every artifact under openspec/ consistent', async () => {
    const files = await collectOrgFiles(artifactsRoot);
    expect(files.length).toBeGreaterThan(0);

    const failures: string[] = [];
    for (const file of files) {
      const content = await fs.readFile(file, 'utf-8');
      for (const violation of findOrgEmphasisViolations(content)) {
        failures.push(`${path.relative(projectRoot, file)}:${violation.line} ${violation.detail}`);
      }
      if (isArchivedArtifact(path.relative(projectRoot, file))) continue;
      for (const violation of findOrgAbsoluteHomePathViolations(content)) {
        failures.push(`${path.relative(projectRoot, file)}:${violation.line} ${violation.detail}`);
      }
    }

    expect(failures).toEqual([]);
  });
});
