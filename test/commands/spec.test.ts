import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

describe('spec command', () => {
  const projectRoot = process.cwd();
  const testDir = path.join(projectRoot, 'test-spec-command-tmp');
  const tspecDir = path.join(testDir, 'tspec');
  const specsDir = path.join(tspecDir, 'specs');
  const tspecBin = path.join(projectRoot, 'bin', 'tspec.js');

  beforeEach(async () => {
    await fs.mkdir(specsDir, { recursive: true });
    await fs.writeFile(path.join(tspecDir, 'config.yaml'), 'schema: spec-driven-org\n');

    const testSpec = `#+TITLE: Auth Specification

* Purpose
This is a test specification for the authentication system.

* Requirements

** Requirement: User Authentication
The system SHALL provide secure user authentication.

*** Scenario: Successful login
- *GIVEN* a user with valid credentials
- *WHEN* they submit the login form
- *THEN* they are authenticated

** Requirement: Password Reset
The system SHALL allow users to reset their password.

*** Scenario: Reset via email
- *GIVEN* a user with a registered email
- *WHEN* they request a password reset
- *THEN* they receive a reset link
`;

    await fs.mkdir(path.join(specsDir, 'auth'), { recursive: true });
    await fs.writeFile(path.join(specsDir, 'auth', 'spec.org'), testSpec);

    const testSpec2 = `#+TITLE: Payment Specification

* Purpose
This specification defines the payment processing system.

* Requirements

** Requirement: Process Payments
The system SHALL process credit card payments securely.

*** Scenario: Card payment
- *WHEN* a user submits a valid card
- *THEN* the payment is processed
`;

    await fs.mkdir(path.join(specsDir, 'payment'), { recursive: true });
    await fs.writeFile(path.join(specsDir, 'payment', 'spec.org'), testSpec2);
  });

  afterEach(async () => {
    await fs.rm(testDir, { recursive: true, force: true });
  });

  describe('spec show', () => {
    it('should display requirement catalog in text format', () => {
      const originalCwd = process.cwd();
      try {
        process.chdir(testDir);
        const output = execFileSync('node', [tspecBin, 'spec', 'show', 'auth'], {
          encoding: 'utf-8'
        });

        expect(output).toContain('Spec: auth');
        expect(output).toContain('Requirements (2):');
        expect(output).toContain('User Authentication');
        expect(output).toContain('Password Reset');
      } finally {
        process.chdir(originalCwd);
      }
    });

    it('should output requirement catalog as JSON with --json flag', () => {
      const originalCwd = process.cwd();
      try {
        process.chdir(testDir);
        const output = execFileSync('node', [tspecBin, 'spec', 'show', 'auth', '--json'], {
          encoding: 'utf-8'
        });

        const json = JSON.parse(output);
        expect(json.id).toBe('auth');
        expect(json.requirementCount).toBe(2);
        expect(json.requirements).toEqual(['User Authentication', 'Password Reset']);
      } finally {
        process.chdir(originalCwd);
      }
    });

    it('expands a single requirement in text and JSON with --req', () => {
      const originalCwd = process.cwd();
      try {
        process.chdir(testDir);
        const json = JSON.parse(
          execFileSync('node', [tspecBin, 'spec', 'show', 'auth', '--req', 'Password Reset', '--json'], {
            encoding: 'utf-8'
          })
        );
        expect(json.id).toBe('auth');
        expect(json.requirementCount).toBe(1);
        expect(json.requirements[0].name).toBe('Password Reset');
        expect(json.requirements[0].text).toContain('allow users to reset their password');
        expect(json.requirements[0].scenarios[0].name).toBe('Reset via email');

        const text = execFileSync('node', [tspecBin, 'spec', 'show', 'auth', '--req', 'Password Reset'], {
          encoding: 'utf-8'
        });
        expect(text).toContain('Requirement: Password Reset');
        expect(text).toContain('Scenario: Reset via email');
      } finally {
        process.chdir(originalCwd);
      }
    });

    it('errors when --req names a missing requirement', () => {
      const originalCwd = process.cwd();
      try {
        process.chdir(testDir);
        let error: any;
        try {
          execFileSync('node', [tspecBin, 'spec', 'show', 'auth', '--req', 'Does Not Exist'], {
            encoding: 'utf-8'
          });
        } catch (e) {
          error = e;
        }
        expect(error).toBeDefined();
        expect(error.status).not.toBe(0);
        expect(error.stderr.toString()).toContain('not found');
      } finally {
        process.chdir(originalCwd);
      }
    });
  });

  describe('spec list', () => {
    it('should list all available specs (id and title by default)', () => {
      const originalCwd = process.cwd();
      try {
        process.chdir(testDir);
        const output = execFileSync('node', [tspecBin, 'spec', 'list'], {
          encoding: 'utf-8'
        });

        expect(output).toContain('auth: Auth Specification');
        expect(output).toContain('payment: Payment Specification');
        expect(output).not.toContain('spec.org');
      } finally {
        process.chdir(originalCwd);
      }
    });

    it('should include specFile paths with --long', () => {
      const originalCwd = process.cwd();
      try {
        process.chdir(testDir);
        const output = execFileSync('node', [tspecBin, 'spec', 'list', '--long'], {
          encoding: 'utf-8'
        });

        expect(output).toContain('auth: Auth Specification (');
        expect(output).toContain('spec.org');
      } finally {
        process.chdir(originalCwd);
      }
    });

    it('should output spec list as JSON with --json flag', () => {
      const originalCwd = process.cwd();
      try {
        process.chdir(testDir);
        const output = execFileSync('node', [tspecBin, 'spec', 'list', '--json'], {
          encoding: 'utf-8'
        });

        const json = JSON.parse(output);
        expect(json).toHaveLength(2);
        expect(json.find((s: any) => s.id === 'auth')).toMatchObject({
          id: 'auth',
          title: 'Auth Specification',
        });
        expect(json.find((s: any) => s.id === 'payment')).toMatchObject({
          id: 'payment',
          title: 'Payment Specification',
        });
        expect(json[0].specFile).toContain('spec.org');
      } finally {
        process.chdir(originalCwd);
      }
    });
  });

  describe('spec validate', () => {
    it('should validate a valid spec', () => {
      const originalCwd = process.cwd();
      try {
        process.chdir(testDir);
        const output = execFileSync('node', [tspecBin, 'spec', 'validate', 'auth'], {
          encoding: 'utf-8'
        });

        expect(output).toContain("Specification 'auth' is valid");
      } finally {
        process.chdir(originalCwd);
      }
    });

    it('should output validation report as JSON with --json flag', () => {
      const originalCwd = process.cwd();
      try {
        process.chdir(testDir);
        const output = execFileSync('node', [tspecBin, 'spec', 'validate', 'auth', '--json'], {
          encoding: 'utf-8'
        });

        const json = JSON.parse(output);
        expect(json.items).toHaveLength(1);
        expect(json.items[0]).toMatchObject({ id: 'auth', type: 'spec', valid: true });
        expect(Array.isArray(json.items[0].issues)).toBe(true);
        expect(json.summary.totals).toEqual({ items: 1, passed: 1, failed: 0 });
        expect(json.summary.byType.spec).toEqual({ items: 1, passed: 1, failed: 0 });
      } finally {
        process.chdir(originalCwd);
      }
    });

    it('should validate with strict mode', () => {
      const originalCwd = process.cwd();
      try {
        process.chdir(testDir);
        const output = execFileSync('node', [tspecBin, 'spec', 'validate', 'auth', '--strict', '--json'], {
          encoding: 'utf-8'
        });

        const json = JSON.parse(output);
        expect(json.items).toHaveLength(1);
        expect(json.items[0]).toMatchObject({ id: 'auth', type: 'spec', valid: true });
        expect(json.summary.totals).toEqual({ items: 1, passed: 1, failed: 0 });
      } finally {
        process.chdir(originalCwd);
      }
    });

    it('should detect invalid spec structure', async () => {
      const invalidSpec = `#+TITLE: Invalid Specification

* Purpose

* Requirements
This section has no actual requirements
`;

      await fs.mkdir(path.join(specsDir, 'invalid'), { recursive: true });
      await fs.writeFile(path.join(specsDir, 'invalid', 'spec.org'), invalidSpec);

      const originalCwd = process.cwd();
      try {
        process.chdir(testDir);

        let exitCode = 0;
        try {
          execFileSync('node', [tspecBin, 'spec', 'validate', 'invalid'], {
            encoding: 'utf-8'
          });
        } catch (error: any) {
          exitCode = error.status;
        }

        expect(exitCode).not.toBe(0);
      } finally {
        process.chdir(originalCwd);
      }
    });
  });

  describe('error handling', () => {
    it('should handle non-existent spec gracefully', () => {
      const originalCwd = process.cwd();
      try {
        process.chdir(testDir);

        let error: any;
        try {
          execFileSync('node', [tspecBin, 'spec', 'show', 'nonexistent'], {
            encoding: 'utf-8'
          });
        } catch (e) {
          error = e;
        }

        expect(error).toBeDefined();
        expect(error.status).not.toBe(0);
        expect(error.stderr.toString()).toContain('not found');
      } finally {
        process.chdir(originalCwd);
      }
    });

    it('should handle missing specs directory gracefully', async () => {
      await fs.rm(specsDir, { recursive: true, force: true });
      const originalCwd = process.cwd();
      try {
        process.chdir(testDir);
        const output = execFileSync('node', [tspecBin, 'spec', 'list'], { encoding: 'utf-8' });
        expect(output.trim()).toBe('No items found');
      } finally {
        process.chdir(originalCwd);
      }
    });

    it('should honor --no-color (no ANSI escapes)', () => {
      const originalCwd = process.cwd();
      try {
        process.chdir(testDir);
        const output = execFileSync('node', [tspecBin, '--no-color', 'spec', 'list', '--long'], { encoding: 'utf-8' });
        const hasAnsi = /\u001b\[[0-9;]*m/.test(output);
        expect(hasAnsi).toBe(false);
      } finally {
        process.chdir(originalCwd);
      }
    });
  });
});