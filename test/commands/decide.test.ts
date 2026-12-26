import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const execFileAsync = promisify(execFile);
const TSPEC_BIN = path.resolve(process.cwd(), 'bin', 'tspec.js');

interface CliResult {
  status: number;
  stdout: string;
  stderr: string;
}

async function runTspec(args: string[], cwd: string): Promise<CliResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [TSPEC_BIN, ...args], {
      cwd,
      encoding: 'utf-8',
      env: {
        ...process.env,
        NO_COLOR: '1',
        OPEN_SPEC_INTERACTIVE: '0',
      },
    });
    return { status: 0, stdout, stderr };
  } catch (error) {
    const err = error as { code?: number; stdout?: string; stderr?: string };
    return {
      status: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? '',
    };
  }
}

describe('tspec decide and unified single-line next hints', () => {
  let tempDir: string;
  let changeDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-decide-test-'));
    fs.mkdirSync(path.join(tempDir, 'tspec', 'changes', 'demo-change'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
    changeDir = path.join(tempDir, 'tspec', 'changes', 'demo-change');
    fs.writeFileSync(
      path.join(changeDir, '.tspec.yaml'),
      'schema: spec-driven-org\nid: 22222222-2222-4222-8222-222222222222\nslug: demo-change\nstate: active\ncreated: 2026-12-26\n'
    );
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('suspends from Revising, forces single-line next across CLI commands, and resumes in place', async () => {
    const suspendJson = await runTspec(
      [
        'decide',
        '--change',
        'demo-change',
        '--pending',
        '--question',
        'Keep dual format or switch to single format?',
        '--reason',
        'Proposal revision raised a breaking compatibility question',
        '--resume-state',
        'Revising',
        '--option',
        'keep-dual-format:Support both formats temporarily',
        '--option',
        'single-format:Drop the legacy format immediately',
        '--json',
      ],
      tempDir
    );
    expect(suspendJson.status, suspendJson.stderr).toBe(0);
    const suspended = JSON.parse(suspendJson.stdout);
    expect(suspended.status).toBe('pending');
    expect(suspended.pending.resume_state).toBe('Revising');
    expect(suspended.next).toContain('Keep dual format or switch to single format?');
    expect(suspended.next).toContain('tspec decide keep-dual-format --change "demo-change" --reason "<why>"');
    expect(suspended.next).toContain('tspec decide single-format --change "demo-change" --reason "<why>"');
    expect(suspended.next).not.toContain('\n');

    expect(fs.existsSync(path.join(changeDir, 'decisions.yaml'))).toBe(true);

    const [
      statusJson,
      statusText,
      showJson,
      showText,
      listJson,
      listText,
      proposalInstrJson,
      applyInstrJson,
      archiveInstrJson,
      inspectJson,
    ] = await Promise.all([
      runTspec(['status', '--change', 'demo-change', '--json'], tempDir),
      runTspec(['status', '--change', 'demo-change'], tempDir),
      runTspec(['change', 'show', 'demo-change', '--json'], tempDir),
      runTspec(['change', 'show', 'demo-change'], tempDir),
      runTspec(['change', 'list', '--json'], tempDir),
      runTspec(['change', 'list'], tempDir),
      runTspec(['instructions', 'proposal', '--change', 'demo-change', '--json'], tempDir),
      runTspec(['instructions', 'apply', '--change', 'demo-change', '--json'], tempDir),
      runTspec(['instructions', 'archive', '--change', 'demo-change', '--json'], tempDir),
      runTspec(['decide', '--change', 'demo-change', '--json'], tempDir),
    ]);

    expect(statusJson.status, statusJson.stderr).toBe(0);
    expect(JSON.parse(statusJson.stdout).next).toBe(suspended.next);
    expect(JSON.parse(statusJson.stdout).nextSteps).toEqual([suspended.next]);

    expect(statusText.status, statusText.stderr).toBe(0);
    expect(statusText.stdout.trim().split('\n').at(-1)).toBe(`Next: ${suspended.next}`);

    expect(showJson.status, showJson.stderr).toBe(0);
    expect(JSON.parse(showJson.stdout).changes[0].change).toBe('demo-change');
    expect(JSON.parse(showJson.stdout).changes[0].next).toBeUndefined();

    expect(showText.status, showText.stderr).toBe(0);
    expect(showText.stdout).toContain('CHANGE      demo-change');
    expect(showText.stdout).not.toContain('Next:');

    expect(listJson.status, listJson.stderr).toBe(0);
    expect(JSON.parse(listJson.stdout).next).toBe(suspended.next);

    expect(listText.status, listText.stderr).toBe(0);
    expect(listText.stdout.trim().split('\n').at(-1)).toBe(`Next: ${suspended.next}`);

    expect(proposalInstrJson.status, proposalInstrJson.stderr).toBe(0);
    expect(JSON.parse(proposalInstrJson.stdout).suspended).toBe(true);
    expect(JSON.parse(proposalInstrJson.stdout).next).toBe(suspended.next);
    expect(JSON.parse(proposalInstrJson.stdout).template).toBeUndefined();

    expect(applyInstrJson.status, applyInstrJson.stderr).toBe(0);
    const applyInstrPayload = JSON.parse(applyInstrJson.stdout);
    expect(applyInstrPayload.suspended).toBe(true);
    expect(applyInstrPayload.state).toBe('blocked');
    expect(applyInstrPayload.next).toBe(suspended.next);
    expect(applyInstrPayload.instruction).toBe(suspended.next);

    expect(archiveInstrJson.status, archiveInstrJson.stderr).toBe(0);
    expect(JSON.parse(archiveInstrJson.stdout).suspended).toBe(true);
    expect(JSON.parse(archiveInstrJson.stdout).next).toBe(suspended.next);

    expect(inspectJson.status, inspectJson.stderr).toBe(0);
    expect(JSON.parse(inspectJson.stdout).status).toBe('pending');

    const [dupSuspend, blankReason, unknownSlug] = await Promise.all([
      runTspec(
        [
          'decide',
          '--change',
          'demo-change',
          '--pending',
          '--question',
          'Another question?',
          '--reason',
          'Should fail',
          '--resume-state',
          'Proposed',
          '--option',
          'opt-one:First option',
          '--json',
        ],
        tempDir
      ),
      runTspec(['decide', 'single-format', '--change', 'demo-change', '--reason', '   ', '--json'], tempDir),
      runTspec(
        ['decide', 'other-option', '--change', 'demo-change', '--reason', 'Trying wrong slug', '--json'],
        tempDir
      ),
    ]);
    expect(dupSuspend.status).not.toBe(0);
    expect(blankReason.status).not.toBe(0);
    expect(unknownSlug.status).not.toBe(0);

    const resolveJson = await runTspec(
      [
        'decide',
        'single-format',
        '--change',
        'demo-change',
        '--reason',
        'Active development defaults to breaking single-format contract',
        '--json',
      ],
      tempDir
    );
    expect(resolveJson.status, resolveJson.stderr).toBe(0);
    const resolved = JSON.parse(resolveJson.stdout);
    expect(resolved.status).toBe('resolved');
    expect(resolved.selectedSlug).toBe('single-format');
    expect(resolved.resumeState).toBe('Revising');
    expect(resolved.decisions.pending).toBeUndefined();
    expect(resolved.decisions.history).toHaveLength(1);
    expect(resolved.next).toContain('proposal');
    expect(resolved.next).not.toContain('\n');

    const afterStatus = JSON.parse(
      (await runTspec(['status', '--change', 'demo-change', '--json'], tempDir)).stdout
    );
    expect(afterStatus.pendingDecision).toBeUndefined();
    expect(afterStatus.next).toBe(resolved.next);
  }, 60_000);

  it('rejects bare letter and UUID option slugs without creating decisions.yaml', async () => {
    const [bareLetter, uuidSlug] = await Promise.all([
      runTspec(
        [
          'decide',
          '--change',
          'demo-change',
          '--pending',
          '--question',
          'Pick one?',
          '--reason',
          'Testing validation',
          '--resume-state',
          'Proposed',
          '--option',
          'A:Bare letter label',
        ],
        tempDir
      ),
      runTspec(
        [
          'decide',
          '--change',
          'demo-change',
          '--pending',
          '--question',
          'Pick one?',
          '--reason',
          'Testing validation',
          '--resume-state',
          'Proposed',
          '--option',
          '7a1c4d2e-1111-4222-8333-944455566677:UUID option',
        ],
        tempDir
      ),
    ]);
    expect(bareLetter.status).not.toBe(0);
    expect(uuidSlug.status).not.toBe(0);
    expect(fs.existsSync(path.join(changeDir, 'decisions.yaml'))).toBe(false);
  }, 30_000);

  it('emits slim description on artifact and archive instructions when not suspended', async () => {
    const [proposalInstr, proposalText, archiveInstr] = await Promise.all([
      runTspec(['instructions', 'proposal', '--change', 'demo-change', '--json'], tempDir),
      runTspec(['instructions', 'proposal', '--change', 'demo-change'], tempDir),
      runTspec(['instructions', 'archive', '--change', 'demo-change', '--json'], tempDir),
    ]);
    expect(proposalInstr.status, proposalInstr.stderr).toBe(0);
    const payload = JSON.parse(proposalInstr.stdout);
    expect(Object.keys(payload).sort()).toEqual(['description', 'key']);
    expect(payload.key).toBe('proposal');
    expect(payload.description).not.toContain('\n');

    expect(proposalText.status, proposalText.stderr).toBe(0);
    expect(proposalText.stdout.trim()).toBe(payload.description);

    expect(archiveInstr.status, archiveInstr.stderr).toBe(0);
    const archivePayload = JSON.parse(archiveInstr.stdout);
    expect(Object.keys(archivePayload).sort()).toEqual(['description', 'key']);
    expect(archivePayload.key).toBe('archive');
  }, 30_000);
});
