import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');
const artifactsRoot = path.join(projectRoot, 'openspec');

/**
 * Characters Org accepts before an emphasis marker. Mirrors the default
 * `org-emphasis-regexp-components` pre/post sets so that prose such as
 * "code 15" or a home path such as ~/.config never looks like a delimiter.
 */
const PRE = " \t('\"{";
const POST = " \t.,;:!?;')}\\[]、，。；：？！）】》」』…";

interface Violation {
  line: number;
  detail: string;
}

function isAdjacentToEquals(line: string, index: number): boolean {
  // `===`, `!==`, `==` are comparisons, not emphasis delimiters.
  return line[index - 1] === '=' || line[index + 1] === '=';
}

export function findEmphasisViolations(content: string): Violation[] {
  const violations: Violation[] = [];
  let inBlock = false;

  content.split('\n').forEach((line, offset) => {
    const lineNumber = offset + 1;
    const blockMarker = /^\s*#\+(begin|end)_(\w+)/i.exec(line);
    if (blockMarker) {
      inBlock = blockMarker[1].toLowerCase() === 'begin';
      return;
    }
    // Keyword lines and property drawers carry no emphasis markup.
    if (inBlock || line.startsWith('#') || line.startsWith(':')) return;

    let opener: { index: number; kind: string } | undefined;
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      if (char !== '~' && char !== '=') continue;
      if (isAdjacentToEquals(line, index)) continue;

      const previous = index > 0 ? line[index - 1] : '';
      const next = index + 1 < line.length ? line[index + 1] : '';
      const canOpen = (previous === '' || PRE.includes(previous)) && next !== ' ' && next !== '\t';
      const canClose = previous !== ' ' && previous !== '\t' && (next === '' || POST.includes(next));

      if (opener && canClose && !canOpen) {
        if (char !== opener.kind) {
          violations.push({
            line: lineNumber,
            detail: `emphasis opened with "${opener.kind}" and closed with "${char}": ${line.slice(opener.index, index + 1)}`,
          });
        }
        opener = undefined;
        continue;
      }
      if (!opener && canOpen) opener = { index, kind: char };
    }
  });

  return violations;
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
    expect(findEmphasisViolations('识别 ~switch= 子命令')).toEqual([
      { line: 1, detail: 'emphasis opened with "~" and closed with "=": ~switch=' },
    ]);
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
    expect(findEmphasisViolations(clean)).toEqual([]);
  });

  it('keeps every artifact under openspec/ consistent', async () => {
    const files = await collectOrgFiles(artifactsRoot);
    expect(files.length).toBeGreaterThan(0);

    const failures: string[] = [];
    for (const file of files) {
      const content = await fs.readFile(file, 'utf-8');
      for (const violation of findEmphasisViolations(content)) {
        failures.push(`${path.relative(projectRoot, file)}:${violation.line} ${violation.detail}`);
      }
    }

    expect(failures).toEqual([]);
  });
});
