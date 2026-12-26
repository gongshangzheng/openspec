import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { OrgDocument, readOrgDelta, readOrgPropertyDrawer } from '../../../src/core/parsers/org-structure.js';
import { parseOrgTasksDocument } from '../../../src/core/parsers/org-tasks.js';
import { REVIEW_PROPERTY_KEYS } from '../../../src/core/validation/constants.js';
import { runCLI } from '../../helpers/run-cli.js';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const CHANGE_DIR = path.join(REPO_ROOT, 'tspec', 'changes', 'spec-review-instruction-examples');
const SAMPLE_DIR = path.join(CHANGE_DIR, 'samples', 'staging-release-authorization');
const REQUIREMENTS_PATH = path.join(REPO_ROOT, 'tspec', 'requirements', 'requirements.org');

const LOWERCASE_UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ANY_UUID_PATTERN = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;

const temporaryDirectories: string[] = [];

async function copySampleIntoTempProject(): Promise<string> {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-staging-sample-'));
  temporaryDirectories.push(tempRoot);
  await fs.mkdir(path.join(tempRoot, 'tspec', 'changes', 'staging-release-authorization'), {
    recursive: true,
  });
  await fs.mkdir(path.join(tempRoot, 'tspec', 'requirements'), { recursive: true });
  await fs.writeFile(path.join(tempRoot, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf8');
  await fs.cp(SAMPLE_DIR, path.join(tempRoot, 'tspec', 'changes', 'staging-release-authorization'), {
    recursive: true,
  });
  await fs.copyFile(REQUIREMENTS_PATH, path.join(tempRoot, 'tspec', 'requirements', 'requirements.org'));
  return tempRoot;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  );
});

describe('staging-release-authorization complete review sample', () => {
  it('references a confirmed planning-root requirement without reusing Task or Spec IDs', async () => {
    await expect(fs.access(path.join(SAMPLE_DIR, '.openspec.yaml'))).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const metadata = parseYaml(await fs.readFile(path.join(SAMPLE_DIR, '.tspec.yaml'), 'utf8')) as {
      schema: string;
      review_contract: boolean;
      requirement_refs: Array<{ id: string; version: string }>;
    };
    expect(metadata.schema).toBe('spec-driven-org');
    expect(metadata.review_contract).toBe(true);
    expect(metadata.requirement_refs).toHaveLength(1);
    const ref = metadata.requirement_refs[0]!;
    expect(ref.id).toMatch(LOWERCASE_UUID_V4_PATTERN);

    const requirementsDoc = new OrgDocument(await fs.readFile(REQUIREMENTS_PATH, 'utf8'));
    const requirementNodes = requirementsDoc.roots
      .map((node) => ({ node, drawer: readOrgPropertyDrawer(requirementsDoc, node) }))
      .filter((entry) => entry.drawer !== undefined);
    const matched = requirementNodes.find(
      (entry) =>
        entry.drawer!.properties.find((prop) => prop.key === 'ID')?.value === ref.id
    );
    expect(matched, 'requirement_refs id must exist in tspec/requirements/requirements.org').toBeDefined();
    expect(
      matched!.drawer!.properties.find((prop) => prop.key === 'CONFIRMED_VERSION')?.value
    ).toBe(ref.version);

    const parentTasksDoc = new OrgDocument(
      await fs.readFile(path.join(CHANGE_DIR, 'tasks.org'), 'utf8')
    );
    const parentTaskIds = new Set<string>();
    const collectDrawerIds = (node: (typeof parentTasksDoc.roots)[number]): void => {
      const id = readOrgPropertyDrawer(parentTasksDoc, node)?.properties.find(
        (prop) => prop.key === 'ID'
      )?.value;
      if (id) parentTaskIds.add(id.toLowerCase());
      for (const child of node.children) collectDrawerIds(child);
    };
    for (const root of parentTasksDoc.roots) collectDrawerIds(root);
    expect(parentTaskIds.size).toBeGreaterThan(0);
    const sampleSpecText = await fs.readFile(
      path.join(SAMPLE_DIR, 'specs', 'staging-release-authorization', 'spec.org'),
      'utf8'
    );
    const sampleTasksText = await fs.readFile(path.join(SAMPLE_DIR, 'tasks.org'), 'utf8');
    const sampleBodyIds = [
      ...(sampleSpecText.match(ANY_UUID_PATTERN) ?? []),
      ...(sampleTasksText.match(ANY_UUID_PATTERN) ?? []),
    ];

    for (const id of sampleBodyIds) {
      expect(id, `sample UUID must be lowercase UUIDv4: ${id}`).toMatch(LOWERCASE_UUID_V4_PATTERN);
      expect(id, `requirement_refs must not reuse node ID ${id}`).not.toBe(ref.id);
      expect(
        parentTaskIds.has(id.toLowerCase()),
        `sample must not reuse parent change UUID ${id}`
      ).toBe(false);
    }
    expect(new Set(sampleBodyIds).size).toBe(sampleBodyIds.length);
    expect(parentTaskIds.has(ref.id)).toBe(false);
  });

  it('keeps authoritative review fields, FSM reference, sibling Criteria/Evidences containers, and read-only report links', async () => {
    const proposalText = await fs.readFile(path.join(SAMPLE_DIR, 'proposal.org'), 'utf8');
    const proposalDoc = new OrgDocument(proposalText);
    for (const heading of ['Intent', 'Scope', 'Permissions Requested', 'Acceptance']) {
      expect(proposalDoc.body(proposalDoc.section(heading)!), heading).not.toBe('');
    }

    const designText = await fs.readFile(path.join(SAMPLE_DIR, 'design.org'), 'utf8');
    const designDoc = new OrgDocument(designText);
    expect(designDoc.section('Approach')).toBeDefined();
    expect(designText).toContain('fsms/release-authorization.mmd');

    const specText = await fs.readFile(
      path.join(SAMPLE_DIR, 'specs', 'staging-release-authorization', 'spec.org'),
      'utf8'
    );
    const delta = readOrgDelta(specText);
    expect(delta.added.map((block) => block.name)).toEqual([
      '暂存发布需要当前授权',
      'Constraint: 未获有效授权时不得启动发布',
    ]);
    const allowedReviewKeys = new Set<string>(REVIEW_PROPERTY_KEYS);
    for (const block of delta.added) {
      for (const prop of block.drawer?.properties ?? []) {
        expect(allowedReviewKeys.has(prop.key), `unexpected review property :${prop.key}:`).toBe(true);
      }
    }

    const tasksText = await fs.readFile(path.join(SAMPLE_DIR, 'tasks.org'), 'utf8');
    const tasksDoc = new OrgDocument(tasksText);
    const taskHeading = tasksDoc.roots[0]!;
    const criteriaContainer = taskHeading.children.find((child) => child.title === 'Criteria')!;
    const evidencesContainer = taskHeading.children.find((child) => child.title === 'Evidences')!;
    expect(readOrgPropertyDrawer(tasksDoc, criteriaContainer)).toBeUndefined();
    expect(readOrgPropertyDrawer(tasksDoc, evidencesContainer)).toBeUndefined();
    expect(criteriaContainer.children).toHaveLength(2);
    expect(evidencesContainer.children).toHaveLength(2);

    const parsedTasks = parseOrgTasksDocument(tasksText, 'tasks.org');
    expect(parsedTasks.taskModel).toBe('workflow-v1');
    expect(parsedTasks.tasks).toHaveLength(1);
    const task = parsedTasks.tasks[0]!.task;
    expect(task.id).toMatch(LOWERCASE_UUID_V4_PATTERN);
    expect(task.criteriaEntries).toHaveLength(2);
    expect(task.evidenceEntries).toHaveLength(2);

    const entryIds = [
      ...task.criteriaEntries.map((entry) => entry.id),
      ...task.evidenceEntries.map((entry) => entry.id),
    ];
    const entrySlugs = [
      ...task.criteriaEntries.map((entry) => entry.slug),
      ...task.evidenceEntries.map((entry) => entry.slug),
    ];
    expect(new Set(entryIds).size).toBe(4);
    expect(new Set(entrySlugs).size).toBe(4);
    for (const id of entryIds) {
      expect(id).toMatch(LOWERCASE_UUID_V4_PATTERN);
    }

    expect(tasksText).toContain('[[file:reports/authorization-check.log]');
    expect(tasksText).toContain('[[file:reports/unknown-authorization-review.org]');
    expect(tasksText).toContain('不授予读取权');
    expect(tasksText).toContain('归档门禁');
  });

  it('passes strict change validation with the planning-root requirements record and fails when the requirement version mismatches', async () => {
    const tempRoot = await copySampleIntoTempProject();
    const validResult = await runCLI(
      ['change', 'validate', 'staging-release-authorization', '--strict', '--json'],
      { cwd: tempRoot }
    );
    expect(validResult.exitCode, validResult.stdout + validResult.stderr).toBe(0);
    expect(JSON.parse(validResult.stdout).items[0]).toMatchObject({ valid: true, issues: [] });

    const reqPath = path.join(tempRoot, 'tspec', 'requirements', 'requirements.org');
    const reqText = await fs.readFile(reqPath, 'utf8');
    await fs.writeFile(reqPath, reqText.replace(':CONFIRMED_VERSION: req-v1', ':CONFIRMED_VERSION: req-v2'), 'utf8');
    const mismatched = await runCLI(
      ['change', 'validate', 'staging-release-authorization', '--strict', '--json'],
      { cwd: tempRoot }
    );
    expect(mismatched.exitCode).toBe(1);
    expect(mismatched.stdout).toContain('does not match current req-v2');
  }, 60_000);
});
