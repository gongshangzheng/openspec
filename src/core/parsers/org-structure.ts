import type { Change, Requirement, Spec } from '../schemas/index.js';
import type { DeltaPlan, RequirementBlock } from './requirement-blocks.js';

export interface Heading {
  level: number;
  title: string;
  index: number;
  end: number;
  children: Heading[];
}

const operations = ['added', 'modified', 'removed', 'renamed'] as const;
const requirementName = (title: string) => /^Requirement:[ \t]*(\S.*)$/i.exec(title)?.[1];
const scenarioName = (title: string) => /^Scenario:[ \t]*(\S.*)$/i.exec(title)?.[1];
const constraintName = (title: string) => /^Constraint:[ \t]*(\S.*)$/i.exec(title)?.[1];
const blockName = (title: string) => {
  const requirement = requirementName(title);
  if (requirement) return requirement;
  const constraint = constraintName(title);
  return constraint ? `Constraint: ${constraint}` : undefined;
};
export const REVIEW_SECTION_TITLES = new Set([
  'constraints',
  'known information',
  'authorization needs',
  'acceptance',
]);

export interface OrgDrawerProperty {
  key: string;
  value: string;
  line: number;
  rawLine: string;
}

export const REVIEW_PROPERTY_KEYS = [
  'KNOWN_INFORMATION',
  'AUTHORIZATION_NEEDS',
  'ACCEPTANCE',
  'REVIEW_KIND',
  'KNOWLEDGE_SOURCE',
] as const;

export interface OrgPropertyDrawer {
  start: number;
  end: number;
  closed: boolean;
  properties: OrgDrawerProperty[];
  duplicates: string[];
}

export interface OrgKeyword {
  key: string;
  value: string;
  index: number;
  line: number;
}

export class OrgDocument {
  readonly lines: string[];
  readonly visible: string[] = [];
  readonly keywords: OrgKeyword[] = [];
  readonly roots: Heading[] = [];

  constructor(content: string) {
    this.lines = content.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
    const stack: Heading[] = [];
    let block: string | undefined;
    for (const [index, line] of this.lines.entries()) {
      if (block) {
        if (line.trim().toLowerCase() === `#+end_${block}`) block = undefined;
        this.visible.push('');
        continue;
      }
      const start = /^[ \t]*#\+begin_(src|example)(?:[ \t]|$)/i.exec(line);
      if (start) {
        block = start[1].toLowerCase();
        this.visible.push('');
        continue;
      }
      const keyword = /^[ \t]*#\+([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(line);
      if (keyword) {
        this.keywords.push({
          key: keyword[1].toUpperCase(),
          value: keyword[2].trim(),
          index,
          line: index + 1,
        });
        this.visible.push('');
        continue;
      }
      const hidden = /^[ \t]*#(?:[ \t]|\+|$)/.test(line);
      this.visible.push(hidden ? '' : line);
      if (hidden) continue;
      const heading = /^(\*+)[ \t]+(\S.*)$/.exec(line);
      if (!heading) continue;
      const level = heading[1].length;
      while (stack.length && stack[stack.length - 1].level >= level) {
        stack.pop()!.end = index;
      }
      const item = { level, index, title: heading[2].trimEnd(), end: this.lines.length, children: [] };
      (stack.length ? stack[stack.length - 1].children : this.roots).push(item);
      stack.push(item);
    }
  }

  section(name: string): Heading | undefined {
    return this.roots.find((heading) => heading.level === 1 && heading.title.toLowerCase() === name.toLowerCase());
  }

  body(heading: Heading, lines = this.visible): string {
    return lines.slice(heading.index + 1, heading.children[0]?.index ?? heading.end).join('\n').trim();
  }

  raw(heading: Heading): string {
    return this.lines.slice(heading.index, heading.end).join('\n').trimEnd();
  }

  requirements(section: Heading): OrgRequirementBlock[] {
    return section.children.flatMap((heading) => {
      const name = heading.level === 2 ? blockName(heading.title) : undefined;
      return name ? [{ name, headerLine: this.lines[heading.index], raw: this.raw(heading), line: heading.index + 1 }] : [];
    });
  }
}

interface OrgRequirementBlock extends RequirementBlock { line: number }

export function readOrgPropertyDrawer(
  doc: OrgDocument,
  heading: Heading
): OrgPropertyDrawer | undefined {
  const directEnd = heading.children[0]?.index ?? heading.end;
  let start = heading.index + 1;
  while (start < directEnd && doc.visible[start].trim() === '') start++;
  if (start >= directEnd || !/^\s*:PROPERTIES:\s*$/i.test(doc.visible[start])) return undefined;

  const properties: OrgDrawerProperty[] = [];
  const duplicates: string[] = [];
  const seen = new Set<string>();
  let closed = false;
  let end = directEnd;
  for (let index = start + 1; index < directEnd; index++) {
    if (/^\s*:END:\s*$/i.test(doc.visible[index])) {
      closed = true;
      end = index;
      break;
    }
    const match = /^\s*:([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(doc.visible[index]);
    if (!match) continue;
    const key = match[1].toUpperCase();
    if (seen.has(key)) {
      duplicates.push(key);
      continue;
    }
    seen.add(key);
    properties.push({ key, value: match[2].trim(), line: index + 1, rawLine: doc.lines[index] });
  }

  return { start, end, closed, properties, duplicates };
}

export function readOrgRequirement(raw: string) {
  const doc = new OrgDocument(raw);
  const heading = doc.roots[0];
  if (!heading) throw new Error('Org requirement block must start with a heading');
  const drawer = readOrgPropertyDrawer(doc, heading);
  const scenarios = heading.children.flatMap((child) => {
    const name = child.level === 3 ? scenarioName(child.title) : undefined;
    const scenarioDrawer = readOrgPropertyDrawer(doc, child);
    const scenarioVisible = doc.visible
      .slice(child.index + 1, child.end)
      .map((line, offset) => ({ line, index: child.index + 1 + offset }))
      .filter(({ index }) => !scenarioDrawer || index < scenarioDrawer.start || index > scenarioDrawer.end)
      .map(({ line }) => line);
    if (!name || !scenarioVisible.some((step) => step.trim())) return [];
    return [{
      name,
      line: child.index + 1,
      rawText: doc.lines.slice(child.index + 1, child.end).join('\n').trim(),
      properties: scenarioDrawer,
      hasTrigger: scenarioVisible.some((step) => /^[ \t]*[-+][ \t]+\*(?:WHEN|GIVEN)\*[ \t]+\S/i.test(step)),
      hasOutcome: scenarioVisible.some((step) => /^[ \t]*[-+][ \t]+\*THEN\*[ \t]+\S/i.test(step)),
    }];
  });
  const bodyEnd = heading.children[0]?.index ?? heading.end;
  const text = doc.visible
    .slice(heading.index + 1, bodyEnd)
    .map((line, offset) => ({ line, index: heading.index + 1 + offset }))
    .filter(({ index }) => !drawer || index < drawer.start || index > drawer.end)
    .map(({ line }) => line)
    .join('\n')
    .trim();
  return { text, scenarios, properties: drawer };
}

export function orgBlockToRequirement(block: RequirementBlock): Requirement {
  const { text, scenarios } = readOrgRequirement(block.raw);
  return { name: block.name, text, scenarios: scenarios.map(({ name, rawText }) => ({ name, rawText })) };
}

export function readOrgMainSpec(content: string, name: string) {
  const doc = new OrgDocument(content);
  const purpose = doc.section('Purpose');
  const overview = purpose && doc.body(purpose);
  if (!overview) throw new Error('Spec must have a Purpose section');
  const section = doc.section('Requirements');
  if (!section) throw new Error('Spec must have a Requirements section');
  const blocks = doc.requirements(section);
  const spec: Spec = {
    name,
    overview,
    requirements: blocks.map(orgBlockToRequirement),
    metadata: { version: '1.0.0', format: 'openspec' },
  };
  return { spec, blocks, purposeLine: purpose.index + 1 };
}

export function readOrgProposal(content: string, name: string): Change {
  const doc = new OrgDocument(content);
  const whySection = doc.section('Why');
  const whatSection = doc.section('What Changes');
  const why = whySection && doc.body(whySection);
  const whatChanges = whatSection && doc.body(whatSection);
  if (!why) throw new Error('Change must have a Why section');
  if (!whatChanges) throw new Error('Change must have a What Changes section');
  return { name, why, whatChanges, deltas: [], metadata: { version: '1.0.0', format: 'openspec-change' } };
}

export function readOrgDelta(content: string): DeltaPlan & {
  added: OrgRequirementBlock[];
  modified: OrgRequirementBlock[];
  removedBlocks: OrgRequirementBlock[];
  unsupportedReviewSections: Array<{ section: string; line: number }>;
  misplacedConstraints: Array<{ name: string; section: string | null; line: number }>;
} {
  const doc = new OrgDocument(content);
  const plan: ReturnType<typeof readOrgDelta> = {
    added: [], modified: [], removed: [], removedBlocks: [], renamed: [],
    unpairedRenames: [], orphanedRequirements: [], unappliedContent: [],
    skippedHeaders: [], hasFrontmatter: false,
    sectionPresence: { added: false, modified: false, removed: false, renamed: false },
    unsupportedReviewSections: [], misplacedConstraints: [],
  };
  for (const section of doc.roots) {
    const operation = section.level === 1 && operations.find((key) => section.title.toLowerCase() === `${key} requirements`);
    if (!operation) {
      const normalizedTitle = section.title.trim().toLowerCase().replace(/\s+/g, ' ');
      if (section.level === 1 && normalizedTitle !== 'purpose') {
        plan.unsupportedReviewSections.push({ section: section.title, line: section.index + 1 });
      }
      const orphaned = section.level === 1 ? doc.requirements(section) : [];
      const name = section.level === 2 ? blockName(section.title) : undefined;
      if (name) plan.orphanedRequirements.push({ name, section: null, line: section.index + 1 });
      if (section.level === 2 && constraintName(section.title)) {
        plan.misplacedConstraints.push({
          name: constraintName(section.title)!,
          section: null,
          line: section.index + 1,
        });
      }
      for (const block of orphaned) {
        plan.orphanedRequirements.push({ name: block.name, section: section.title, line: block.line });
      }
      if (section.level === 1) {
        for (const child of section.children) {
          const constraint = child.level === 2 ? constraintName(child.title) : undefined;
          if (constraint) {
            plan.misplacedConstraints.push({ name: constraint, section: section.title, line: child.index + 1 });
          }
        }
      }
      continue;
    }
    plan.sectionPresence[operation] = true;
    if (operation === 'renamed') {
      let pending: { side: 'FROM'; name: string; line: number } | undefined;
      for (let index = section.index + 1; index < section.end; index++) {
        const match = /^[ \t]*[-+][ \t]+(FROM|TO):[ \t]*(\S.*)$/i.exec(doc.visible[index]);
        if (!match) continue;
        const rawName = match[2].trim().replace(/^([~=])(.*)\1$/, '$2');
        const constraintTarget = /^\*\*[ \t]+Constraint:[ \t]*(\S.*)$/i.exec(rawName)?.[1];
        const name = constraintTarget
          ? `Constraint: ${constraintTarget}`
          : rawName.replace(/^\*\*[ \t]+Requirement:[ \t]*/i, '');
        if (match[1].toUpperCase() === 'FROM') {
          if (pending) plan.unpairedRenames.push(pending);
          pending = { side: 'FROM', name, line: index + 1 };
        } else if (pending) {
          plan.renamed.push({ from: pending.name, to: name });
          pending = undefined;
        } else {
          plan.unpairedRenames.push({ side: 'TO', name, line: index + 1 });
        }
      }
      if (pending) plan.unpairedRenames.push(pending);
      continue;
    }
    const blocks = doc.requirements(section);
    for (const child of section.children) {
      if (child.level === 2 && !blockName(child.title)) {
        plan.skippedHeaders.push({ header: child.title, section: section.title, line: child.index + 1 });
      }
    }
    if (operation === 'removed') {
      plan.removedBlocks.push(...blocks);
      plan.removed.push(...blocks.map(({ name }) => name));
    } else {
      plan[operation].push(...blocks);
    }
  }
  return plan;
}
