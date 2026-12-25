import type { Heading } from '../parsers/org-structure.js';
import { OrgDocument, readOrgPropertyDrawer } from '../parsers/org-structure.js';
import { parseOrgHeadlineTags } from '../org-task-dependencies.js';

export const RESEARCH_TYP_TODO_DIRECTIVE = 'TYP_TODO';
export const RESEARCH_TYP_TODO_VALUE = 'QUESTION DEF AXIOM HYP EXP OBS LEMMA CONC JUDGMENT';

export const RESEARCH_ENTITY_TYPES = [
  'QUESTION',
  'DEF',
  'AXIOM',
  'HYP',
  'EXP',
  'OBS',
  'LEMMA',
  'CONC',
  'JUDGMENT',
] as const;

export type ResearchEntityType = (typeof RESEARCH_ENTITY_TYPES)[number];

export const RESEARCH_ENTITY_TYPE_SET: ReadonlySet<string> = new Set(RESEARCH_ENTITY_TYPES);

const RESEARCH_TYPE_FIELDS: Record<ResearchEntityType, { required: readonly string[]; optional: readonly string[] }> = {
  QUESTION: { required: ['DOMAIN_ID', 'QUESTION', 'METRIC_REF', 'STOP_CONDITION', 'VERSION'], optional: [] },
  DEF: { required: [], optional: [] },
  AXIOM: { required: [], optional: [] },
  HYP: { required: ['STATE', 'QUESTION'], optional: ['AUTHOR_ID', 'FROM'] },
  EXP: { required: ['STATE', 'HYP'], optional: ['AUTHOR_ID', 'VARIABLE'] },
  OBS: { required: ['ATTR', 'OBSERVED_AT'], optional: ['AUTHOR_ID', 'EXP', 'VERSION'] },
  LEMMA: { required: [], optional: ['FROM', 'ASSUMES'] },
  CONC: { required: [], optional: ['AUTHOR_ID', 'HYP', 'FROM', 'ANSWER_FOR', 'ANSWER_KIND'] },
  JUDGMENT: { required: ['JUDGE_KIND', 'JUDGE_ID', 'TARGET'], optional: ['VERDICT', 'EVIDENCE', 'REVIEW_OF'] },
};

const COMMON_REQUIRED_FIELDS = ['ID', 'SCOPE'] as const;
const COMMON_OPTIONAL_FIELDS = ['SOURCE', 'AUTHOR_ID', 'READERS'] as const;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export const RESEARCH_SOURCE_REPO_REGEX = /^repo:[^:]+:.+@\S+$/u;
export const RESEARCH_SOURCE_ARTIFACT_REGEX = /^artifact:[^:@]+@\S+$/u;

export type ResearchSourceKind = 'repo' | 'artifact';

export interface ResearchSource {
  kind: ResearchSourceKind;
  name: string;
  target: string;
  commitOrVersion: string;
}

/** Parses the closed SOURCE grammar; free text and empty values are not sources. */
export function parseResearchSource(value: string): ResearchSource | undefined {
  const repo = RESEARCH_SOURCE_REPO_REGEX.exec(value);
  if (repo) {
    const body = value.slice('repo:'.length);
    const nameEnd = body.indexOf(':');
    const at = body.lastIndexOf('@');
    return {
      kind: 'repo',
      name: body.slice(0, nameEnd),
      target: body.slice(nameEnd + 1, at),
      commitOrVersion: body.slice(at + 1),
    };
  }
  const artifact = RESEARCH_SOURCE_ARTIFACT_REGEX.exec(value);
  if (!artifact) return undefined;
  const body = value.slice('artifact:'.length);
  const at = body.indexOf('@');
  return { kind: 'artifact', name: body.slice(0, at), target: '', commitOrVersion: body.slice(at + 1) };
}

export interface ResearchRecord {
  type: ResearchEntityType;
  uuid: string;
  title: string;
  scope: string[];
  readers: string[];
  source?: ResearchSource;
  properties: Readonly<Record<string, string>>;
  line: number;
}

export interface ResearchDomainMetadata {
  domainId: string;
  domainVersion: string;
  domainScope: string;
  domainReaders: string[];
  line: number;
}

export interface ResearchOrgDocument {
  sourcePath: string;
  domain?: ResearchDomainMetadata;
  records: ResearchRecord[];
}

export class ResearchOrgParseError extends Error {
  readonly sourcePath: string;
  readonly line: number;

  constructor(sourcePath: string, line: number, detail: string) {
    super(`${sourcePath}:${line}: ${detail}`);
    this.name = 'ResearchOrgParseError';
    this.sourcePath = sourcePath;
    this.line = line;
  }
}

const TYP_TODO_DECLARATION_REGEX = /^[ \t]*#\+TYP_TODO:[ \t]*(\S.*)$/;

const NATIVE_TASK_KEYWORD_SET: ReadonlySet<string> = new Set(['TODO', 'DOING', 'VERIFY', 'WAITING', 'DONE', 'CANCELLED', 'ABORTED']);

/**
 * True when the content declares a file-level TYP_TODO research typing header
 * before the first heading. Shared with the task parser so its isolation rule
 * and the research parser agree on one grammar.
 */
export function hasResearchTypTodoDeclaration(content: string): boolean {
  for (const line of content.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    if (/^(\*+)[ \t]+\S/.test(line)) return false;
    if (TYP_TODO_DECLARATION_REGEX.test(line)) return true;
  }
  return false;
}

function parseListValue(key: string, value: string, sourcePath: string, line: number): string[] {
  const items = value.split(',').map((item) => item.trim()).filter(Boolean);
  if (items.length === 0) {
    throw new ResearchOrgParseError(sourcePath, line, `:${key}: must list at least one comma-separated value`);
  }
  return items;
}

function parseDomainMetadata(
  doc: OrgDocument,
  sourcePath: string,
  firstHeadingIndex: number
): ResearchDomainMetadata | undefined {
  const metadataKeys = ['DOMAIN_ID', 'DOMAIN_VERSION', 'DOMAIN_SCOPE', 'DOMAIN_READERS'] as const;
  const domainKeywords = doc.keywords.filter((keyword) => keyword.key.startsWith('DOMAIN_'));
  if (domainKeywords.length === 0) return undefined;
  const unknownDomainKeys = [...new Set(domainKeywords.map((keyword) => keyword.key))]
    .filter((key) => !metadataKeys.includes(key as typeof metadataKeys[number]));
  if (unknownDomainKeys.length > 0) {
    throw new ResearchOrgParseError(
      sourcePath,
      domainKeywords[0].line,
      `unknown file-level Domain metadata: ${unknownDomainKeys.join(', ')} (allowed ${metadataKeys.join(', ')})`
    );
  }

  const entriesByKey = new Map<string, OrgDocument['keywords']>();
  for (const keyword of domainKeywords) {
    entriesByKey.set(keyword.key, [...entriesByKey.get(keyword.key) ?? [], keyword]);
  }

  const entries = metadataKeys.flatMap((key) => entriesByKey.get(key) ?? []);
  const firstLine = Math.min(...entries.map((entry) => entry.line));
  const isUniqueAndFileLevel = metadataKeys.every((key) => {
    const entries = entriesByKey.get(key) ?? [];
    return entries.length === 1 && entries[0].index < firstHeadingIndex;
  });
  if (!isUniqueAndFileLevel) {
    throw new ResearchOrgParseError(
      sourcePath,
      firstLine,
      'file-level Domain metadata requires exactly one #+DOMAIN_ID:, #+DOMAIN_VERSION:, #+DOMAIN_SCOPE: and #+DOMAIN_READERS: declaration before the first heading'
    );
  }

  const [domainId, domainVersion, domainScope, domainReaders] = metadataKeys.map((key) => entriesByKey.get(key)![0]);
  if (!UUID_REGEX.test(domainId.value)) {
    throw new ResearchOrgParseError(sourcePath, domainId.line, `#+DOMAIN_ID: '${domainId.value}' is not a UUID`);
  }
  if (domainVersion.value === '' || domainScope.value === '') {
    throw new ResearchOrgParseError(
      sourcePath,
      domainId.line,
      `#+DOMAIN_VERSION: and #+DOMAIN_SCOPE: must not be empty`
    );
  }

  return {
    domainId: domainId.value,
    domainVersion: domainVersion.value,
    domainScope: domainScope.value,
    domainReaders: parseListValue('DOMAIN_READERS', domainReaders.value, sourcePath, domainReaders.line),
    line: domainId.line,
  };
}

function validateRecordProperties(
  record: ResearchRecord,
  sourcePath: string,
  domainId: string | undefined
): void {
  const fail = (detail: string): never => {
    throw new ResearchOrgParseError(sourcePath, record.line, detail);
  };
  const { required, optional } = RESEARCH_TYPE_FIELDS[record.type];
  const allowed = new Set([...COMMON_REQUIRED_FIELDS, ...COMMON_OPTIONAL_FIELDS, ...required, ...optional]);
  for (const key of Object.keys(record.properties)) {
    if (!allowed.has(key)) {
      fail(`unknown property :${key}: on ${record.type} record '${record.uuid}'`);
    }
  }
  for (const key of [...COMMON_REQUIRED_FIELDS, ...required]) {
    const value = record.properties[key];
    if (value === undefined || value === '') {
      fail(`missing required :${key}: on ${record.type} record '${record.uuid}'`);
    }
  }
  if (!UUID_REGEX.test(record.properties.ID ?? '')) {
    fail(`:ID: '${record.properties.ID}' on ${record.type} record is not a UUID`);
  }
  if (record.type === 'QUESTION') {
    if (record.title === '') {
      fail(`QUESTION record requires a display title`);
    }
    if (domainId === undefined) {
      fail(`QUESTION record '${record.uuid}' requires file-level #+DOMAIN_ID: metadata`);
    }
    if (record.properties.DOMAIN_ID !== domainId) {
      fail(`:DOMAIN_ID: '${record.properties.DOMAIN_ID}' on QUESTION '${record.uuid}' does not match file-level #+DOMAIN_ID: '${domainId}'`);
    }
  }
  const sourceValue = record.properties.SOURCE;
  if (sourceValue !== undefined && sourceValue !== '') {
    const source = parseResearchSource(sourceValue);
    if (!source) {
      fail(`:SOURCE: '${sourceValue}' on ${record.type} record '${record.uuid}' must match repo:<repo-name>:<path>@<commit> or artifact:<artifact-id>@<version>`);
    }
  }
}

export function parseResearchOrgDocument(content: string, sourcePath: string): ResearchOrgDocument {
  const doc = new OrgDocument(content);
  const declarations = doc.keywords.filter((entry) => entry.key === RESEARCH_TYP_TODO_DIRECTIVE);
  const firstHeadingIndex = doc.roots[0]?.index ?? doc.lines.length;
  if (declarations.length === 0 || declarations[0].index >= firstHeadingIndex) {
    throw new ResearchOrgParseError(
      sourcePath,
      declarations[0]?.line ?? 1,
      `research document must declare #+${RESEARCH_TYP_TODO_DIRECTIVE}: ${RESEARCH_TYP_TODO_VALUE} before the first heading`
    );
  }
  if (declarations.length > 1) {
    throw new ResearchOrgParseError(
      sourcePath,
      declarations[1].line,
      `duplicate #+${RESEARCH_TYP_TODO_DIRECTIVE} declaration (first defined at line ${declarations[0].line})`
    );
  }
  const tokens = declarations[0].value.split(/[\s|]+/).filter(Boolean);
  const unknownTokens = tokens.filter((token) => !RESEARCH_ENTITY_TYPE_SET.has(token));
  if (unknownTokens.length > 0) {
    throw new ResearchOrgParseError(
      sourcePath,
      declarations[0].line,
      `unknown research type keywords in #+${RESEARCH_TYP_TODO_DIRECTIVE}: ${unknownTokens.join(', ')} (expected ${RESEARCH_TYP_TODO_VALUE})`
    );
  }

  const domain = parseDomainMetadata(doc, sourcePath, firstHeadingIndex);

  const records: ResearchRecord[] = [];
  const seen = new Map<string, number>();
  const visit = (headings: Heading[]): void => {
    for (const heading of headings) {
      const match = /^(\S+)(?:[ \t]+(.*))?$/.exec(heading.title);
      if (match && NATIVE_TASK_KEYWORD_SET.has(match[1])) {
        throw new ResearchOrgParseError(
          sourcePath,
          heading.index + 1,
          `research file must not use the native task keyword ${match[1]} at line ${heading.index + 1}`
        );
      }
      if (match?.[1] === 'DOMAIN') {
        throw new ResearchOrgParseError(
          sourcePath,
          heading.index + 1,
          'Domain is file-level metadata and must not be used as a record type'
        );
      }
      if (match && RESEARCH_ENTITY_TYPE_SET.has(match[1])) {
        const duplicateKeyword = /^\S+/.exec(match[2] ?? '');
        if (duplicateKeyword && RESEARCH_ENTITY_TYPE_SET.has(duplicateKeyword[0])) {
          throw new ResearchOrgParseError(
            sourcePath,
            heading.index + 1,
            `duplicate type declaration at line ${heading.index + 1}: both ${match[1]} and ${duplicateKeyword[0]} are research type keywords`
          );
        }
        const { title } = parseOrgHeadlineTags(match[2] ?? '', sourcePath, heading.index + 1);
        const drawer = readOrgPropertyDrawer(doc, heading);
        if (drawer?.duplicates.length) {
          throw new ResearchOrgParseError(
            sourcePath,
            heading.index + 1,
            `duplicate property keys on ${match[1]} record: ${drawer.duplicates.join(', ')}`
          );
        }
        if (!drawer || !drawer.closed) {
          throw new ResearchOrgParseError(
            sourcePath,
            heading.index + 1,
            `${match[1]} record '${title}' requires a closed :PROPERTIES: drawer`
          );
        }
        const properties: Record<string, string> = {};
        for (const property of drawer.properties) {
          properties[property.key] = property.value;
        }
        const record: ResearchRecord = {
          type: match[1] as ResearchEntityType,
          uuid: properties.ID ?? '',
          title,
          scope: [],
          readers: [],
          properties,
          line: heading.index + 1,
        };
        validateRecordProperties(record, sourcePath, domain?.domainId);
        record.scope = parseListValue('SCOPE', properties.SCOPE, sourcePath, record.line);
        record.readers =
          properties.READERS === undefined
            ? []
            : parseListValue('READERS', properties.READERS, sourcePath, record.line);
        const previous = seen.get(record.uuid);
        if (previous !== undefined) {
          throw new ResearchOrgParseError(
            sourcePath,
            record.line,
            `duplicate record UUID ${record.uuid} (first defined at line ${previous})`
          );
        }
        seen.set(record.uuid, record.line);
        records.push(record);
      }
      visit(heading.children);
    }
  };
  visit(doc.roots);

  return { sourcePath, domain, records };
}
