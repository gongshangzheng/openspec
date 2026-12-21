import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ValidationIssue } from './types.js';

export async function checkOrgMarkup(changeDir: string): Promise<ValidationIssue[]> {
  const issues: ValidationIssue[] = [];
  const pending = [changeDir];
  while (pending.length) {
    const dir = pending.pop()!;
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        pending.push(file);
      } else if (entry.isFile() && entry.name.endsWith('.org')) {
        const lines = (await fs.readFile(file, 'utf8')).split(/\r\n|\r|\n/);
        let block: string | undefined;
        for (const [index, line] of lines.entries()) {
          if (block) {
            if (line.trim().toLowerCase() === '#+end_' + block) block = undefined;
            continue;
          }
          const start = /^[ \t]*#\+begin_([a-z0-9_-]+)(?:[ \t]|$)/i.exec(line);
          if (start) {
            block = start[1].toLowerCase();
            continue;
          }
          if (/^[ \t]*#(?:\+|[ \t]|$)/.test(line)) continue;
          const visible = line.replace(/~[^~\n]*~|=[^=\n]*=/g, '');
          const match = /^[ \t]*#{2,6}[ \t]+\S.*|\x60\x60\x60|\x60[^\x60\n]+\x60|\*\*\S(?:.*?\S)?\*\*/.exec(visible);
          if (match) issues.push({ level: 'WARNING', path: path.relative(changeDir, file), line: index + 1, message: 'Markdown markup "' + match[0] + '" in Org content; use Org syntax.' });
        }
      }
    }
  }
  return issues;
}

export interface OrgMarkupViolation {
  line: number;
  detail: string;
}

/**
 * Characters Org accepts before an emphasis marker. Mirrors the default
 * `org-emphasis-regexp-components` pre/post sets so that prose such as
 * "code 15" or a home path such as ~/.config never looks like a delimiter.
 */
const PRE = " \t('\"{";
const POST = " \t.,;:!?;')}\\[]、，。；：？！）】》」』…";

function isAdjacentToEquals(line: string, index: number): boolean {
  return line[index - 1] === '=' || line[index + 1] === '=';
}

export function findOrgEmphasisViolations(content: string): OrgMarkupViolation[] {
  const violations: OrgMarkupViolation[] = [];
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

export function findOrgAbsoluteHomePathViolations(content: string): OrgMarkupViolation[] {
  const violations: OrgMarkupViolation[] = [];
  let inBlock = false;

  content.split('\n').forEach((line, offset) => {
    const blockMarker = /^\s*#\+(begin|end)_(\w+)/i.exec(line);
    if (blockMarker) {
      inBlock = blockMarker[1].toLowerCase() === 'begin';
      return;
    }
    if (inBlock || line.startsWith('#')) return;

    const match = /\/Users\/[A-Za-z0-9._-]+/.exec(line);
    if (match) {
      violations.push({
        line: offset + 1,
        detail: `absolute home path "${match[0]}" is not allowed; write it as ~$HOME/...~`,
      });
    }
  });

  return violations;
}
