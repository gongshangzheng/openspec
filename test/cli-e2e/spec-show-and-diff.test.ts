import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCLI } from '../helpers/run-cli.js';

async function snapshotDir(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function walk(dir: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(root, fullPath);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const content = await fs.readFile(fullPath);
        result[relPath] = createHash('sha256').update(content).digest('hex');
      }
    }
  }
  await walk(root);
  return result;
}

describe('spec show and spec diff contracts', () => {
  let workspace: string;

  async function write(relPath: string, content: string): Promise<string> {
    const fullPath = path.join(workspace, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, 'utf-8');
    return fullPath;
  }

  async function cli(args: string[]) {
    return runCLI(args, { cwd: workspace, env: { NO_COLOR: '1' } });
  }

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-spec-diff-'));
    await write('tspec/config.yaml', 'schema: spec-driven-org\n');

    await write(
      'tspec/specs/audio-sync/spec.org',
      [
        '#+TITLE: audio-sync Specification',
        '',
        '* Purpose',
        'Audio sync specification.',
        '',
        '* Requirements',
        '',
        '** Requirement: Clock drift correction',
        'AUDIO_MAIN_BODY_SENTINEL: adjust audio clock smoothly.',
        '',
        '*** Scenario: Drift detected',
        '- *WHEN* drift exceeds 10ms',
        '- *THEN* AUDIO_MAIN_SCENARIO_SENTINEL resyncs playback',
        '',
        '** Requirement: Legacy buffer mode',
        'Use the deprecated buffer pool.',
        '',
        '*** Scenario: Legacy playback',
        '- *WHEN* legacy mode is active',
        '- *THEN* allocate from static pool',
        '',
        '** Requirement: Jitter smoothing',
        'Smooth incoming packet jitter.',
        '',
        '*** Scenario: Packet burst',
        '- *WHEN* packets arrive in a burst',
        '- *THEN* buffer delay adapts',
        '',
      ].join('\n')
    );

    await write(
      'tspec/specs/video-sync/spec.org',
      [
        '#+TITLE: video-sync Specification',
        '',
        '* Purpose',
        'Video sync specification.',
        '',
        '* Requirements',
        '',
        '** Requirement: Frame pacing',
        'VIDEO_SENTINEL_REQUIREMENT',
        '',
        '*** Scenario: Steady cadence',
        '- *WHEN* frames arrive',
        '- *THEN* present at display refresh',
        '',
      ].join('\n')
    );

    await write(
      'tspec/changes/audio-attention/proposal.org',
      [
        '#+TITLE: Audio Attention',
        '',
        '* Why',
        'PROPOSAL_SENTINEL_SHOULD_NOT_APPEAR',
        '',
        '* What Changes',
        '- Update audio-sync and video-sync',
        '',
      ].join('\n')
    );

    await write(
      'tspec/changes/audio-attention/specs/audio-sync/spec.org',
      [
        '#+TITLE: audio-sync Specification Delta',
        '',
        '* ADDED Requirements',
        '',
        '** Requirement: Echo cancellation',
        'Cancel acoustic echo before sync.',
        '',
        '*** Scenario: Speaker loopback',
        '- *WHEN* speaker audio leaks into mic',
        '- *THEN* echo filter attenuates loopback',
        '',
        '* REMOVED Requirements',
        '',
        '** Requirement: Legacy buffer mode',
        '*Reason*: Replaced by adaptive buffering.',
        '*Migration*: Switch to automatic clock drift correction.',
        '',
        '* RENAMED Requirements',
        '- FROM: ** Requirement: Jitter smoothing',
        '- TO: ** Requirement: Packet pacing',
        '- FROM: ** Requirement: Packet pacing',
        '- TO: ** Requirement: Adaptive pacing',
        '',
        '* MODIFIED Requirements',
        '',
        '** Requirement: Clock drift correction',
        'AUDIO_MODIFIED_BODY: adjust audio clock smoothly with hysteresis.',
        '',
        '*** Scenario: Drift detected',
        '- *WHEN* drift exceeds 5ms',
        '- *THEN* resync playback',
        '',
        '** Requirement: Adaptive pacing',
        'Smooth incoming packet jitter with bounded latency.',
        '',
        '*** Scenario: Packet burst',
        '- *WHEN* packets arrive in a burst',
        '- *THEN* bounded buffer delay adapts',
        '',
      ].join('\n')
    );

    await write(
      'tspec/changes/audio-attention/specs/video-sync/spec.org',
      [
        '#+TITLE: video-sync Specification Delta',
        '',
        '* ADDED Requirements',
        '',
        '** Requirement: Frame interpolation',
        'VIDEO_DELTA_SENTINEL_EXCLUDED',
        '',
        '*** Scenario: Dropped frame',
        '- *WHEN* a frame is late',
        '- *THEN* interpolate the missing frame',
        '',
      ].join('\n')
    );
  });

  afterEach(async () => {
    await fs.rm(workspace, { recursive: true, force: true });
  });

  it('shows only requirement directory by default, expands one via --req, rejects retired options, and uses native paths', async () => {
    await write(
      'tspec/specs/platform/nested-cap/spec.org',
      [
        '#+TITLE: nested-cap Specification',
        '',
        '* Purpose',
        'Nested capability spec.',
        '',
        '* Requirements',
        '',
        '** Requirement: Nested rule',
        'NESTED_BODY_SENTINEL',
        '',
        '*** Scenario: Nested lookup',
        '- *WHEN* queried with nested capability id',
        '- *THEN* NESTED_SCENARIO_SENTINEL is returned',
        '',
      ].join('\n')
    );

    const before = await snapshotDir(workspace);

    const defaultText = await cli(['spec', 'show', 'audio-sync']);
    expect(defaultText.exitCode, defaultText.stdout + defaultText.stderr).toBe(0);
    expect(defaultText.stdout).toContain('Clock drift correction');
    expect(defaultText.stdout).toContain('Legacy buffer mode');
    expect(defaultText.stdout).toContain('Jitter smoothing');
    expect(defaultText.stdout).not.toContain('AUDIO_MAIN_BODY_SENTINEL');
    expect(defaultText.stdout).not.toContain('AUDIO_MAIN_SCENARIO_SENTINEL');

    const defaultJson = await cli(['spec', 'show', 'audio-sync', '--json']);
    expect(defaultJson.exitCode, defaultJson.stdout + defaultJson.stderr).toBe(0);
    const defaultPayload = JSON.parse(defaultJson.stdout);
    expect(defaultPayload.id).toBe('audio-sync');
    expect(defaultPayload.requirementCount).toBe(3);
    expect(defaultPayload.requirements).toEqual([
      'Clock drift correction',
      'Legacy buffer mode',
      'Jitter smoothing',
    ]);
    expect(defaultPayload.root.path).toBe(await fs.realpath(workspace));
    expect(defaultPayload.root.path.includes(path.sep)).toBe(true);
    expect(defaultJson.stdout).not.toContain('AUDIO_MAIN_BODY_SENTINEL');
    expect(defaultJson.stdout).not.toContain('AUDIO_MAIN_SCENARIO_SENTINEL');

    const reqJson = await cli(['spec', 'show', 'audio-sync', '--req', 'Clock drift correction', '--json']);
    expect(reqJson.exitCode, reqJson.stdout + reqJson.stderr).toBe(0);
    const reqPayload = JSON.parse(reqJson.stdout);
    expect(reqPayload.requirementCount).toBe(1);
    expect(reqPayload.requirements).toHaveLength(1);
    expect(reqPayload.requirements[0].name).toBe('Clock drift correction');
    expect(reqPayload.requirements[0].text).toContain('AUDIO_MAIN_BODY_SENTINEL');
    expect(reqPayload.requirements[0].scenarios[0].rawText).toContain('AUDIO_MAIN_SCENARIO_SENTINEL');
    expect(reqJson.stdout).not.toContain('Legacy buffer mode');
    expect(reqJson.stdout).not.toContain('Jitter smoothing');

    const reqText = await cli(['spec', 'show', 'audio-sync', '--req', 'Clock drift correction']);
    expect(reqText.exitCode, reqText.stdout + reqText.stderr).toBe(0);
    expect(reqText.stdout).toContain('Requirement: Clock drift correction');
    expect(reqText.stdout).toContain('AUDIO_MAIN_BODY_SENTINEL');
    expect(reqText.stdout).toContain('AUDIO_MAIN_SCENARIO_SENTINEL');
    expect(reqText.stdout).not.toContain('Legacy buffer mode');

    const nestedJson = await cli(['spec', 'show', 'platform/nested-cap', '--json']);
    expect(nestedJson.exitCode, nestedJson.stdout + nestedJson.stderr).toBe(0);
    expect(JSON.parse(nestedJson.stdout).requirements).toEqual(['Nested rule']);

    const nestedReq = await cli(['spec', 'show', 'platform/nested-cap', '--req', 'Nested rule']);
    expect(nestedReq.exitCode, nestedReq.stdout + nestedReq.stderr).toBe(0);
    expect(nestedReq.stdout).toContain('NESTED_BODY_SENTINEL');
    expect(nestedReq.stdout).toContain('NESTED_SCENARIO_SENTINEL');

    const missingSpec = await cli(['spec', 'show', 'platform/missing-cap']);
    expect(missingSpec.exitCode).not.toBe(0);
    expect(missingSpec.stderr).toContain(path.join('specs', 'platform', 'missing-cap', 'spec.org'));

    const unknownReq = await cli(['spec', 'show', 'audio-sync', '--req', 'Does not exist']);
    expect(unknownReq.exitCode).not.toBe(0);
    expect(unknownReq.stderr).toContain('Clock drift correction');
    expect(unknownReq.stderr).toContain('Legacy buffer mode');
    expect(unknownReq.stderr).toContain('Jitter smoothing');

    for (const retired of [['--requirement', '1'], ['--requirements'], ['--no-scenarios'], ['--full']]) {
      const result = await cli(['spec', 'show', 'audio-sync', ...retired]);
      expect(result.exitCode, retired.join(' ')).not.toBe(0);
    }

    expect(await snapshotDir(workspace)).toEqual(before);
  });

  it('diffs all four requirement operations for one capability only without modifying files', async () => {
    const before = await snapshotDir(workspace);

    const text = await cli(['spec', 'diff', 'audio-sync', '--change', 'audio-attention']);
    expect(text.exitCode, text.stdout + text.stderr).toBe(0);
    expect(text.stdout).toContain('ADDED: Echo cancellation');
    expect(text.stdout).toContain('REMOVED: Legacy buffer mode');
    expect(text.stdout).toContain('Replaced by adaptive buffering.');
    expect(text.stdout).toContain('Switch to automatic clock drift correction.');
    expect(text.stdout).toContain('RENAMED: Jitter smoothing → Packet pacing');
    expect(text.stdout).toContain('RENAMED: Packet pacing → Adaptive pacing');
    expect(text.stdout).toContain('MODIFIED: Clock drift correction');
    expect(text.stdout).toContain('-AUDIO_MAIN_BODY_SENTINEL: adjust audio clock smoothly.');
    expect(text.stdout).toContain('+AUDIO_MODIFIED_BODY: adjust audio clock smoothly with hysteresis.');
    expect(text.stdout).toContain('MODIFIED: Adaptive pacing');
    expect(text.stdout).toContain('-Smooth incoming packet jitter.');
    expect(text.stdout).toContain('+Smooth incoming packet jitter with bounded latency.');
    expect(text.stdout).not.toContain('video-sync');
    expect(text.stdout).not.toContain('VIDEO_DELTA_SENTINEL_EXCLUDED');
    expect(text.stdout).not.toContain('PROPOSAL_SENTINEL_SHOULD_NOT_APPEAR');

    const json = await cli(['spec', 'diff', 'audio-sync', '--change', 'audio-attention', '--json']);
    expect(json.exitCode, json.stdout + json.stderr).toBe(0);
    const payload = JSON.parse(json.stdout);
    expect(payload.capability).toBe('audio-sync');
    expect(payload.change).toBe('audio-attention');
    expect(payload.root.path).toBe(await fs.realpath(workspace));
    expect(payload.changes.map((c: { operation: string; requirementName: string }) => [c.operation, c.requirementName])).toEqual([
      ['ADDED', 'Echo cancellation'],
      ['REMOVED', 'Legacy buffer mode'],
      ['RENAMED', 'Packet pacing'],
      ['RENAMED', 'Adaptive pacing'],
      ['MODIFIED', 'Clock drift correction'],
      ['MODIFIED', 'Adaptive pacing'],
    ]);
    const modifiedClock = payload.changes.find(
      (c: { operation: string; requirementName: string }) => c.operation === 'MODIFIED' && c.requirementName === 'Clock drift correction'
    );
    expect(modifiedClock.diff).toContain('-AUDIO_MAIN_BODY_SENTINEL: adjust audio clock smoothly.');
    expect(modifiedClock.diff).toContain('+AUDIO_MODIFIED_BODY: adjust audio clock smoothly with hysteresis.');
    const modifiedPacing = payload.changes.find(
      (c: { operation: string; requirementName: string }) => c.operation === 'MODIFIED' && c.requirementName === 'Adaptive pacing'
    );
    expect(modifiedPacing.diff).toContain('-Smooth incoming packet jitter.');
    expect(modifiedPacing.diff).toContain('+Smooth incoming packet jitter with bounded latency.');
    expect(modifiedPacing.warning).toBeUndefined();
    expect(json.stdout).not.toContain('video-sync');
    expect(json.stdout).not.toContain('VIDEO_DELTA_SENTINEL_EXCLUDED');
    expect(json.stdout).not.toContain('PROPOSAL_SENTINEL_SHOULD_NOT_APPEAR');

    expect(await snapshotDir(workspace)).toEqual(before);
  });

  it('distinguishes empty diffs from missing counterparts and propagates read failures', async () => {
    await write(
      'tspec/changes/edge-cases/specs/empty-cap/spec.org',
      ['#+TITLE: empty-cap Delta', '', '* Purpose', 'No actual operations.', ''].join('\n')
    );
    await write(
      'tspec/changes/edge-cases/specs/audio-sync/spec.org',
      [
        '#+TITLE: audio-sync Delta',
        '',
        '* MODIFIED Requirements',
        '',
        '** Requirement: Jitter smoothing',
        'Smooth incoming packet jitter.',
        '',
        '*** Scenario: Packet burst',
        '- *WHEN* packets arrive in a burst',
        '- *THEN* buffer delay adapts',
        '',
        '** Requirement: Missing base requirement',
        'NO_MAIN_MATCH_BODY',
        '',
        '*** Scenario: Unmatched',
        '- *WHEN* checked',
        '- *THEN* warn without fake diff',
        '',
        '** Requirement: Clock  drift correction',
        'NEAR_MISS_SPACING_BODY',
        '',
        '*** Scenario: Drift detected',
        '- *WHEN* drift exceeds 10ms',
        '- *THEN* resync',
        '',
      ].join('\n')
    );
    await write(
      'tspec/changes/edge-cases/specs/no-main-cap/spec.org',
      [
        '#+TITLE: no-main-cap Delta',
        '',
        '* ADDED Requirements',
        '',
        '** Requirement: Brand new capability',
        'No main spec needed for ADDED.',
        '',
        '*** Scenario: New',
        '- *WHEN* added',
        '- *THEN* no warning',
        '',
        '* MODIFIED Requirements',
        '',
        '** Requirement: Orphaned mod',
        'ORPHANED_MOD_BODY',
        '',
        '*** Scenario: Orphaned',
        '- *WHEN* checked',
        '- *THEN* warn without fake diff',
        '',
      ].join('\n')
    );

    const before = await snapshotDir(workspace);

    const emptyText = await cli(['spec', 'diff', 'empty-cap', '--change', 'edge-cases']);
    expect(emptyText.exitCode, emptyText.stdout + emptyText.stderr).toBe(0);
    expect(emptyText.stdout).toContain('No requirement changes.');
    const emptyJson = await cli(['spec', 'diff', 'empty-cap', '--change', 'edge-cases', '--json']);
    expect(emptyJson.exitCode, emptyJson.stdout + emptyJson.stderr).toBe(0);
    expect(JSON.parse(emptyJson.stdout).changes).toEqual([]);

    const edgeText = await cli(['spec', 'diff', 'audio-sync', '--change', 'edge-cases']);
    expect(edgeText.exitCode, edgeText.stdout + edgeText.stderr).toBe(0);
    expect(edgeText.stdout).toContain('(no textual changes)');
    expect(edgeText.stdout).toContain('No matching main requirement found for "Missing base requirement"');
    expect(edgeText.stdout).toContain('NO_MAIN_MATCH_BODY');
    expect(edgeText.stdout).not.toContain('+NO_MAIN_MATCH_BODY');
    expect(edgeText.stdout).toContain('only in case or spacing');
    expect(edgeText.stdout).toContain('+NEAR_MISS_SPACING_BODY');

    const edgeJson = await cli(['spec', 'diff', 'audio-sync', '--change', 'edge-cases', '--json']);
    expect(edgeJson.exitCode, edgeJson.stdout + edgeJson.stderr).toBe(0);
    const edgePayload = JSON.parse(edgeJson.stdout);
    const unchanged = edgePayload.changes.find((c: { requirementName: string }) => c.requirementName === 'Jitter smoothing');
    expect(unchanged.diff).toBe('');
    expect(unchanged.warning).toBeUndefined();
    const missingBase = edgePayload.changes.find((c: { requirementName: string }) => c.requirementName === 'Missing base requirement');
    expect(missingBase.diff).toBeUndefined();
    expect(missingBase.warning).toContain('No matching main requirement found');
    const nearMiss = edgePayload.changes.find((c: { requirementName: string }) => c.requirementName === 'Clock  drift correction');
    expect(nearMiss.diff).toContain('+NEAR_MISS_SPACING_BODY');
    expect(nearMiss.warning).toContain('only in case or spacing');

    const noMainJson = await cli(['spec', 'diff', 'no-main-cap', '--change', 'edge-cases', '--json']);
    expect(noMainJson.exitCode, noMainJson.stdout + noMainJson.stderr).toBe(0);
    const noMainPayload = JSON.parse(noMainJson.stdout);
    const added = noMainPayload.changes.find((c: { operation: string }) => c.operation === 'ADDED');
    expect(added.warning).toBeUndefined();
    const orphaned = noMainPayload.changes.find((c: { operation: string }) => c.operation === 'MODIFIED');
    expect(orphaned.diff).toBeUndefined();
    expect(orphaned.warning).toContain(path.join('tspec', 'specs', 'no-main-cap', 'spec.org'));

    const noMainText = await cli(['spec', 'diff', 'no-main-cap', '--change', 'edge-cases']);
    expect(noMainText.exitCode, noMainText.stdout + noMainText.stderr).toBe(0);
    expect(noMainText.stdout).toContain('ORPHANED_MOD_BODY');
    expect(noMainText.stdout).not.toContain('+ORPHANED_MOD_BODY');

    expect(await snapshotDir(workspace)).toEqual(before);

    // Read failure propagation: delta specs path is a file instead of a directory.
    await write('tspec/changes/broken-delta/specs', 'not a directory\n');
    const brokenDelta = await cli(['spec', 'diff', 'audio-sync', '--change', 'broken-delta']);
    expect(brokenDelta.exitCode).not.toBe(0);
    expect(brokenDelta.stdout).not.toContain('No requirement changes.');

    // Read failure propagation: main spec path is a directory instead of a file.
    const mainSpecPath = path.join(workspace, 'tspec', 'specs', 'audio-sync', 'spec.org');
    await fs.rm(mainSpecPath);
    await fs.mkdir(mainSpecPath);
    const brokenMain = await cli(['spec', 'diff', 'audio-sync', '--change', 'audio-attention']);
    expect(brokenMain.exitCode).not.toBe(0);
    expect(brokenMain.stdout).not.toContain('No main spec at');
  });

  it('enforces target bounds, hides invisible targets with identical errors, and retires change show --diff', async () => {
    await write('tspec/changes/.hidden-change/specs/audio-sync/spec.org', '* Purpose\nHidden.\n');
    await write('tspec/changes/archive/2026-01-01-old/specs/audio-sync/spec.org', '* Purpose\nArchived.\n');
    await write('tspec/changes/audio-attention/specs/.hidden-cap/spec.org', '* Purpose\nHidden cap.\n');
    await write(
      'tspec/changes/audio-attention/specs/platform/nested-cap/spec.org',
      [
        '#+TITLE: nested-cap Delta',
        '',
        '* ADDED Requirements',
        '',
        '** Requirement: Nested added',
        'NESTED_ADDED_BODY',
        '',
        '*** Scenario: Added',
        '- *WHEN* added',
        '- *THEN* shown',
        '',
      ].join('\n')
    );

    const before = await snapshotDir(workspace);

    const missingCap = await cli(['spec', 'diff', '--change', 'audio-attention']);
    expect(missingCap.exitCode).not.toBe(0);

    const missingChange = await cli(['spec', 'diff', 'audio-sync']);
    expect(missingChange.exitCode).not.toBe(0);
    expect(missingChange.stderr).toContain('--change <name>');

    const missingChangeJson = await cli(['spec', 'diff', 'audio-sync', '--json']);
    expect(missingChangeJson.exitCode).not.toBe(0);
    expect(JSON.parse(missingChangeJson.stdout).status[0].fix).toContain('--change <name>');

    for (const slug of ['nonexistent', '.hidden-change', 'archive', '../escape']) {
      const result = await cli(['spec', 'diff', 'audio-sync', '--change', slug, '--json']);
      expect(result.exitCode, slug).not.toBe(0);
      const payload = JSON.parse(result.stdout);
      expect(payload.status[0].code).toBe('spec_error');
      expect(payload.status[0].message).toBe(`Change '${slug}' is unavailable in this planning root.`);
    }

    for (const cap of ['nonexistent', '.hidden-cap', '../escape', 'platform/.secret']) {
      const result = await cli(['spec', 'diff', cap, '--change', 'audio-attention', '--json']);
      expect(result.exitCode, cap).not.toBe(0);
      const payload = JSON.parse(result.stdout);
      expect(payload.status[0].code).toBe('spec_error');
      expect(payload.status[0].message).toBe(`Capability '${cap}' is unavailable in change 'audio-attention'.`);
    }

    const nestedDiff = await cli(['spec', 'diff', 'platform/nested-cap', '--change', 'audio-attention', '--json']);
    expect(nestedDiff.exitCode, nestedDiff.stdout + nestedDiff.stderr).toBe(0);
    expect(JSON.parse(nestedDiff.stdout).changes).toHaveLength(1);

    const retiredText = await cli(['change', 'show', 'audio-attention', '--diff']);
    expect(retiredText.exitCode).not.toBe(0);
    expect(retiredText.stderr).toContain('tspec spec diff <capability> --change <slug>');
    expect(retiredText.stdout).not.toContain('ADDED: Echo cancellation');

    const retiredJson = await cli(['change', 'show', 'audio-attention', '--diff', '--json']);
    expect(retiredJson.exitCode).not.toBe(0);
    const retiredPayload = JSON.parse(retiredJson.stdout);
    expect(retiredPayload.status[0].code).toBe('unknown_option');
    expect(retiredPayload.status[0].fix).toContain('tspec spec diff <capability> --change <slug>');

    expect(await snapshotDir(workspace)).toEqual(before);
  });
});
