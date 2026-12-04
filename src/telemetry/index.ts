/**
 * Telemetry module for anonymous usage analytics.
 *
 * Privacy-first design:
 * - Off by default: nothing is sent unless the user explicitly opts in with
 *   OPENSPEC_TELEMETRY=1 or `openspec config set telemetry.enabled true`
 * - Only tracks command name and version
 * - No arguments, file paths, or content
 * - Opt-out always wins: DO_NOT_TRACK=1, OPENSPEC_TELEMETRY=0, or
 *   `openspec config set telemetry.enabled false`
 * - Auto-disabled in CI environments
 * - Anonymous ID is a random UUID with no relation to the user
 *
 * Events are sent with a plain fetch to PostHog's stable public `/batch/`
 * endpoint — the same one posthog-node used — instead of through the SDK.
 * The SDK's only remaining job here was the wire format: every reliability
 * knob was already forced to "send one event immediately, time-bounded,
 * never retry, never throw". Carrying `posthog-node` for that shipped its
 * fast-moving transitive tree (`@posthog/core`, `@posthog/types`, multiple
 * releases per day) to every downstream consumer, where supply-chain age
 * policies such as pnpm's `minimumReleaseAge` rejected the freshly published
 * versions and broke installs (#1390).
 */
import { randomUUID } from 'crypto';
import { getGlobalConfig, isGlobalConfigUnreadable } from '../core/global-config.js';
import { isCiEnvironment } from '../utils/ci.js';
import { getTelemetryConfig, updateTelemetryConfig } from './config.js';
import { isTelemetryOptedInByEnv, isTelemetryOptedOutByEnv } from './opt-out.js';

// PostHog API key - public key for client-side analytics
// This is safe to embed as it only allows sending events, not reading data
const POSTHOG_API_KEY = 'phc_Hthu8YvaIJ9QaFKyTG4TbVwkbd5ktcAFzVTKeMmoW2g';
// Using reverse proxy to avoid ad blockers and keep traffic on our domain
const POSTHOG_HOST = 'https://edge.openspec.dev';
const TELEMETRY_REQUEST_TIMEOUT_MS = 1000;

/**
 * How long shutdown() lets an in-flight event finish before aborting it. An
 * event already on the wire usually lands in milliseconds, so this is a real
 * chance to flush rather than a formality — but it is deliberately far below
 * TELEMETRY_REQUEST_TIMEOUT_MS, which is exit latency nobody agreed to.
 */
const SHUTDOWN_GRACE_MS = 100;

/**
 * How long shutdown() waits for the requests it aborted to actually reject, so
 * their sockets are closed before the caller (and a test) moves on. A real
 * fetch rejects on abort immediately; the bound only covers a transport that
 * ignores its signal.
 */
const ABORT_SETTLE_MS = 50;

let anonymousId: string | null = null;

/**
 * One request started by trackCommand. Its `settled` promise resolves when the
 * request is done — resolved or given up on, never rejected — so it can be
 * awaited without a catch. Its controller is the early way out of that
 * request, used when the process is leaving.
 */
interface PendingEvent {
  settled: Promise<void>;
  controller: AbortController;
}

/**
 * Requests started by trackCommand and not yet settled, so shutdown can flush
 * them before the process exits and abort the ones that outstay their welcome.
 * Each request is individually time-bounded, so awaiting them cannot stall exit
 * for more than the request timeout, and shutdown refuses to wait even that
 * long (see SHUTDOWN_GRACE_MS).
 */
const pendingEvents = new Set<PendingEvent>();

async function safeTelemetryFetch(url: string, options: RequestInit): Promise<Response> {
  try {
    const response = await fetch(url, options);
    // Telemetry never reads the body, but undici keeps the connection
    // occupied until the body is consumed or canceled — dispose of it on
    // every path so no socket outlives shutdown().
    if (response.body) {
      await response.body.cancel();
    }
    if (response.ok) {
      return response;
    }
  } catch {
    // Silent failure - telemetry should never surface network noise
  }

  return new Response(null, { status: 204 });
}

/**
 * Check if telemetry is enabled. Opt-in model: absent permission is off.
 *
 * Precedence (first match wins):
 * 1. DO_NOT_TRACK set to anything but an off-value (0/false/no/off) → disabled
 * 2. CI set to a truthy/on value → disabled (same rule as version-check)
 * 3. OPENSPEC_TELEMETRY set → enabled only for an on-value (1/true/yes/on),
 *    any other value (0/false/no/off or garbage) is disabled; an explicit
 *    env opt-in outranks the global config
 * 4. global config file exists but cannot be parsed → disabled
 * 5. global config telemetry.enabled === true → enabled
 * 6. otherwise disabled (unset config means off)
 *
 * Kept synchronous so call sites need not become async. Reads config via
 * sync getGlobalConfig() rather than async getTelemetryConfig().
 */
export function isTelemetryEnabled(): boolean {
  // The DO_NOT_TRACK standard and an explicit OPENSPEC_TELEMETRY off-value.
  // Both are read tolerantly (see opt-out.ts): an opt-out that only worked
  // for one exact spelling would leave users tracked who believe they are not.
  if (isTelemetryOptedOutByEnv()) {
    return false;
  }

  // Auto-disable in CI environments (providers use true/1/yes/…), even when
  // the user opted in: CI credentials are not the user's consent.
  if (isCiEnvironment()) {
    return false;
  }

  // Explicit env opt-in wins over the config. Checked before the config read
  // so an opted-in shell never depends on the config file at all.
  if (isTelemetryOptedInByEnv()) {
    return true;
  }

  // A config file that cannot be parsed reads as defaults, which carry no
  // opt-in, but the file itself may hold one. Unknown is not consent.
  if (isGlobalConfigUnreadable()) {
    return false;
  }

  // Config opt-in, in the one form the spec names. Anything else — including
  // a missing section — stays off.
  return getGlobalConfig().telemetry?.enabled === true;
}

/**
 * Get or create the anonymous user ID.
 * Lazily generates a UUID on first call and persists it.
 */
export async function getOrCreateAnonymousId(): Promise<string> {
  // Return cached value if available
  if (anonymousId) {
    return anonymousId;
  }

  // Try to load from config
  const config = await getTelemetryConfig();
  if (config.anonymousId) {
    anonymousId = config.anonymousId;
    return anonymousId;
  }

  // Generate new UUID and persist
  anonymousId = randomUUID();
  await updateTelemetryConfig({ anonymousId });
  return anonymousId;
}

/**
 * Wait for `waitFor`, but never longer than `ms`. The timer is cleared as soon
 * as the race is over: a scheduled-but-forgotten timeout would itself keep the
 * event loop — and so the process — alive for the rest of its duration, which
 * is the very latency this module must not contribute.
 */
async function raceWithTimer(waitFor: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });

  try {
    await Promise.race([waitFor, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Send one capture event to PostHog's batch endpoint. Fire-and-forget:
 * bounded by the request timeout, never throws, never retries.
 */
function sendEvent(distinctId: string, event: string, properties: Record<string, unknown>): void {
  const body = JSON.stringify({
    api_key: POSTHOG_API_KEY,
    batch: [
      {
        type: 'capture',
        event,
        distinct_id: distinctId,
        properties,
        timestamp: new Date().toISOString(),
      },
    ],
  });

  // Two ways out of the request: the timeout that bounds it unconditionally,
  // and this controller, which shutdown() fires to give up earlier than the
  // timeout once the process is on its way out.
  const controller = new AbortController();
  const settled = safeTelemetryFetch(`${POSTHOG_HOST}/batch/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    signal: AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(TELEMETRY_REQUEST_TIMEOUT_MS),
    ]),
  }).then(() => undefined);

  const pending: PendingEvent = { settled, controller };
  pendingEvents.add(pending);
  void settled.finally(() => pendingEvents.delete(pending));
}

/**
 * Track a command execution.
 *
 * @param commandName - The command name (e.g., 'init', 'change:apply')
 * @param version - The OpenSpec version
 */
export async function trackCommand(commandName: string, version: string): Promise<void> {
  if (!isTelemetryEnabled()) {
    return;
  }

  try {
    // Disclosure before collection. A --json run defers the notice (printing
    // it would corrupt machine-readable output), and for a user whose runs
    // are all --json it may never have appeared — so nothing is sent, and no
    // anonymous id is created, until the notice has actually been shown.
    if (!(await getTelemetryConfig()).noticeSeen) {
      return;
    }

    const userId = await getOrCreateAnonymousId();

    sendEvent(userId, 'command_executed', {
      command: commandName,
      version: version,
      surface: 'cli',
      $ip: null, // Explicitly disable IP tracking
    });
  } catch {
    // Silent failure - telemetry should never break CLI
  }
}

/**
 * Show first-run telemetry notice if not already seen.
 */
export async function maybeShowTelemetryNotice(
  options: { silent?: boolean } = {}
): Promise<void> {
  if (!isTelemetryEnabled()) {
    return;
  }

  try {
    const config = await getTelemetryConfig();
    if (config.noticeSeen) {
      return;
    }

    // In --json mode the notice would pollute stdout and break parsers, so
    // defer it: skip the notice AND leave noticeSeen unset so the disclosure
    // still appears on the user's first later non-JSON run.
    if (options.silent) {
      return;
    }

    // Display notice on stderr, not stdout: stdout is reserved for command
    // output (raw passthrough text, JSON, etc.) and must stay parser/pipe-safe.
    console.error(
      'Note: OpenSpec collects anonymous usage stats. Opt out: OPENSPEC_TELEMETRY=0 or openspec config set telemetry.enabled false'
    );

    // Mark as seen
    await updateTelemetryConfig({ noticeSeen: true });
  } catch {
    // Silent failure - telemetry should never break CLI
  }
}

/**
 * Abort every request still in flight, now instead of at its own timeout.
 * Exported so an exit cleanup path can release the sockets without waiting on
 * them: what is aborted here has already been given its chance to land.
 */
export function abortPendingEvents(): void {
  for (const event of pendingEvents) {
    event.controller.abort();
  }
}

/**
 * Flush pending telemetry events. Call this before CLI exit.
 *
 * Bounded on purpose. postAction does not await the flush (a request to an
 * unreachable endpoint must not put its timeout on the exit path), but an
 * un-awaited request whose socket is still open keeps the event loop — and so
 * the process — alive until that timeout fires. Aborting what is left after a
 * short grace closes those sockets in milliseconds, so even an explicit
 * OPENSPEC_TELEMETRY=1 with no reachable endpoint exits promptly.
 */
export async function shutdown(): Promise<void> {
  if (pendingEvents.size === 0) {
    return;
  }

  const inFlight = [...pendingEvents];
  const settled = Promise.allSettled(inFlight.map((event) => event.settled));

  try {
    // Flush first: dropping an event that would have landed in a few
    // milliseconds buys nothing the user can feel.
    await raceWithTimer(settled, SHUTDOWN_GRACE_MS);
  } finally {
    // Then give up on whatever is left, so nothing keeps the process alive
    // past the grace period. Silent failure - telemetry must never break exit.
    abortPendingEvents();
  }

  // Let the aborts reject (closing their sockets) before returning. Bounded,
  // because a transport that ignores its signal must not hang the caller.
  await raceWithTimer(settled, ABORT_SETTLE_MS);
  pendingEvents.clear();
}
