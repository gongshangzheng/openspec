import { describe, expect, it } from 'vitest';
import { renderOrgTaskText } from '../../src/core/org-task-text-render.js';

describe('renderOrgTaskText', () => {
  it('renders headings with nested subheadings', () => {
    expect(renderOrgTaskText('* Summary\nText\n** Evidence\nDetails')).toEqual([
      {
        type: 'heading', level: 1, title: 'Summary', children: [
          { type: 'paragraph', children: [{ type: 'text', text: 'Text' }] },
          { type: 'heading', level: 2, title: 'Evidence', children: [
            { type: 'paragraph', children: [{ type: 'text', text: 'Details' }] },
          ] },
        ],
      },
    ]);
  });

  it('renders ordered and unordered nested lists as structured blocks', () => {
    const [block] = renderOrgTaskText('- outer\n  - nested\n  - sibling\n1. ordered') as Array<{
      type: string; items: Array<{ children: unknown[]; childrenBlocks: Array<{ type: string; items: unknown[] }> }>;
    }>;
    expect(block.type).toBe('list');
    expect(block.items).toHaveLength(1);
    expect(block.items[0].childrenBlocks[0].type).toBe('list');
    expect(block.items[0].childrenBlocks[0].items).toHaveLength(2);
    expect(renderOrgTaskText('1. ordered')[0]).toMatchObject({ type: 'list', ordered: true });
  });

  it('parses inline code, monospace, bold, italic, and safe links', () => {
    expect(renderOrgTaskText('~code~ =mono= *bold* /italic/ [[https://example.test/a][web]] [[http://example.test][plain]] [[../relative/path][relative]]'))
      .toEqual([{
        type: 'paragraph', children: [
          { type: 'code', text: 'code' }, { type: 'text', text: ' ' },
          { type: 'code', text: 'mono' }, { type: 'text', text: ' ' },
          { type: 'bold', children: [{ type: 'text', text: 'bold' }] }, { type: 'text', text: ' ' },
          { type: 'italic', children: [{ type: 'text', text: 'italic' }] }, { type: 'text', text: ' ' },
          { type: 'link', text: 'web', href: 'https://example.test/a' }, { type: 'text', text: ' ' },
          { type: 'link', text: 'plain', href: 'http://example.test' }, { type: 'text', text: ' ' },
          { type: 'link', text: 'relative', href: '../relative/path' },
        ],
      }]);
  });

  it('degrades unsafe protocol links to their display text', () => {
    expect(renderOrgTaskText('See [[javascript:alert(1)][click me]] now')).toEqual([
      { type: 'paragraph', children: [{ type: 'text', text: 'See click me now' }] },
    ]);
    expect(renderOrgTaskText('[[data:text/html,hi]]')).toEqual([
      { type: 'paragraph', children: [{ type: 'text', text: 'data:text/html,hi' }] },
    ]);
  });

  it('renders source blocks and collapsed property drawers', () => {
    expect(renderOrgTaskText('#+begin_src ts\nconst x = 1;\n#+end_src\n:PROPERTIES:\n:ID: abc\n:FILES: src/a.ts\n:END:'))
      .toEqual([
        { type: 'source', language: 'ts', text: 'const x = 1;' },
        { type: 'property-drawer', properties: [{ name: 'ID', value: 'abc' }, { name: 'FILES', value: 'src/a.ts' }], collapsed: true },
      ]);
  });

  it('preserves tables, footnotes, macros, and other unsupported blocks verbatim', () => {
    const text = '| a | b |\n|---+---|\n[fn:note] text\n{{{macro}}}\n#+begin_quote\nquoted\n#+end_quote';
    expect(renderOrgTaskText(text)).toEqual([
      { type: 'paragraph', children: [{ type: 'text', text: '| a | b |\n|---+---|\n[fn:note] text\n{{{macro}}}' }] },
      { type: 'paragraph', children: [{ type: 'text', text: '#+begin_quote\nquoted\n#+end_quote' }] },
    ]);
  });

  it('is deterministic, returns no markup strings, and preserves untrusted text as data', () => {
    const input = '* <script>alert("x")</script>\nRaw <b>tag</b> & text';
    const first = renderOrgTaskText(input);
    expect(renderOrgTaskText(input)).toEqual(first);
    expect(JSON.stringify(first)).not.toContain('"html"');
    expect(JSON.stringify(first)).not.toContain('"<p>');
    expect(first).toEqual([
      { type: 'heading', level: 1, title: '<script>alert("x")</script>', children: [
        { type: 'paragraph', children: [{ type: 'text', text: 'Raw <b>tag</b> & text' }] },
      ] },
    ]);
  });
});
