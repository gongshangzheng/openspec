import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { ChangeCommand } from '../../../src/commands/change.js';
import path from 'path';
import { promises as fs } from 'fs';
import os from 'os';

describe('ChangeCommand.show', () => {
  let cmd: ChangeCommand;
  let changeName: string;
  let tempRoot: string;
  let originalCwd: string;

  beforeAll(async () => {
    cmd = new ChangeCommand();
    originalCwd = process.cwd();
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-change-command-'));
    const changesDir = path.join(tempRoot, 'tspec', 'changes', 'sample-change');
    await fs.mkdir(changesDir, { recursive: true });
    await fs.writeFile(path.join(tempRoot, 'tspec', 'config.yaml'), 'schema: spec-driven\n');
    const proposal = `# Change: Sample Change\n\n## Why\nConsistency in tests.\n\n## What Changes\n- **auth:** Add requirement`;
    await fs.writeFile(path.join(changesDir, 'proposal.md'), proposal, 'utf-8');
    process.chdir(tempRoot);
    changeName = 'sample-change';
  });

  afterAll(async () => {
    process.chdir(originalCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('show --json omits deltas by default and returns summary and sections', async () => {
    const logs: string[] = [];
    const origLog = console.log;
    try {
      console.log = (msg?: any, ...args: any[]) => {
        logs.push([msg, ...args].filter(Boolean).join(' '));
      };

      await cmd.show(changeName, { json: true });

      const parsed = JSON.parse(logs.join('\n'));
      expect(parsed.id).toBe(changeName);
      expect(parsed.summary).toBe('Consistency in tests.');
      expect(parsed.sections).toContain('Why');
      expect(parsed.sections).toContain('What Changes');
      expect(parsed).toHaveProperty('deltaCount', 1);
      expect(parsed).not.toHaveProperty('deltas');
    } finally {
      console.log = origLog;
    }
  });

  it('show --json --diff includes deltas array', async () => {
    const logs: string[] = [];
    const origLog = console.log;
    try {
      console.log = (msg?: any, ...args: any[]) => {
        logs.push([msg, ...args].filter(Boolean).join(' '));
      };

      await cmd.show(changeName, { json: true, diff: true });

      const parsed = JSON.parse(logs.join('\n'));
      expect(parsed).toHaveProperty('deltas');
      expect(Array.isArray(parsed.deltas)).toBe(true);
    } finally {
      console.log = origLog;
    }
  });

  it('show --json --section returns only the requested section body and rejects unknown names', async () => {
    const logs: string[] = [];
    const origLog = console.log;
    try {
      console.log = (msg?: any, ...args: any[]) => {
        logs.push([msg, ...args].filter(Boolean).join(' '));
      };

      await cmd.show(changeName, { json: true, section: 'Why' });

      const parsed = JSON.parse(logs.join('\n'));
      expect(parsed.section).toEqual({ name: 'Why', body: 'Consistency in tests.' });
      expect(parsed).not.toHaveProperty('deltas');
    } finally {
      console.log = origLog;
    }

    await expect(cmd.show(changeName, { json: true, section: 'Missing' })).rejects.toThrow(
      /Section 'Missing' not found\. Available sections: .*Why.*What Changes/
    );
  });

  it('error when no change specified: prints available IDs', async () => {
    const logsErr: string[] = [];
    const origErr = console.error;
    try {
      console.error = (msg?: any, ...args: any[]) => {
        logsErr.push([msg, ...args].filter(Boolean).join(' '));
      };
      await cmd.show(undefined as unknown as string, { json: false } as any);
      // Should have set exit code and printed hint
      expect(process.exitCode).toBe(1);
      const errOut = logsErr.join('\n');
      expect(errOut).toMatch(/No change specified/);
      expect(errOut).toMatch(/Available IDs/);
    } finally {
      console.error = origErr;
      process.exitCode = 0;
    }
  });

  describe('resolving a change that has no proposal.md', () => {
    it('names the missing proposal and points at status', async () => {
      await fs.mkdir(path.join(tempRoot, 'tspec', 'changes', 'scaffolded'), { recursive: true });

      await expect(cmd.show('scaffolded', { json: false })).rejects.toThrow(
        /Change "scaffolded" has no proposal\.md yet\..*tspec status --change scaffolded/s
      );
    });

    it('does not treat a stray file under changes/ as a change', async () => {
      await fs.writeFile(path.join(tempRoot, 'tspec', 'changes', 'notes.md'), 'not a change', 'utf-8');

      // Must stay the plain not-found error: `status --change notes.md` cannot work.
      await expect(cmd.show('notes.md', { json: false })).rejects.toThrow(/not found at/);
      await expect(cmd.show('notes.md', { json: false })).rejects.not.toThrow(/has no proposal\.md yet/);
    });

    it('does not read a proposal outside changes/ via a traversing name', async () => {
      // Reachable target: tspec/changes/../../proposal.md is tempRoot/proposal.md.
      // Without containment this resolves and the file is printed verbatim.
      await fs.writeFile(path.join(tempRoot, 'proposal.md'), '# Outside the changes directory', 'utf-8');
      const traversal = path.join('..', '..');

      await expect(cmd.show(traversal, { json: false })).rejects.toThrow(/not found at/);
      await expect(cmd.show(traversal, { json: false })).rejects.not.toThrow(/has no proposal\.md yet/);
    });

    it.skipIf(process.platform === 'win32')(
      'does not read a proposal symlink outside changes/',
      async () => {
        const outsideProposal = path.join(tempRoot, 'outside-proposal.md');
        const linkedProposal = path.join(
          tempRoot,
          'tspec',
          'changes',
          'linked-proposal',
          'proposal.md'
        );
        await fs.writeFile(outsideProposal, '# Outside sentinel', 'utf-8');
        await fs.mkdir(path.dirname(linkedProposal), { recursive: true });
        await fs.symlink(outsideProposal, linkedProposal);

        await expect(cmd.show('linked-proposal', { json: false })).rejects.toThrow(
          /outside the allowed directory/u
        );
      }
    );

    it.skipIf(process.platform === 'win32')(
      'allows a linked change directory as its own trust root',
      async () => {
        const sharedChange = path.join(tempRoot, 'shared-change');
        await fs.mkdir(sharedChange);
        await fs.writeFile(
          path.join(sharedChange, 'proposal.md'),
          '# Change: Shared safely\n\n## Why\n\nReuse a shared plan.\n\n## What Changes\n\n- Shared.\n',
          'utf-8'
        );
        await fs.symlink(
          sharedChange,
          path.join(tempRoot, 'tspec', 'changes', 'shared-change')
        );

        await expect(cmd.show('shared-change', { json: false })).resolves.toBeUndefined();
      }
    );

    it('does not treat a nested name as a change', async () => {
      const nested = path.join('sample-change', 'specs');
      await fs.mkdir(path.join(tempRoot, 'tspec', 'changes', 'sample-change', 'specs'), { recursive: true });

      await expect(cmd.show(nested, { json: false })).rejects.toThrow(/not found at/);
      await expect(cmd.show(nested, { json: false })).rejects.not.toThrow(/has no proposal\.md yet/);
    });
  });
});

describe('ChangeCommand title from the packaged proposal template (#1138)', () => {
  // The spec-driven template opens every proposal with the same `# Proposal`
  // heading. That names the document, not the change, so it must not become
  // the title of every change.
  let cmd: ChangeCommand;
  let tempRoot: string;
  let originalCwd: string;

  beforeAll(async () => {
    cmd = new ChangeCommand();
    originalCwd = process.cwd();
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-change-template-title-'));
    await fs.mkdir(path.join(tempRoot, 'tspec'), { recursive: true });
    await fs.writeFile(path.join(tempRoot, 'tspec', 'config.yaml'), 'schema: spec-driven\n');
    const proposals: Record<string, string> = {
      'templated-change': '# Proposal\n\n## Why\nTemplate shape.\n\n## What Changes\n- **auth:** Add requirement\n',
      'named-change': '# Proposal: Named Change\n\n## Why\nNamed.\n\n## What Changes\n- **auth:** Add requirement\n',
    };
    for (const [name, proposal] of Object.entries(proposals)) {
      const dir = path.join(tempRoot, 'tspec', 'changes', name);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'proposal.md'), proposal, 'utf-8');
    }
    process.chdir(tempRoot);
  });

  afterAll(async () => {
    process.chdir(originalCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  async function captureLog(fn: () => Promise<void>): Promise<string> {
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (msg?: any, ...args: any[]) => {
      logs.push([msg, ...args].filter(Boolean).join(' '));
    };
    try {
      await fn();
    } finally {
      console.log = origLog;
    }
    return logs.join('\n');
  }

  it('show --json falls back to the change id for a bare `# Proposal` title', async () => {
    const parsed = JSON.parse(await captureLog(() => cmd.show('templated-change', { json: true })));
    expect(parsed.title).toBe('templated-change');
  });

});
