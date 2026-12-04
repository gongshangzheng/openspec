import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import {
  abortPendingEvents,
  isTelemetryEnabled,
  maybeShowTelemetryNotice,
  shutdown,
  trackCommand,
} from '../../src/telemetry/index.js';
import { getTelemetryConfig } from '../../src/telemetry/config.js';

describe('telemetry/index', () => {
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  let fetchSpy: ReturnType<typeof vi.spyOn<typeof globalThis, 'fetch'>>;

  beforeEach(() => {
    // Create unique temp directory for each test using UUID
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-telemetry-test-'));

    // Save original env
    originalEnv = { ...process.env };

    // Isolate global config to the temp dir via XDG (same path getGlobalConfig uses)
    process.env.XDG_CONFIG_HOME = tempDir;
    process.env.HOME = tempDir;
    process.env.USERPROFILE = tempDir;
    process.env.APPDATA = path.join(tempDir, 'appdata');

    // Clear all mocks
    vi.clearAllMocks();

    // Notice is written to stderr so it never pollutes stdout (raw/JSON output)
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Telemetry must never reach the real network in tests
    fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 200 }));
  });

  afterEach(async () => {
    // Restore original env
    process.env = originalEnv;

    // Clean up temp directory
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }

    await shutdown();

    // Restore all mocks
    vi.restoreAllMocks();
  });

  /**
   * Clear every telemetry signal, leaving the default state: off. Telemetry is
   * opt-in, so "no opt-out present" is no longer an opt-in.
   */
  function resetTelemetrySignals() {
    delete process.env.OPENSPEC_TELEMETRY;
    delete process.env.DO_NOT_TRACK;
    delete process.env.CI;
  }

  /** Explicit opt-in through the environment, as an opted-in shell would. */
  function optInTelemetry() {
    resetTelemetrySignals();
    process.env.OPENSPEC_TELEMETRY = '1';
  }

  /** Write an isolated global telemetry section for synchronous gate tests. */
  function writeTelemetryConfig(telemetry: Record<string, unknown>): void {
    const configDir = path.join(tempDir, 'openspec');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'config.json'),
      JSON.stringify({ telemetry })
    );
  }

  describe('isTelemetryEnabled', () => {
    it('should be disabled when nothing opts in (no env signal, no config)', () => {
      resetTelemetrySignals();

      expect(isTelemetryEnabled()).toBe(false);
    });

    it('should be disabled when a config file exists but does not opt in', () => {
      resetTelemetrySignals();
      writeTelemetryConfig({ anonymousId: 'id-only', noticeSeen: true });

      expect(isTelemetryEnabled()).toBe(false);
    });

    it.each(['1', 'true', 'YES', ' on '])(
      'should be enabled for OPENSPEC_TELEMETRY=%s (explicit opt-in)',
      (value) => {
        resetTelemetrySignals();
        process.env.OPENSPEC_TELEMETRY = value;
        expect(isTelemetryEnabled()).toBe(true);
      }
    );

    it.each(['0', 'false', 'FALSE', ' no ', 'off', '', 'anything'])(
      'should be disabled for OPENSPEC_TELEMETRY=%s (opt-in fails safe)',
      (value) => {
        resetTelemetrySignals();
        process.env.OPENSPEC_TELEMETRY = value;
        expect(isTelemetryEnabled()).toBe(false);
      }
    );

    it.each(['1', 'true', 'TRUE', ' Yes ', 'on', 'anything'])(
      'should be disabled for DO_NOT_TRACK=%s even after opting in',
      (value) => {
        optInTelemetry();
        process.env.DO_NOT_TRACK = value;
        expect(isTelemetryEnabled()).toBe(false);
      }
    );

    it.each(['0', 'false', ' no ', 'off', ''])(
      'should stay enabled for DO_NOT_TRACK=%s when opted in',
      (value) => {
        optInTelemetry();
        process.env.DO_NOT_TRACK = value;
        expect(isTelemetryEnabled()).toBe(true);
      }
    );

    it('should return false when CI=true', () => {
      resetTelemetrySignals();
      process.env.CI = 'true';
      expect(isTelemetryEnabled()).toBe(false);
    });

    it.each(['1', 'yes', 'TRUE', 'on'])(
      'should be disabled for CI=%s even after opting in',
      (value) => {
        optInTelemetry();
        process.env.CI = value;
        expect(isTelemetryEnabled()).toBe(false);
      }
    );

    it.each(['false', '0', 'no', 'off', ''])(
      'should stay enabled when CI=%s (explicitly off)',
      (value) => {
        optInTelemetry();
        process.env.CI = value;
        expect(isTelemetryEnabled()).toBe(true);
      }
    );

    it('should return false when telemetry.enabled is false in global config', () => {
      resetTelemetrySignals();
      writeTelemetryConfig({ enabled: false });

      expect(isTelemetryEnabled()).toBe(false);
    });

    it('should return false when telemetry.enabled is missing (opt-in default)', () => {
      resetTelemetrySignals();
      writeTelemetryConfig({ anonymousId: 'id-only' });

      expect(isTelemetryEnabled()).toBe(false);
    });

    it('should return true when telemetry.enabled is true', () => {
      resetTelemetrySignals();
      writeTelemetryConfig({ enabled: true });

      expect(isTelemetryEnabled()).toBe(true);
    });

    it('should let an explicit env opt-in win over telemetry.enabled false', () => {
      optInTelemetry();
      writeTelemetryConfig({ enabled: false });

      expect(isTelemetryEnabled()).toBe(true);
    });

    it('should let OPENSPEC_TELEMETRY=0 win over telemetry.enabled true', () => {
      resetTelemetrySignals();
      process.env.OPENSPEC_TELEMETRY = '0';
      writeTelemetryConfig({ enabled: true });

      expect(isTelemetryEnabled()).toBe(false);
    });

    it('should let DO_NOT_TRACK=1 win over telemetry.enabled true', () => {
      resetTelemetrySignals();
      process.env.DO_NOT_TRACK = '1';
      writeTelemetryConfig({ enabled: true });

      expect(isTelemetryEnabled()).toBe(false);
    });

    it('should let CI win over telemetry.enabled true', () => {
      resetTelemetrySignals();
      process.env.CI = '1';
      writeTelemetryConfig({ enabled: true });

      expect(isTelemetryEnabled()).toBe(false);
    });

    it('should return false when the global config file cannot be parsed', () => {
      resetTelemetrySignals();
      const configDir = path.join(tempDir, 'openspec');
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(path.join(configDir, 'config.json'), '{ invalid json }');

      expect(isTelemetryEnabled()).toBe(false);
    });
  });

  describe('default state (opt-in)', () => {
    it('should send nothing, print no notice and write no config on a default run', async () => {
      resetTelemetrySignals();

      expect(isTelemetryEnabled()).toBe(false);

      await maybeShowTelemetryNotice();
      await trackCommand('list', '1.0.0');
      await shutdown();

      // No disclosure, no network I/O, no identity: the file was never created.
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(tempDir, 'openspec', 'config.json'))).toBe(false);
      const config = await getTelemetryConfig();
      expect(config.anonymousId).toBeUndefined();
      expect(config.noticeSeen).toBeUndefined();
    });

    it('should stay silent when a config file exists without an opt-in', async () => {
      resetTelemetrySignals();
      writeTelemetryConfig({ anonymousId: 'existing-id' });

      await maybeShowTelemetryNotice();
      await trackCommand('list', '1.0.0');
      await shutdown();

      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('maybeShowTelemetryNotice', () => {
    it('should not show notice when telemetry is disabled', async () => {
      process.env.OPENSPEC_TELEMETRY = '0';

      await maybeShowTelemetryNotice();

      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it('should not show notice when telemetry.enabled is false', async () => {
      resetTelemetrySignals();
      writeTelemetryConfig({ enabled: false });

      await maybeShowTelemetryNotice();

      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it('should show notice on the first non-silent run, then never repeat it', async () => {
      optInTelemetry();

      await maybeShowTelemetryNotice();
      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('OpenSpec collects anonymous usage stats')
      );

      // noticeSeen is now persisted: a second run stays quiet.
      await maybeShowTelemetryNotice();
      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
    });

    it('should suppress the notice in silent (--json) mode and defer the disclosure', async () => {
      optInTelemetry();

      // A first-ever run in --json mode must not pollute stdout.
      await maybeShowTelemetryNotice({ silent: true });
      expect(consoleErrorSpy).not.toHaveBeenCalled();

      // The disclosure must be deferred, not consumed: noticeSeen stays unset.
      expect((await getTelemetryConfig()).noticeSeen).toBeFalsy();

      // Disclosure is only deferred, not skipped: the next non-JSON run shows it.
      await maybeShowTelemetryNotice();
      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('OpenSpec collects anonymous usage stats')
      );
    });
  });

  /** The disclosure gate: trackCommand sends nothing until the notice was shown. */
  function markNoticeSeen(): void {
    writeTelemetryConfig({ noticeSeen: true });
  }

  describe('trackCommand', () => {
    beforeEach(() => {
      // Every case here is about what happens *after* the disclosure.
      optInTelemetry();
      markNoticeSeen();
    });

    it('should send nothing when telemetry is disabled', async () => {
      process.env.OPENSPEC_TELEMETRY = '0';

      await trackCommand('test', '1.0.0');
      await shutdown();

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should send nothing when telemetry.enabled is false', async () => {
      resetTelemetrySignals();
      writeTelemetryConfig({ enabled: false, anonymousId: 'keep-me' });

      await trackCommand('test', '1.0.0');
      await shutdown();

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should post one capture event to the batch endpoint when enabled', async () => {
      optInTelemetry();

      await trackCommand('test', '1.0.0');
      await shutdown();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, options] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://edge.openspec.dev/batch/');
      expect(options.method).toBe('POST');

      const payload = JSON.parse(String(options.body));
      expect(payload.api_key).toEqual(expect.any(String));
      expect(payload.batch).toHaveLength(1);
      const event = payload.batch[0];
      expect(event.type).toBe('capture');
      expect(event.event).toBe('command_executed');
      expect(event.distinct_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(event.timestamp).toEqual(expect.any(String));
      expect(event.properties).toEqual({
        command: 'test',
        version: '1.0.0',
        surface: 'cli',
        $ip: null,
      });
    });

    it('should bound the request with a timeout signal', async () => {
      optInTelemetry();

      await trackCommand('test', '1.0.0');
      await shutdown();

      const [, options] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(options.signal).toBeInstanceOf(AbortSignal);
    });

    it('should swallow a network error silently', async () => {
      optInTelemetry();
      fetchSpy.mockRejectedValueOnce(new Error('network down'));

      await trackCommand('test', '1.0.0');
      await expect(shutdown()).resolves.not.toThrow();
    });

    it('should swallow an abort silently', async () => {
      optInTelemetry();
      fetchSpy.mockRejectedValueOnce(new DOMException('This operation was aborted', 'AbortError'));

      await trackCommand('test', '1.0.0');
      await expect(shutdown()).resolves.not.toThrow();
    });

    it('should swallow a non-2xx response silently', async () => {
      optInTelemetry();
      fetchSpy.mockResolvedValueOnce(new Response('forbidden', { status: 403 }));

      await trackCommand('test', '1.0.0');
      await expect(shutdown()).resolves.not.toThrow();
    });

    it('should dispose the response body of a successful response before the event settles', async () => {
      // Undici holds the connection until the body is consumed or canceled;
      // an undisposed body would let the socket outlive shutdown().
      optInTelemetry();
      const response = new Response('{"status": 1}', { status: 200 });
      fetchSpy.mockResolvedValueOnce(response);

      await trackCommand('test', '1.0.0');
      await shutdown();

      expect(response.bodyUsed).toBe(true);
    });

    it('should dispose the response body of a non-2xx response before the event settles', async () => {
      optInTelemetry();
      const response = new Response('rate limited', { status: 429 });
      fetchSpy.mockResolvedValueOnce(response);

      await trackCommand('test', '1.0.0');
      await shutdown();

      expect(response.bodyUsed).toBe(true);
    });
  });

  describe('disclosure before collection', () => {
    it('should send nothing on a first --json run, whose notice is deferred', async () => {
      optInTelemetry();

      // --json defers the notice to keep stdout parseable, so the user has
      // not been told anything yet — and must not be tracked yet either.
      await maybeShowTelemetryNotice({ silent: true });
      await trackCommand('list', '1.0.0');
      await shutdown();

      expect(fetchSpy).not.toHaveBeenCalled();
      // No anonymous id was created for a user who never saw the notice.
      expect((await getTelemetryConfig()).anonymousId).toBeUndefined();

      // The first run that actually shows the notice starts the tracking.
      await maybeShowTelemetryNotice();
      await trackCommand('list', '1.0.0');
      await shutdown();

      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('shutdown', () => {
    /** Seed the disclosure gate so an opted-in run actually sends an event. */
    function optInWithNoticeSeen(): void {
      optInTelemetry();
      writeTelemetryConfig({ noticeSeen: true });
    }

    it('should not throw when nothing is pending', async () => {
      await expect(shutdown()).resolves.not.toThrow();
    });

    it('should flush an in-flight event before returning', async () => {
      optInWithNoticeSeen();

      let settle!: (response: Response) => void;
      fetchSpy.mockImplementationOnce(
        () => new Promise<Response>((resolve) => (settle = resolve))
      );

      await trackCommand('test', '1.0.0');

      let flushed = false;
      const flushing = shutdown().then(() => {
        flushed = true;
      });

      // The event is still in flight, so shutdown must still be waiting.
      await Promise.resolve();
      expect(flushed).toBe(false);

      settle(new Response(null, { status: 200 }));
      await flushing;
      expect(flushed).toBe(true);
    });

    it('should abort an in-flight request rather than wait out its timeout', async () => {
      // An unreachable endpoint leaves the request pending for the full 1000ms
      // timeout. postAction no longer awaits the flush, but the open socket
      // still holds the event loop open, so exit waits anyway. Aborting is what
      // keeps an opted-in CLI exit fast.
      optInWithNoticeSeen();

      let requestSignal: AbortSignal | undefined;
      fetchSpy.mockImplementationOnce((_url, init) => {
        requestSignal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          requestSignal?.addEventListener('abort', () => {
            reject(new DOMException('This operation was aborted', 'AbortError'));
          });
        });
      });

      await trackCommand('test', '1.0.0');
      expect(requestSignal?.aborted).toBe(false);

      const startedAt = Date.now();
      await expect(shutdown()).resolves.toBeUndefined();
      const elapsedMs = Date.now() - startedAt;

      expect(requestSignal?.aborted).toBe(true);
      // Well inside the request timeout, which is what the user would have felt.
      expect(elapsedMs).toBeLessThan(500);
    });

    it('should stop waiting even when the request ignores its abort signal', async () => {
      optInWithNoticeSeen();

      // A transport that never settles and never honors the signal: shutdown is
      // bounded, so it must still return rather than hang the exit forever.
      fetchSpy.mockImplementationOnce(() => new Promise<Response>(() => {}));

      await trackCommand('test', '1.0.0');

      const startedAt = Date.now();
      await expect(shutdown()).resolves.toBeUndefined();

      expect(Date.now() - startedAt).toBeLessThan(500);
    });

    it('should abort nothing when the event already settled', async () => {
      optInWithNoticeSeen();

      let requestSignal: AbortSignal | undefined;
      fetchSpy.mockImplementationOnce((_url, init) => {
        requestSignal = init?.signal ?? undefined;
        return Promise.resolve(new Response(null, { status: 204 }));
      });

      await trackCommand('test', '1.0.0');
      await shutdown();

      expect(requestSignal?.aborted).toBe(false);
    });

    it('should abort every in-flight request on demand, for an exit cleanup path', async () => {
      optInWithNoticeSeen();

      const signals: AbortSignal[] = [];
      fetchSpy.mockImplementation((_url, init) => {
        if (init?.signal) {
          signals.push(init.signal);
        }
        return new Promise<Response>(() => {});
      });

      await trackCommand('test', '1.0.0');
      await trackCommand('list', '1.0.0');
      expect(signals).toHaveLength(2);
      expect(signals.map((signal) => signal.aborted)).toEqual([false, false]);

      abortPendingEvents();

      expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
    });
  });

  describe('published dependency tree (#1390)', () => {
    it('ships no posthog packages to consumers', () => {
      // Downstream supply-chain age policies (pnpm minimumReleaseAge) broke
      // installs whenever the posthog subtree had a release younger than the
      // policy window — which, at posthog's publish cadence, was most days.
      // Telemetry now speaks the wire format directly; nothing in the
      // published manifest may reintroduce that tree.
      const manifest = JSON.parse(
        fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf-8')
      ) as {
        dependencies?: Record<string, string>;
        optionalDependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
      };

      const shipped = {
        ...manifest.dependencies,
        ...manifest.optionalDependencies,
        ...manifest.peerDependencies,
      };
      const posthogDeps = Object.keys(shipped).filter((name) =>
        name.toLowerCase().includes('posthog')
      );
      expect(posthogDeps).toEqual([]);
    });

    it('imports no posthog module anywhere in src', () => {
      const hits: string[] = [];
      const walk = (dir: string): void => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else if (entry.name.endsWith('.ts')) {
            const content = fs.readFileSync(full, 'utf-8');
            if (/from\s+['"](posthog|@posthog)/.test(content)) {
              hits.push(full);
            }
          }
        }
      };
      walk(path.join(process.cwd(), 'src'));
      expect(hits).toEqual([]);
    });
  });
});
