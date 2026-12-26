import { describe, expect, it } from 'vitest';
import {
  OrgTaskParseError,
  parseOrgTasksDocumentOrEmpty,
  readOrgTasks,
} from '../../../src/core/parsers/org-tasks.js';
import {
  hasResearchTypTodoDeclaration,
  parseResearchOrgDocument,
  parseResearchSource,
  ResearchOrgParseError,
  RESEARCH_TYP_TODO_VALUE,
} from '../../../src/core/research/org-entity-model.js';

const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const DEF_ID = '39f7a233-24dd-4d29-925f-936b3b74439f';
const OBS_ID = '55bda36f-9988-4992-a1c8-48e6f0473ee3';
const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const HYP_ID_IN = `:QUESTION: ${QUESTION_ID}`;
const HYP_BODY = [':PROPERTIES:', `:ID: ${HYP_ID}`, ':STATE: researching', HYP_ID_IN, ':AUTHOR_ID: research-agent@1', ':SCOPE: synthetic-noisy-speech@2026-12', ':READERS: owner,research-agent', ':END:'].join('\n');
const EXP_BODY = [':PROPERTIES:', `:ID: ${EXP_ID}`, ':STATE: planned', `:HYP: ${HYP_ID}`, ':AUTHOR_ID: research-agent@1', ':VARIABLE: attention.cross_frame.enabled false -> true', ':SCOPE: synthetic-noisy-speech@2026-12', ':READERS: owner,research-agent', ':END:'].join('\n');
const QUESTION_BODY = [':PROPERTIES:', `:ID: ${QUESTION_ID}`, `:DOMAIN_ID: ${DOMAIN_ID}`, ':QUESTION: Does disabling cross-frame attention increase WER under the fixed corpus?', ':METRIC_REF: metric-ref-1', ':STOP_CONDITION: Support or refutation reaches the declared sample threshold.', ':VERSION: research-v1', ':SCOPE: synthetic-noisy-speech@2026-12', ':READERS: owner,research-agent', ':END:'].join('\n');
const DEF_BODY = [':PROPERTIES:', `:ID: ${DEF_ID}`, ':SOURCE: repo:asr-eval:docs/evaluation-spec.org@2a0f4baa7dd64ce916f0ba4bc85f0317810a7bd2', ':SCOPE: synthetic-noisy-speech@2026-12', ':READERS: owner,research-agent', ':END:'].join('\n');

function researchDoc(...headings: string[]): string {
  return [`#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`, `#+DOMAIN_ID: ${DOMAIN_ID}`, '#+DOMAIN_VERSION: research-v1', '#+DOMAIN_SCOPE: audio-attention', '#+DOMAIN_READERS: owner,research-agent', '', ...headings].join('\n');
}

describe('file-level TYP_TODO typing', () => {
  it('types a node from its TODO keyword position and keeps title prose out of typing', () => {
    const doc = parseResearchOrgDocument(researchDoc(`** EXP 音频注意力层消融实验\n${EXP_BODY}`), 'topic.org');
    expect(doc.records).toHaveLength(1);
    expect(doc.records[0].type).toBe('EXP');
    expect(doc.records[0].uuid).toBe(EXP_ID);
    expect(doc.records[0].title).toBe('音频注意力层消融实验');
  });

  it('keeps identity stable under hierarchy reshuffling', () => {
    const nested = researchDoc(`*** EXP 音频注意力层消融实验\n${EXP_BODY}`);
    const flat = parseResearchOrgDocument(nested, 'topic.org').records[0];
    const indented = parseResearchOrgDocument(nested.replace('*** EXP', '**** EXP'), 'topic.org').records[0];
    expect(indented.uuid).toBe(flat.uuid);
    expect(indented.type).toBe(flat.type);
  });

  it('rejects unknown type keywords in the declaration', () => {
    expect(() => parseResearchOrgDocument('#+TYP_TODO: QUESTION BOGUS\n', 'topic.org')).toThrow(ResearchOrgParseError);
  });

  it('requires the declaration before the first heading and rejects duplicates', () => {
    expect(() => parseResearchOrgDocument('#+TITLE: x\n** EXP A\n', 'topic.org')).toThrow(/before the first heading/);
    const dup = researchDoc(`** EXP A\n${EXP_BODY}`).replace('audio-attention', 'audio-attention\n#+TYP_TODO: EXP');
    expect(() => parseResearchOrgDocument(dup, 'topic.org')).toThrow(/duplicate #\+TYP_TODO/);
  });
});

describe('duplicate type rejection', () => {
  it('rejects :TYPE: EXP alongside the EXP keyword', () => {
    const body = EXP_BODY.replace(':STATE: planned', ':TYPE: EXP\n:STATE: planned');
    expect(() => parseResearchOrgDocument(researchDoc(`** EXP 音频注意力层消融实验\n${body}`), 'topic.org'))
      .toThrow(/unknown property :TYPE:/);
  });

  it('rejects two type keywords on one heading', () => {
    expect(() => parseResearchOrgDocument(researchDoc(`** EXP HYP double\n${EXP_BODY}`), 'topic.org'))
      .toThrow(/duplicate type declaration/);
  });
});

describe('normal task isolation', () => {
  it('refuses to parse a research file as a task list and drops it from statistics', () => {
    const content = researchDoc(`** EXP 音频注意力层消融实验\n${EXP_BODY}`);
    expect(() => readOrgTasks(content, 'topic.org')).toThrow(/research #\+TYP_TODO: header/);
    expect(readOrgTasks('#+TSPEC_TASK_MODEL: workflow-v1\n* TODO t1\n:PROPERTIES:\n:ID: t1\n:END:\n', 'tasks.org')).toHaveLength(1);
  });

  it('does not parse a normal task file as research records', () => {
    const normal = '#+TSPEC_TASK_MODEL: workflow-v1\n* TODO t1\n:PROPERTIES:\n:ID: t1\n:END:\n';
    expect(() => parseResearchOrgDocument(normal, 'tasks.org')).toThrow(/must declare #\+TYP_TODO:/);
    expect(readOrgTasks(normal, 'tasks.org')).toHaveLength(1);
  });

  it('keeps the shared isolation predicate aligned with the parser header', () => {
    expect(hasResearchTypTodoDeclaration(researchDoc(`** EXP A\n${EXP_BODY}`))).toBe(true);
    expect(hasResearchTypTodoDeclaration('#+TSPEC_TASK_MODEL: workflow-v1\n* TODO t1\n')).toBe(false);
    expect(hasResearchTypTodoDeclaration('')).toBe(false);
    expect(hasResearchTypTodoDeclaration('#+TYP_TODO: EXP\n')).toBe(true);
  });

  it('detects the declaration with BOM, CRLF and leading blanks', () => {
    expect(hasResearchTypTodoDeclaration(`\uFEFF\r\n  #+TYP_TODO: EXP\r\n** EXP A\r\n`)).toBe(true);
    expect(hasResearchTypTodoDeclaration(`\uFEFF#+TSPEC_TASK_MODEL: workflow-v1\r\n* TODO t1\r\n`)).toBe(false);
    expect(() => readOrgTasks(`\uFEFF#+TYP_TODO: EXP\r\n** EXP A\r\n`, 'topic.org')).toThrow(OrgTaskParseError);
  });
});

describe('research file keyword rules', () => {
  it('rejects native task keywords DONE/TODO/ABORTED in a research file', () => {
    for (const keyword of ['DONE', 'TODO', 'ABORTED']) {
      expect(() => parseResearchOrgDocument(researchDoc(`** ${keyword} not a task\n${EXP_BODY}`), 'topic.org'))
        .toThrow(new RegExp(`must not use the native task keyword ${keyword}`));
    }
  });

  it('rejects a duplicate :STATE: property on one node', () => {
    const doubleState = EXP_BODY.replace(':STATE: planned', ':STATE: planned\n:STATE: researching');
    expect(() => parseResearchOrgDocument(researchDoc(`** EXP A\n${doubleState}`), 'topic.org'))
      .toThrow(/duplicate property keys on EXP record: STATE/);
  });
});

describe('task statistics exclusion', () => {
  it('drops a mixed statistics read where a research EXP would otherwise count as a task', () => {
    // The research file declares TYP_TODO, so every consumer that reads task statistics rejects it wholesale instead of counting the EXP heading.
    const content = researchDoc(`** EXP 音频注意力层消融实验\n${EXP_BODY}`);
    expect(() => parseOrgTasksDocumentOrEmpty(content, 'topic.org')).toThrow(OrgTaskParseError);
  });
});

describe('UUID, Domain ID, source, scope and readers', () => {
  it('parses Domain metadata and binds QUESTION to it', () => {
    const doc = parseResearchOrgDocument(researchDoc(`** QUESTION Question\n${QUESTION_BODY}`), 'topic.org');
    expect(doc.domain?.domainId).toBe(DOMAIN_ID);
    expect(doc.domain?.domainVersion).toBe('research-v1');
    expect(doc.domain?.domainScope).toBe('audio-attention');
    expect(doc.domain?.domainReaders).toEqual(['owner', 'research-agent']);
    expect(doc.records[0].properties.DOMAIN_ID).toBe(DOMAIN_ID);
  });

  it('keeps QUESTION identity and machine content stable when display text changes', () => {
    const original = parseResearchOrgDocument(
      researchDoc(`** QUESTION Original title\n${QUESTION_BODY}\nOriginal background.`),
      'topic.org'
    );
    const revisedContent = researchDoc(`** QUESTION Renamed title\n${QUESTION_BODY}\nOriginal background.\nAdditional background.`);
    const revised = parseResearchOrgDocument(revisedContent, 'topic.org');
    const machineContent = (record: typeof original.records[number]) => [
      record.properties.QUESTION,
      record.properties.METRIC_REF,
      record.properties.STOP_CONDITION,
      record.properties.VERSION,
    ];
    expect(revised.records[0].uuid).toBe(original.records[0].uuid);
    expect(machineContent(revised.records[0])).toEqual(machineContent(original.records[0]));
    expect(revised.records[0].title).toBe('Renamed title');
  });

  it('rejects a second QUESTION with the same UUID as an overwrite', () => {
    const changedQuestionBody = QUESTION_BODY.replace(
      ':QUESTION: Does disabling cross-frame attention increase WER under the fixed corpus?',
      ':QUESTION: A different machine question'
    );
    const overwrite = researchDoc(`** QUESTION First\n${QUESTION_BODY}\n** QUESTION Second\n${changedQuestionBody}`);
    expect(() => parseResearchOrgDocument(overwrite, 'topic.org')).toThrow(/duplicate record UUID/);
  });

  it('rejects partial, duplicate or non-file-level Domain metadata', () => {
    const missingVersion = researchDoc(`** QUESTION Q\n${QUESTION_BODY}`).replace('#+DOMAIN_VERSION: research-v1\n', '');
    expect(() => parseResearchOrgDocument(missingVersion, 'topic.org')).toThrow(/exactly one #\+DOMAIN_ID:/);
    const duplicateId = researchDoc(`** QUESTION Q\n${QUESTION_BODY}`).replace(
      `#+DOMAIN_ID: ${DOMAIN_ID}`,
      `#+DOMAIN_ID: ${DOMAIN_ID}\n#+DOMAIN_ID: 2e0a6d51-6f31-4d78-942f-068cf9ad08f1`
    );
    expect(() => parseResearchOrgDocument(duplicateId, 'topic.org')).toThrow(/exactly one #\+DOMAIN_ID:/);
    const nested = researchDoc(`** QUESTION Q\n#+DOMAIN_VERSION: research-v1\n${QUESTION_BODY}`);
    expect(() => parseResearchOrgDocument(nested, 'topic.org')).toThrow(/before the first heading/);
    const emptyScope = researchDoc(`** QUESTION Q\n${QUESTION_BODY}`).replace('audio-attention', '');
    expect(() => parseResearchOrgDocument(emptyScope, 'topic.org')).toThrow(/must not be empty/);
    const unknownKey = researchDoc(`** QUESTION Q\n${QUESTION_BODY}`).replace(
      '#+DOMAIN_SCOPE: audio-attention',
      '#+DOMAIN_SCOPE: audio-attention\n#+DOMAIN_OWNER: owner'
    );
    expect(() => parseResearchOrgDocument(unknownKey, 'topic.org')).toThrow(/unknown file-level Domain metadata/);
    expect(() => parseResearchOrgDocument(researchDoc(`** DOMAIN Audio attention\n${QUESTION_BODY}`), 'topic.org'))
      .toThrow(/Domain is file-level metadata/);
  });

  it('rejects a QUESTION without VERSION or a display title', () => {
    const noVersion = QUESTION_BODY.replace(':VERSION: research-v1\n', '');
    expect(() => parseResearchOrgDocument(researchDoc(`** QUESTION Q\n${noVersion}`), 'topic.org'))
      .toThrow(/missing required :VERSION:/);
    expect(() => parseResearchOrgDocument(researchDoc(`** QUESTION\n${QUESTION_BODY}`), 'topic.org'))
      .toThrow(/requires a display title/);
  });

  it('rejects a QUESTION whose DOMAIN_ID disagrees with the file header', () => {
    const body = QUESTION_BODY.replace(`:DOMAIN_ID: ${DOMAIN_ID}`, ':DOMAIN_ID: 2e0a6d51-6f31-4d78-942f-068cf9ad08f1');
    expect(() => parseResearchOrgDocument(researchDoc(`** QUESTION Q\n${body}`), 'topic.org'))
      .toThrow(/does not match file-level #\+DOMAIN_ID:/);
  });

  it('rejects malformed UUIDs and duplicate record UUIDs', () => {
    const badId = EXP_BODY.replace(`:ID: ${EXP_ID}`, ':ID: not-a-uuid');
    expect(() => parseResearchOrgDocument(researchDoc(`** EXP A\n${badId}`), 'topic.org')).toThrow(/is not a UUID/);
    const twice = researchDoc(`** EXP A\n${EXP_BODY}\n** EXP B\n${EXP_BODY}`);
    expect(() => parseResearchOrgDocument(twice, 'topic.org')).toThrow(/duplicate record UUID/);
  });

  it('requires SCOPE on every record and lets omitted READERS inherit from the Domain', () => {
    const noReaders = EXP_BODY.replace(':READERS: owner,research-agent', '');
    const inherited = parseResearchOrgDocument(researchDoc(`** EXP A\n${noReaders}`), 'topic.org');
    expect(inherited.records[0]?.readers).toEqual([]);
    const emptyScope = EXP_BODY.replace(':SCOPE: synthetic-noisy-speech@2026-12', ':SCOPE:');
    expect(() => parseResearchOrgDocument(researchDoc(`** EXP A\n${emptyScope}`), 'topic.org'))
      .toThrow(/missing required :SCOPE:/);
  });

  it('rejects unknown readers only by structural emptiness; named identities stay free-form', () => {
    const doc = parseResearchOrgDocument(researchDoc(`** EXP A\n${EXP_BODY.replace(':READERS: owner,research-agent', ':READERS: owner , research-agent')}\n** DEF B\n${DEF_BODY}`), 'topic.org');
    expect(doc.records[1].readers).toEqual(['owner', 'research-agent']);
  });

  it('rejects a reader list with no values', () => {
    const noReaderValues = EXP_BODY.replace(':READERS: owner,research-agent', ':READERS:,');
    expect(() => parseResearchOrgDocument(researchDoc(`** EXP A\n${noReaderValues}`), 'topic.org'))
      .toThrow(/must list at least one comma-separated value/);
  });
});

describe('SOURCE parsing', () => {
  it('parses repo and artifact forms into named components', () => {
    const repo = parseResearchSource('repo:torcho-spec:docs/x.org@094182b1');
    expect(repo).toEqual({ kind: 'repo', name: 'torcho-spec', target: 'docs/x.org', commitOrVersion: '094182b1' });
    const artifact = parseResearchSource('artifact:dataset-manifest@2026-12');
    expect(artifact).toEqual({ kind: 'artifact', name: 'dataset-manifest', target: '', commitOrVersion: '2026-12' });
  });

  it('rejects free-text sources as invalid_source and accepts SOURCE-less records', () => {
    expect(parseResearchSource('my important dataset')).toBeUndefined();
    expect(parseResearchSource('repo:only-name')).toBeUndefined();
    const doc = parseResearchOrgDocument(researchDoc(`** EXP A\n${EXP_BODY}`), 'topic.org');
    expect(doc.records[0].source).toBeUndefined();
  });

  it('rejects a free-text SOURCE on a record', () => {
    const freeText = EXP_BODY.replace(':STATE: planned', ':SOURCE: some free text\n:STATE: planned');
    expect(() => parseResearchOrgDocument(researchDoc(`** EXP A\n${freeText}`), 'topic.org'))
      .toThrow(/must match repo:<repo-name>:<path>@<commit>/);
  });
});
