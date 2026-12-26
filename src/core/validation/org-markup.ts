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
        const relativePath = path.relative(changeDir, file);
        const content = await fs.readFile(file, 'utf8');
        const lines = content.split(/\r\n|\r|\n/);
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
          if (match) issues.push({ level: 'WARNING', path: relativePath, line: index + 1, message: 'Markdown markup "' + match[0] + '" in Org content; use Org syntax.' });
        }
        for (const violation of findOrgEmphasisViolations(content)) {
          issues.push({ level: 'WARNING', path: relativePath, line: violation.line, message: violation.detail });
        }
        for (const violation of findOrgAbsoluteHomePathViolations(content)) {
          issues.push({ level: 'WARNING', path: relativePath, line: violation.line, message: violation.detail });
        }
        for (const violation of findOrgUnmarkedCommandViolations(content)) {
          issues.push({ level: 'WARNING', path: relativePath, line: violation.line, message: violation.detail });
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
const ORG_COMMENT_OR_KEYWORD = /^[ \t]*#(?:\+|[ \t]|$)/;
const ORG_PROPERTY_LINE = /^[ \t]*:/;
const ABSOLUTE_HOME_PATH_PATTERN =
  /(?<![A-Za-z0-9_.:/-])\/(?:Users|home)\/[A-Za-z0-9._-]+|(?<![A-Za-z0-9_])[A-Za-z]:[\\/]Users[\\/][A-Za-z0-9._-]+/gi;
const UNMARKED_COMMAND_PATTERN =
  /\b(?:tspec|openspec)[ \t]+(?:task|change|instructions|spec|specs|fsm|validate|status|graph|decide|list|show|init|update|archive|schema|config|view|completion|feedback|store|root|workspace)(?![A-Za-z0-9_-])/g;

function isOperatorEquals(line: string, index: number, openerKind: string | undefined): boolean {
  const prev = line[index - 1];
  if (prev === '=' || line[index + 1] === '=') return true;
  return openerKind === '~' && (prev === '!' || prev === '<' || prev === '>');
}

export function findOrgEmphasisViolations(content: string): OrgMarkupViolation[] {
  const violations: OrgMarkupViolation[] = [];
  let inBlock = false;

  content.split(/\r\n|\r|\n/).forEach((line, offset) => {
    const lineNumber = offset + 1;
    const blockMarker = /^\s*#\+(begin|end)_(\w+)/i.exec(line);
    if (blockMarker) {
      inBlock = blockMarker[1].toLowerCase() === 'begin';
      return;
    }
    // Keyword lines and property drawers carry no emphasis markup.
    if (inBlock || ORG_COMMENT_OR_KEYWORD.test(line) || ORG_PROPERTY_LINE.test(line)) return;

    let opener: { index: number; kind: string } | undefined;
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      if (char !== '~' && char !== '=') continue;
      if (char === '=' && isOperatorEquals(line, index, opener?.kind)) continue;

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

  content.split(/\r\n|\r|\n/).forEach((line, offset) => {
    const blockMarker = /^\s*#\+(begin|end)_(\w+)/i.exec(line);
    if (blockMarker) {
      inBlock = blockMarker[1].toLowerCase() === 'begin';
      return;
    }
    if (inBlock || ORG_COMMENT_OR_KEYWORD.test(line)) return;

    for (const match of line.matchAll(ABSOLUTE_HOME_PATH_PATTERN)) {
      const matched = match[0];
      const replacement = /^[A-Za-z]:[\\/]/.test(matched)
        ? '~%USERPROFILE%\\...~ or ~$HOME/...~'
        : '~$HOME/...~';
      violations.push({
        line: offset + 1,
        detail: `absolute home path "${matched}" is not allowed; write it as ${replacement}`,
      });
    }
  });

  return violations;
}

export function findOrgUnmarkedCommandViolations(content: string): OrgMarkupViolation[] {
  const violations: OrgMarkupViolation[] = [];
  let inBlock = false;

  content.split(/\r\n|\r|\n/).forEach((line, offset) => {
    const blockMarker = /^\s*#\+(begin|end)_(\w+)/i.exec(line);
    if (blockMarker) {
      inBlock = blockMarker[1].toLowerCase() === 'begin';
      return;
    }
    if (inBlock || ORG_COMMENT_OR_KEYWORD.test(line) || ORG_PROPERTY_LINE.test(line)) return;

    const visible = line.replace(/~[^~\n]*~|=[^=\n]*=/g, '');
    for (const match of visible.matchAll(UNMARKED_COMMAND_PATTERN)) {
      violations.push({
        line: offset + 1,
        detail: `unmarked command "${match[0]}" in Org content; wrap it as ~${match[0]}~`,
      });
    }
  });

  return violations;
}
