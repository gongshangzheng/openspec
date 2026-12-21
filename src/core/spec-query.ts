import { promises as fs } from 'fs';
import path from 'path';

import { OrgDocument } from './parsers/org-structure.js';
import { discoverSpecFiles } from '../utils/spec-discovery.js';

export interface SpecListItem {
  /** Capability path relative to the specs root, forward-slash separated on every platform. */
  id: string;
  /** Absolute path of the spec.org file. */
  specFile: string;
  /** Value of the #+TITLE keyword, or the capability path when the file declares none. */
  title: string;
}

export interface SpecSearchHit {
  id: string;
  specFile: string;
  /** 1-based line number inside specFile. */
  line: number;
  /** Trimmed text of the matching line. */
  excerpt: string;
}

function titleOf(doc: OrgDocument, id: string): string {
  return doc.keywords.find((keyword) => keyword.key === 'TITLE')?.value || id;
}

export async function listSpecs(specsDir: string): Promise<SpecListItem[]> {
  const discovered = await discoverSpecFiles(path.resolve(specsDir), 'spec.org');
  return Promise.all(
    discovered.map(async ({ id, specFile }) => {
      const content = await fs.readFile(specFile, 'utf-8');
      return { id, specFile, title: titleOf(new OrgDocument(content), id) };
    }),
  );
}

export async function searchSpecs(specsDir: string, query: string): Promise<SpecSearchHit[]> {
  const needle = query.trim().toLowerCase();
  if (!needle) throw new Error('Search query must not be empty.');
  const discovered = await discoverSpecFiles(path.resolve(specsDir), 'spec.org');
  const hits: SpecSearchHit[] = [];
  for (const { id, specFile } of discovered) {
    const content = await fs.readFile(specFile, 'utf-8');
    const { lines } = new OrgDocument(content);
    for (const [index, line] of lines.entries()) {
      if (!line.toLowerCase().includes(needle)) continue;
      hits.push({ id, specFile, line: index + 1, excerpt: line.trim() });
    }
  }
  return hits;
}
