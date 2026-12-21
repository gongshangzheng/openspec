import { describe, expect, it } from 'vitest';
import {
  formatIdeRestart,
  resolveIdeRestartSurface,
} from '../../src/core/shared/ide-restart.js';

describe('resolveIdeRestartSurface', () => {
  it('names skills for IDE-resident tools', () => {
    expect(resolveIdeRestartSurface(['cursor'])).toBe('skills');
  });

  it('returns null for CLI tools or no tools', () => {
    expect(resolveIdeRestartSurface(['claude'])).toBeNull();
    expect(resolveIdeRestartSurface(['codex'])).toBeNull();
    expect(resolveIdeRestartSurface(['cursor', 'cursor', 'claude'])).toBe('skills');
    expect(resolveIdeRestartSurface([])).toBeNull();
  });
});

describe('formatIdeRestart', () => {
  it('formats the restart line for IDE-resident tools', () => {
    expect(formatIdeRestart(['cursor'])).toBe('Restart your IDE to refresh skills.');
  });

  it('returns null for CLI tools', () => {
    expect(formatIdeRestart(['claude'])).toBeNull();
  });
});
