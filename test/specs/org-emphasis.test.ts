import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';

import {
  findOrgAbsoluteHomePathViolations,
  findOrgEmphasisViolations,
  findOrgUnmarkedCommandViolations,
} from '../../src/core/validation/org-markup.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');
const artifactsRoots = [path.join(projectRoot, 'openspec'), path.join(projectRoot, 'tspec')];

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

  it('detects macOS, Linux, and Windows absolute home paths outside archive history', () => {
    expect(findOrgAbsoluteHomePathViolations('见 /Users/alice/repo/a.ts')).toEqual([
      { line: 1, detail: 'absolute home path "/Users/alice" is not allowed; write it as ~$HOME/...~' },
    ]);
    expect(findOrgAbsoluteHomePathViolations('见 /home/bob/repo/a.ts')).toEqual([
      { line: 1, detail: 'absolute home path "/home/bob" is not allowed; write it as ~$HOME/...~' },
    ]);
    expect(findOrgAbsoluteHomePathViolations('见 ~C:\\Users\\carol\\AppData\\Roaming~')).toEqual([
      { line: 1, detail: 'absolute home path "C:\\Users\\carol" is not allowed; write it as ~%USERPROFILE%\\...~ or ~$HOME/...~' },
    ]);
    expect(findOrgAbsoluteHomePathViolations('提及 /Users/ 或 /home/ 或 C:\\Users\\ 路径但不带用户名')).toEqual([]);
  });

  it('accepts matched markers, comparisons, home paths, and keyword lines', () => {
    const clean = [
      '#+TITLE: Sample',
      '* Requirement: Sample',
      '- *WHEN* 用户执行 =/worktree switch <target>= 或 =tspec task next --change <id>=',
      '- *THEN* 结果写入 ~$HOME/.pi/sessions~ 且 ~agentHost !== "orca"~ 且 ~verifier_principal != driver_principal~',
      '- *AND* 优先级为 ~CLI --root > 全局配置 > 默认 ~/.worktrees~',
      '- *AND* 设置 =process.exitCode = 1= 且路径由 ~path.join()~ 构造',
    ].join('\n');
    expect(findOrgEmphasisViolations(clean)).toEqual([]);
  });

  it('keeps every artifact under openspec/ and tspec/ consistent', async () => {
    const files: string[] = [];
    for (const root of artifactsRoots) {
      files.push(...(await collectOrgFiles(root)));
    }
    expect(files.length).toBeGreaterThan(0);

    const failures: string[] = [];
    for (const file of files) {
      const relative = path.relative(projectRoot, file);
      const isTspec = file.startsWith(path.join(projectRoot, 'tspec') + path.sep);
      const content = await fs.readFile(file, 'utf-8');
      for (const violation of findOrgEmphasisViolations(content)) {
        failures.push(`${relative}:${violation.line} ${violation.detail}`);
      }
      if (isTspec) {
        for (const violation of findOrgUnmarkedCommandViolations(content)) {
          failures.push(`${relative}:${violation.line} ${violation.detail}`);
        }
      }
      if (isArchivedArtifact(relative)) continue;
      for (const violation of findOrgAbsoluteHomePathViolations(content)) {
        failures.push(`${relative}:${violation.line} ${violation.detail}`);
      }
    }

    expect(failures).toEqual([]);
  });
});
