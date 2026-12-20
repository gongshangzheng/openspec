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
