export type OrgTaskInlineNode =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold'; children: OrgTaskInlineNode[] }
  | { type: 'italic'; children: OrgTaskInlineNode[] }
  | { type: 'link'; text: string; href: string };

export type OrgTaskTextBlock =
  | { type: 'paragraph'; children: OrgTaskInlineNode[] }
  | { type: 'heading'; level: number; title: string; children: OrgTaskTextBlock[] }
  | { type: 'list'; ordered: boolean; items: OrgTaskListItem[] }
  | { type: 'source'; language: string; text: string }
  | { type: 'property-drawer'; properties: Array<{ name: string; value: string }>; collapsed: true };

export interface OrgTaskListItem {
  children: OrgTaskInlineNode[];
  childrenBlocks: OrgTaskTextBlock[];
}

interface ListLine {
  indent: number;
  ordered: boolean;
  text: string;
}

const HEADING = /^(\*+)\s+(.*)$/;
const LIST_LINE = /^(\s*)([-+] |(?:\d+[.)])\s+)(.*)$/;
const BEGIN_SRC = /^\s*#\+begin_src(?:\s+(.*?))?\s*$/i;
const BEGIN_BLOCK = /^\s*#\+begin_([\w_-]+).*$/i;
const INLINE_MARKERS: Record<string, 'bold' | 'italic' | 'code'> = {
  '*': 'bold',
  '/': 'italic',
  '~': 'code',
  '=': 'code',
};

function safeHref(target: string): string | undefined {
  const value = target.trim();
  if (!value || /[\u0000-\u0020\u007f]/.test(value)) return undefined;
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:' ? value : undefined;
    } catch {
      return undefined;
    }
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(value) || value.startsWith('//') || value.startsWith('\\\\')) {
    return undefined;
  }
  return value;
}

function boundaryBefore(text: string, index: number): boolean {
  return index === 0 || /[\s([{<'"`]/.test(text[index - 1]);
}

function boundaryAfter(text: string, index: number): boolean {
  return index >= text.length || /[\s)\]}>,.!?:;'"`]/.test(text[index]);
}

function findClosing(text: string, marker: string, start: number): number {
  let index = start;
  while ((index = text.indexOf(marker, index)) !== -1) {
    if (index > start && text[index - 1] !== '\\' && boundaryAfter(text, index + marker.length)) {
      return index;
    }
    index += marker.length;
  }
  return -1;
}

/** Parse Org inline syntax into inert data; consumers must render text as text nodes. */
export function parseOrgTaskInline(text: string): OrgTaskInlineNode[] {
  const result: OrgTaskInlineNode[] = [];
  let plain = '';
  const flush = (): void => {
    if (plain) result.push({ type: 'text', text: plain });
    plain = '';
  };

  for (let index = 0; index < text.length;) {
    if (text.startsWith('[[', index)) {
      const close = text.indexOf(']]', index + 2);
      if (close !== -1) {
        const inner = text.slice(index + 2, close);
        const split = inner.indexOf('][');
        const target = split === -1 ? inner : inner.slice(0, split);
        const label = split === -1 ? target : inner.slice(split + 2);
        const href = safeHref(target);
        if (href !== undefined) {
          flush();
          result.push({ text: label, href, type: 'link' });
          index = close + 2;
          continue;
        }
        // Unsafe links stay readable, but never become active nodes.
        plain += label;
        index = close + 2;
        continue;
      }
    }

    const marker = text[index];
    const inlineType = INLINE_MARKERS[marker];
    if (inlineType && boundaryBefore(text, index)) {
      const end = findClosing(text, marker, index + 1);
      if (end !== -1 && text.slice(index + 1, end).length > 0) {
        flush();
        const content = text.slice(index + 1, end);
        if (inlineType === 'code') result.push({ type: 'code', text: content });
        else if (inlineType === 'bold' || inlineType === 'italic') {
          result.push({ type: inlineType, children: parseOrgTaskInline(content) });
        }
        index = end + 1;
        continue;
      }
    }
    plain += marker;
    index++;
  }
  flush();
  return result;
}

function listMatch(line: string): ListLine | undefined {
  const match = LIST_LINE.exec(line);
  if (!match) return undefined;
  return {
    indent: match[1].replace(/\t/g, '    ').length,
    ordered: /^\d/.test(match[2]),
    text: match[3],
  };
}

function parseList(lines: readonly string[], start: number): { block: OrgTaskTextBlock; next: number } {
  const first = listMatch(lines[start])!;
  const items: OrgTaskListItem[] = [];
  const stack: Array<{ indent: number; ordered: boolean; items: OrgTaskListItem[] }> = [
    { indent: first.indent, ordered: first.ordered, items },
  ];
  let index = start;

  while (index < lines.length) {
    const current = listMatch(lines[index]);
    if (!current) break;
    while (stack.length > 1 && current.indent < stack[stack.length - 1].indent) stack.pop();
    let level = stack[stack.length - 1];
    if (current.indent > level.indent) {
      const parent = level.items[level.items.length - 1];
      if (!parent) break;
      const nested: OrgTaskListItem[] = [];
      parent.childrenBlocks.push({ type: 'list', ordered: current.ordered, items: nested });
      level = { indent: current.indent, ordered: current.ordered, items: nested };
      stack.push(level);
    } else if (current.indent === level.indent && current.ordered !== level.ordered) {
      break;
    }
    level.items.push({ children: parseOrgTaskInline(current.text), childrenBlocks: [] });
    index++;
  }
  return { block: { type: 'list', ordered: first.ordered, items }, next: index };
}

/**
 * Render the supported Org text subset as structured blocks and inline nodes.
 * Unknown Org constructs are retained as plain paragraph text.
 */
export function renderOrgTaskText(input: string): OrgTaskTextBlock[] {
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const roots: OrgTaskTextBlock[] = [];
  const headingStack: Array<Extract<OrgTaskTextBlock, { type: 'heading' }>> = [];
  const currentBlocks = (): OrgTaskTextBlock[] => headingStack.length
    ? headingStack[headingStack.length - 1].children
    : roots;
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index++; continue; }

    const heading = HEADING.exec(line);
    if (heading) {
      const block: Extract<OrgTaskTextBlock, { type: 'heading' }> = {
        type: 'heading', level: heading[1].length, title: heading[2], children: [],
      };
      while (headingStack.length && headingStack[headingStack.length - 1].level >= block.level) headingStack.pop();
      (headingStack.length ? headingStack[headingStack.length - 1].children : roots).push(block);
      headingStack.push(block);
      index++;
      continue;
    }

    const src = BEGIN_SRC.exec(line);
    if (src) {
      const body: string[] = [];
      index++;
      while (index < lines.length && !/^\s*#\+end_src\s*$/i.test(lines[index])) body.push(lines[index++]);
      if (index < lines.length) index++;
      currentBlocks().push({ type: 'source', language: src[1]?.trim() ?? '', text: body.join('\n') });
      continue;
    }

    if (/^\s*:PROPERTIES:\s*$/i.test(line)) {
      const properties: Array<{ name: string; value: string }> = [];
      let cursor = index + 1;
      while (cursor < lines.length && !/^\s*:END:\s*$/i.test(lines[cursor])) {
        const property = /^\s*:([^:]+):\s*(.*)$/.exec(lines[cursor]);
        if (property) properties.push({ name: property[1], value: property[2] });
        else if (lines[cursor].trim()) properties.push({ name: '', value: lines[cursor] });
        cursor++;
      }
      if (cursor < lines.length) cursor++;
      currentBlocks().push({ type: 'property-drawer', properties, collapsed: true });
      index = cursor;
      continue;
    }

    if (listMatch(line)) {
      const parsed = parseList(lines, index);
      currentBlocks().push(parsed.block);
      index = parsed.next;
      continue;
    }

    const genericBlock = BEGIN_BLOCK.exec(line);
    if (genericBlock) {
      const raw = [line];
      index++;
      const endPattern = new RegExp(`^\\s*#\\+end_${genericBlock[1]}\\s*$`, 'i');
      while (index < lines.length) {
        raw.push(lines[index]);
        if (endPattern.test(lines[index++])) break;
      }
      currentBlocks().push({ type: 'paragraph', children: [{ type: 'text', text: raw.join('\n') }] });
      continue;
    }

    const paragraph: string[] = [line];
    index++;
    while (index < lines.length && lines[index].trim() && !HEADING.test(lines[index]) &&
      !listMatch(lines[index]) && !BEGIN_SRC.test(lines[index]) &&
      !/^\s*:PROPERTIES:\s*$/i.test(lines[index]) && !BEGIN_BLOCK.test(lines[index])) {
      paragraph.push(lines[index++]);
    }
    currentBlocks().push({ type: 'paragraph', children: parseOrgTaskInline(paragraph.join('\n')) });
  }
  return roots;
}
