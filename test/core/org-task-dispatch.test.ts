import { describe, expect, it } from 'vitest';
import {
  normalizeOrgTaskDispatchPath,
  preflightOrgTaskDispatch,
  type OrgTaskDispatchCandidate,
} from '../../src/core/org-task-dispatch.js';

const identity = (declaredPath: string) => declaredPath;

function candidate(
  taskId: string,
  overrides: Partial<Omit<OrgTaskDispatchCandidate, 'taskId'>> = {}
): OrgTaskDispatchCandidate {
  return {
    taskId,
    files: [`src/core/${taskId}.ts`],
    isolation: 'available',
    verification: `pnpm exec vitest run test/core/${taskId}.test.ts`,
    ...overrides,
  };
}

describe('normalizeOrgTaskDispatchPath', () => {
  it('accepts both separators as one repository-relative path', () => {
    expect(normalizeOrgTaskDispatchPath('src\\core\\engine.ts')).toEqual({ ok: true, path: 'src/core/engine.ts' });
    expect(normalizeOrgTaskDispatchPath('src/core/engine.ts')).toEqual({ ok: true, path: 'src/core/engine.ts' });
  });

  it('refuses paths that do not name exactly one file inside the repository', () => {
    for (const declared of ['../outside.ts', 'src/../../outside.ts', '/etc/passwd', '\\\\server\\share\\x.ts', 'C:\\repo\\x.ts', 'src/**/*.ts', 'src//x.ts', 'src/./x.ts', 'src\\..\\x.ts', 'src/x.ts ']) {
      expect(normalizeOrgTaskDispatchPath(declared).ok, declared).toBe(false);
    }
    expect(normalizeOrgTaskDispatchPath('')).toMatchObject({ ok: false });
  });

  it('does not expand short (8.3) names', () => {
    expect(normalizeOrgTaskDispatchPath('PROGRA~1/tools/x.ts')).toEqual({ ok: true, path: 'PROGRA~1/tools/x.ts' });
  });
});

describe('preflightOrgTaskDispatch', () => {
  it('accepts a minimal batch where every writer proves files, isolation and verification', () => {
    const result = preflightOrgTaskDispatch(
      { authorized: true, candidates: [candidate('alpha'), candidate('beta')] },
      { platform: 'linux', resolveRepoFile: identity }
    );

    expect(result.verdicts).toEqual([
      { taskId: 'alpha', status: 'accepted', reasons: [] },
      { taskId: 'beta', status: 'accepted', reasons: [] },
    ]);
    expect(result.acceptedTaskIds).toEqual(['alpha', 'beta']);
    expect(result.rejectedTaskIds).toEqual([]);
    expect(result.dispatchable).toBe(true);
  });

  it('rejects every candidate and returns no batch when the round was not authorized', () => {
    const result = preflightOrgTaskDispatch(
      { authorized: false, candidates: [candidate('alpha'), candidate('beta')] },
      { platform: 'linux', resolveRepoFile: identity }
    );

    expect(result.verdicts.map((verdict) => verdict.status)).toEqual(['rejected', 'rejected']);
    for (const verdict of result.verdicts) {
      expect(verdict.reasons).toHaveLength(1);
      expect(verdict.reasons[0]).toMatchObject({ code: 'dispatch_not_authorized', files: [] });
    }
    expect(result.acceptedTaskIds).toEqual([]);
    expect(result.dispatchable).toBe(false);
  });

  it('rejects both writers when their files overlap across Windows separators and case, and returns no batch', () => {
    const result = preflightOrgTaskDispatch(
      {
        authorized: true,
        candidates: [
          candidate('alpha', { files: ['src/core/engine.ts'] }),
          candidate('beta', { files: ['src\\Core\\engine.ts'] }),
        ],
      },
      { platform: 'win32', resolveRepoFile: identity }
    );

    expect(result.verdicts.map((verdict) => verdict.status)).toEqual(['rejected', 'rejected']);
    for (const verdict of result.verdicts) {
      expect(verdict.reasons).toHaveLength(1);
      expect(verdict.reasons[0]).toMatchObject({ code: 'file_ownership_overlap', files: ['src/core/engine.ts'] });
    }
    expect(result.verdicts[0].reasons[0].detail).toContain('beta');
    expect(result.verdicts[1].reasons[0].detail).toContain('alpha');
    expect(result.acceptedTaskIds).toEqual([]);
    expect(result.dispatchable).toBe(false);
  });

  it('folds case where the platform filesystem does and keeps it distinct on Linux', () => {
    const candidates = [
      candidate('alpha', { files: ['Src/Core/Engine.ts'] }),
      candidate('beta', { files: ['src/core/engine.ts'] }),
    ];
    const options = { resolveRepoFile: identity };

    for (const platform of ['win32', 'darwin'] as const) {
      const result = preflightOrgTaskDispatch({ authorized: true, candidates }, { ...options, platform });
      expect(result.acceptedTaskIds, platform).toEqual([]);
      expect(result.verdicts[0].reasons[0].code, platform).toBe('file_ownership_overlap');
    }

    const linux = preflightOrgTaskDispatch({ authorized: true, candidates }, { ...options, platform: 'linux' });
    expect(linux.acceptedTaskIds).toEqual(['alpha', 'beta']);
  });

  it('does not assume a short name is the long name, and lets the real-path probe decide', () => {
    const short = ['PROGRA~1/tools/x.ts'];
    const long = ['Program Files/tools/x.ts'];

    const asWritten = preflightOrgTaskDispatch(
      { authorized: true, candidates: [candidate('alpha', { files: short }), candidate('beta', { files: long })] },
      { platform: 'win32', resolveRepoFile: identity }
    );
    expect(asWritten.acceptedTaskIds).toEqual(['alpha', 'beta']);

    const provenEqual = preflightOrgTaskDispatch(
      { authorized: true, candidates: [candidate('alpha', { files: short }), candidate('beta', { files: long })] },
      {
        platform: 'win32',
        resolveRepoFile: (declaredPath) => (declaredPath === short[0] ? long[0] : declaredPath),
      }
    );
    expect(provenEqual.acceptedTaskIds).toEqual([]);
    expect(provenEqual.verdicts[0].reasons[0].code).toBe('file_ownership_overlap');
  });

  it('rejects a declared file that is not a plain repository-relative path', () => {
    const result = preflightOrgTaskDispatch(
      {
        authorized: true,
        candidates: [
          candidate('alpha', { files: ['../outside.ts'] }),
          candidate('beta', { files: ['src/**/*.ts'] }),
        ],
      },
      { platform: 'linux', resolveRepoFile: identity }
    );

    expect(result.verdicts.map((verdict) => verdict.reasons.map((reason) => reason.code))).toEqual([
      ['path_escape'],
      ['path_escape'],
    ]);
    expect(result.dispatchable).toBe(false);
  });

  it('rejects a file that escapes the root through a symlink reported by the probe', () => {
    const result = preflightOrgTaskDispatch(
      { authorized: true, candidates: [candidate('alpha', { files: ['docs/linked/key.md'] })] },
      {
        platform: 'linux',
        resolveRepoFile: (declaredPath) => {
          if (declaredPath.startsWith('docs/linked/')) throw new Error('resolves to /outside/key.md');
          return declaredPath;
        },
      }
    );

    const [verdict] = result.verdicts;
    expect(verdict.status).toBe('rejected');
    expect(verdict.reasons[0].code).toBe('path_escape');
    expect(verdict.reasons[0].detail).toContain('/outside/key.md');
  });

  it('rejects declared files when no repository path probe is available', () => {
    const result = preflightOrgTaskDispatch({ authorized: true, candidates: [candidate('alpha')] }, { platform: 'linux' });

    expect(result.verdicts[0].reasons[0]).toMatchObject({ code: 'path_escape', files: ['src/core/alpha.ts'] });
    expect(result.verdicts[0].reasons[0].detail).toContain('no repository path probe');
    expect(result.dispatchable).toBe(false);
  });

  it('rejects a candidate without an available isolated workspace', () => {
    const result = preflightOrgTaskDispatch(
      {
        authorized: true,
        candidates: [
          candidate('alpha', { isolation: 'undeclared' }),
          candidate('beta', { isolation: 'unavailable' }),
          candidate('gamma', { files: ['src/core/gamma.ts'] }),
        ],
      },
      { platform: 'linux', resolveRepoFile: identity }
    );

    expect(result.verdicts[0].reasons[0]).toMatchObject({ code: 'isolation_unavailable' });
    expect(result.verdicts[0].reasons[0].detail).toContain('not declared');
    expect(result.verdicts[1].reasons[0]).toMatchObject({ code: 'isolation_unavailable' });
    expect(result.verdicts[1].reasons[0].detail).toContain('not available');
    expect(result.acceptedTaskIds).toEqual(['gamma']);
  });

  it('rejects a candidate that declares no independent verification method', () => {
    const result = preflightOrgTaskDispatch(
      {
        authorized: true,
        candidates: [
          candidate('alpha', { verification: '   ' }),
          candidate('beta', { files: ['src/core/beta.ts'], verification: undefined }),
        ],
      },
      { platform: 'linux', resolveRepoFile: identity }
    );

    expect(result.verdicts.map((verdict) => verdict.reasons[0].code)).toEqual([
      'missing_verification',
      'missing_verification',
    ]);
  });

  it('rejects a candidate that declares no files, so ownership stays undetermined', () => {
    const result = preflightOrgTaskDispatch(
      { authorized: true, candidates: [candidate('alpha', { files: [] })] },
      { platform: 'linux', resolveRepoFile: identity }
    );

    expect(result.verdicts[0].reasons[0]).toMatchObject({ code: 'missing_file_declaration', files: [] });
  });

  it('rejects a candidate whose file is already held by a running writer', () => {
    const result = preflightOrgTaskDispatch(
      {
        authorized: true,
        candidates: [
          candidate('alpha', { files: ['src/core/alpha.ts'] }),
          candidate('beta', { files: ['src/core/beta.ts'] }),
        ],
        occupiedFiles: ['src\\core\\beta.ts'],
      },
      { platform: 'win32', resolveRepoFile: identity }
    );

    expect(result.verdicts[0]).toEqual({ taskId: 'alpha', status: 'accepted', reasons: [] });
    expect(result.verdicts[1].status).toBe('rejected');
    expect(result.verdicts[1].reasons[0]).toMatchObject({ code: 'writer_occupied', files: ['src/core/beta.ts'] });
    expect(result.acceptedTaskIds).toEqual(['alpha']);
  });

  it('blocks every candidate when an occupied file cannot be proven inside the root', () => {
    const result = preflightOrgTaskDispatch(
      { authorized: true, candidates: [candidate('alpha')], occupiedFiles: ['../outside.ts'] },
      { platform: 'linux', resolveRepoFile: identity }
    );

    expect(result.verdicts[0].reasons[0].code).toBe('writer_occupied');
    expect(result.verdicts[0].reasons[0].detail).toContain('cannot be proven inside the repository root');
    expect(result.dispatchable).toBe(false);
  });

  it('collapses identical duplicate candidates and rejects conflicting ones', () => {
    const result = preflightOrgTaskDispatch(
      {
        authorized: true,
        candidates: [
          candidate('alpha'),
          candidate('alpha'),
          candidate('beta', { files: ['src/core/beta.ts'] }),
          candidate('beta', { files: ['src/core/beta-other.ts'] }),
          candidate('gamma', { files: ['src/core/gamma.ts'] }),
        ],
      },
      { platform: 'linux', resolveRepoFile: identity }
    );

    expect(result.verdicts.map((verdict) => verdict.taskId)).toEqual(['alpha', 'beta', 'gamma']);
    expect(result.verdicts[0]).toEqual({ taskId: 'alpha', status: 'accepted', reasons: [] });
    expect(result.verdicts[1].status).toBe('rejected');
    expect(result.verdicts[1].reasons.map((reason) => reason.code)).toEqual(['conflicting_candidate']);
    expect(result.verdicts[2].status).toBe('accepted');
  });

  it('returns the same verdicts for the same input', () => {
    const input = {
      authorized: true,
      candidates: [
        candidate('alpha', { files: ['src/core/shared.ts'] }),
        candidate('beta', { files: ['src/core/shared.ts', '../outside.ts'] }),
        candidate('gamma', { files: [] }),
      ],
      occupiedFiles: ['src/core/beta.ts'],
    };
    const options = { platform: 'linux' as const, resolveRepoFile: identity };

    expect(preflightOrgTaskDispatch(input, options)).toEqual(preflightOrgTaskDispatch(input, options));
  });

  it('requires a stable task id', () => {
    expect(() => preflightOrgTaskDispatch({ authorized: true, candidates: [candidate('  ')] }, { resolveRepoFile: identity })).toThrow(
      /non-empty stable task id/u
    );
  });
});
