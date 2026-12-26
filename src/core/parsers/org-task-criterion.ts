import { posix } from 'node:path';

export const ORG_TASK_CRITERIA_SECTION = 'Criteria';
export const ORG_TASK_EVIDENCES_SECTION = 'Evidences';
export const LEGACY_ENTRY_TITLE_PREFIX_PATTERN = /^(?:Criterion|Evidence):/i;

export type OrgTaskCriterionVerifier =
  | { kind: 'intelligence' }
  | { kind: 'script'; path: string };

export interface OrgTaskCriterion {
  id: string;
  slug: string;
  title: string;
  body: string;
  line: number;
  verifier: OrgTaskCriterionVerifier;
  input?: Record<string, unknown>;
}

export interface OrgTaskEvidenceMaterial {
  id: string;
  slug: string;
  title: string;
  body: string;
  line: number;
}

export interface OrgTaskEntryProperties {
  id: string;
  slug: string;
  title: string;
  properties: Map<string, { value: string; line: number }>;
}

export class OrgTaskCriterionParseError extends Error {
  readonly sourcePath: string;
  readonly line: number;
  readonly detail: string;

  constructor(sourcePath: string, line: number, detail: string) {
    super(`${sourcePath}:${line}: ${detail}`);
    this.name = 'OrgTaskCriterionParseError';
    this.sourcePath = sourcePath;
    this.line = line;
    this.detail = detail;
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

class DuplicateKeyJsonParser {
  private position = 0;

  constructor(private readonly value: string) {}

  private error(detail: string): never {
    throw new Error(detail);
  }

  private skipWhitespace(): void {
    while (/\s/.exec(this.value[this.position] ?? '')) this.position += 1;
  }

  private string(): string {
    const match = /"((?:\\.|[^"\\])*)"/y.exec(this.value.slice(this.position));
    if (!match) this.error('invalid JSON string');
    this.position += match[0].length;
    return JSON.parse(match[0]) as string;
  }

  private object(): Record<string, unknown> {
    this.position += 1;
    const result: Record<string, unknown> = {};
    this.skipWhitespace();
    if (this.value[this.position] === '}') {
      this.position += 1;
      return result;
    }
    while (true) {
      this.skipWhitespace();
      if (this.value[this.position] !== '"') this.error('expected JSON object key');
      const key = this.string();
      if (Object.hasOwn(result, key)) this.error(`duplicate JSON key '${key}'`);
      this.skipWhitespace();
      if (this.value[this.position] !== ':') this.error("expected ':' after JSON key");
      this.position += 1;
      Object.defineProperty(result, key, {
        value: this.value_(),
        enumerable: true,
        writable: true,
        configurable: true,
      });
      this.skipWhitespace();
      const token = this.value[this.position];
      if (token === ',') {
        this.position += 1;
        continue;
      }
      if (token === '}') {
        this.position += 1;
        return result;
      }
      this.error("expected ',' or '}' in JSON object");
    }
  }

  private array(): unknown[] {
    this.position += 1;
    const result: unknown[] = [];
    this.skipWhitespace();
    if (this.value[this.position] === ']') {
      this.position += 1;
      return result;
    }
    while (true) {
      result.push(this.value_());
      this.skipWhitespace();
      const token = this.value[this.position];
      if (token === ',') {
        this.position += 1;
        continue;
      }
      if (token === ']') {
        this.position += 1;
        return result;
      }
      this.error("expected ',' or ']' in JSON array");
    }
  }

  private value_(): unknown {
    this.skipWhitespace();
    const token = this.value[this.position];
    if (token === '{') return this.object();
    if (token === '[') return this.array();
    if (token === '"') return this.string();
    const remainder = this.value.slice(this.position);
    const match = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(remainder);
    if (!match) this.error('invalid JSON value');
    this.position += match[0].length;
    return JSON.parse(match[0]) as unknown;
  }

  parse(): unknown {
    const result = this.value_();
    this.skipWhitespace();
    if (this.position !== this.value.length) this.error('trailing JSON content');
    return result;
  }
}

export function parseStrictJsonObject(value: string): Record<string, unknown> {
  const parsed = new DuplicateKeyJsonParser(value).parse();
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('expected a JSON object');
  }
  return parsed as Record<string, unknown>;
}

export function parseCriterionInput(
  value: string,
  sourcePath: string,
  line: number
): Record<string, unknown> {
  if (value === '') {
    throw new OrgTaskCriterionParseError(sourcePath, line, 'Criterion INPUT must not be empty');
  }
  if (/[\r\n]/.test(value)) {
    throw new OrgTaskCriterionParseError(
      sourcePath,
      line,
      'Criterion INPUT must be a single-line JSON object'
    );
  }
  try {
    return parseStrictJsonObject(value);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'JSON parse failed';
    if (detail === 'expected a JSON object') {
      throw new OrgTaskCriterionParseError(sourcePath, line, 'Criterion INPUT must be a JSON object');
    }
    throw new OrgTaskCriterionParseError(sourcePath, line, `invalid Criterion INPUT: ${detail}`);
  }
}

export function parseCriterionVerifier(
  value: string,
  sourcePath: string,
  line: number
): OrgTaskCriterionVerifier {
  if (value === 'intelligence') return { kind: 'intelligence' };
  if (!value.startsWith('script:')) {
    throw new OrgTaskCriterionParseError(
      sourcePath,
      line,
      "invalid Criterion VERIFIER: expected 'script:<path>' or 'intelligence'"
    );
  }
  const scriptPath = value.slice('script:'.length);
  if (
    scriptPath === '' ||
    /[\0\r\n]/.test(scriptPath) ||
    /^[a-zA-Z]:/.test(scriptPath) ||
    posix.isAbsolute(scriptPath) ||
    scriptPath.includes('\\') ||
    scriptPath.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw new OrgTaskCriterionParseError(
      sourcePath,
      line,
      'invalid Criterion VERIFIER script path: expected a relative path inside Scripts/'
    );
  }
  return { kind: 'script', path: scriptPath };
}

export function parseOrgTaskEntryProperties(
  sourcePath: string,
  titleLine: number,
  rawProperties: ReadonlyMap<string, { value: string; line: number }>,
  title: string
): OrgTaskEntryProperties {
  const id = rawProperties.get('ID')?.value ?? '';
  const slug = rawProperties.get('SLUG')?.value ?? '';
  if (!UUID_PATTERN.test(id)) {
    throw new OrgTaskCriterionParseError(
      sourcePath,
      titleLine,
      `entry '${title}' requires a tool-generated lowercase UUID :ID:`
    );
  }
  if (!SLUG_PATTERN.test(slug)) {
    throw new OrgTaskCriterionParseError(
      sourcePath,
      titleLine,
      `entry '${title}' requires a tool-generated :SLUG: matching lowercase letters, numbers, and hyphens`
    );
  }
  if (title.trim() === '' || /[\r\n]/.test(title)) {
    throw new OrgTaskCriterionParseError(
      sourcePath,
      titleLine,
      'entry title must be non-empty and single-line'
    );
  }
  if (LEGACY_ENTRY_TITLE_PREFIX_PATTERN.test(title.trim())) {
    throw new OrgTaskCriterionParseError(
      sourcePath,
      titleLine,
      `entry title '${title}' must not use legacy 'Criterion:' or 'Evidence:' prefix`
    );
  }
  return { id, slug, title, properties: new Map(rawProperties) };
}

export function parseCriterionEntry(
  entry: OrgTaskEntryProperties,
  body: string,
  sourcePath: string
): Omit<OrgTaskCriterion, 'line'> {
  const verifierProperty = entry.properties.get('VERIFIER');
  const inputProperty = entry.properties.get('INPUT');
  if (!verifierProperty) {
    const propertyLine =
      entry.properties.get('SLUG')?.line ?? entry.properties.get('ID')?.line ?? 1;
    throw new OrgTaskCriterionParseError(
      sourcePath,
      propertyLine,
      `Criterion '${entry.slug}' requires :VERIFIER: 'script:<path>' or 'intelligence'`
    );
  }
  const verifier = parseCriterionVerifier(verifierProperty.value, sourcePath, verifierProperty.line);
  if (verifier.kind === 'intelligence' && inputProperty !== undefined) {
    throw new OrgTaskCriterionParseError(
      sourcePath,
      inputProperty.line,
      `intelligence Criterion '${entry.slug}' must not declare :INPUT:`
    );
  }
  const input =
    inputProperty === undefined
      ? undefined
      : parseCriterionInput(inputProperty.value, sourcePath, inputProperty.line);
  return {
    id: entry.id,
    slug: entry.slug,
    title: entry.title,
    body,
    verifier,
    ...(input === undefined ? {} : { input }),
  };
}

export function parseEvidenceEntry(
  entry: OrgTaskEntryProperties,
  body: string,
  sourcePath: string
): Omit<OrgTaskEvidenceMaterial, 'line'> {
  const forbidden = ['VERIFIER', 'INPUT'].find((key) => entry.properties.has(key));
  if (forbidden !== undefined) {
    throw new OrgTaskCriterionParseError(
      sourcePath,
      entry.properties.get(forbidden)?.line ?? 1,
      `Evidence material '${entry.slug}' must not declare :${forbidden}:`
    );
  }
  if (body.trim() === '') {
    throw new OrgTaskCriterionParseError(
      sourcePath,
      entry.properties.get('SLUG')?.line ?? entry.properties.get('ID')?.line ?? 1,
      `Evidence material '${entry.slug}' must have a non-empty body`
    );
  }
  return { id: entry.id, slug: entry.slug, title: entry.title, body };
}

export function generateEntrySlug(title: string, existingSlugs: ReadonlySet<string>): string {
  const normalized = title
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/^-+|-+$/g, '');
  const base = normalized === '' ? 'entry' : normalized;
  let candidate = base;
  let suffix = 2;
  while (existingSlugs.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}
