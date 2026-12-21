import { describe, expect, it, afterEach } from 'vitest';
import * as projectDir from '../../src/core/project-dir.js';

describe('project-dir planning root resolution', () => {
  const previous = process.env.TSPEC_DIR;

  afterEach(() => {
    if (previous === undefined) delete process.env.TSPEC_DIR;
    else process.env.TSPEC_DIR = previous;
  });

  it('defaults to tspec/ and never auto-detects .torcho/tspec/', () => {
    delete process.env.TSPEC_DIR;
    expect(projectDir.resolvePlanningDir()).toBe('tspec');
    expect(projectDir.resolvePlanningRootPath('/repo')).toBe('/repo/tspec');
  });

  it('uses TSPEC_DIR when explicitly set', () => {
    process.env.TSPEC_DIR = '.torcho/tspec';
    expect(projectDir.resolvePlanningDir()).toBe('.torcho/tspec');
    expect(projectDir.resolvePlanningRootPath('/repo')).toBe('/repo/.torcho/tspec');
  });

  it('exposes no legacy openspec directory compatibility surface', () => {
    expect('LEGACY_OPENSPEC_DIR_NAME' in projectDir).toBe(false);
    expect('hasLegacyOpenSpecDir' in projectDir).toBe(false);
    expect('formatLegacyOpenSpecError' in projectDir).toBe(false);
  });
});
