// =============================================================================
// PostHog — application-layer observability (errors + product analytics)
// =============================================================================
// Single application-layer tool per the locked observability decision: PostHog
// covers errors, product events, and session replay; Prometheus/Grafana cover
// infra metrics. No Sentry.
//
// Design constraints (non-negotiable):
//   - Lazy singleton: the client is created on first use from getPosthogConfig().
//   - Fully no-op when disabled or unconfigured.
//   - NEVER throws and NEVER blocks the request path. Every public function is
//     fire-and-forget; internal errors are caught and logged, never propagated.
//   - Flushed on shutdown (wired into index.ts SIGTERM/SIGINT path).
// =============================================================================
import { PostHog } from "posthog-node";
import { getPosthogConfig } from "./settings.js";
import { logger } from "../utils/logger.js";

let client: PostHog | null = null;
let initPromise: Promise<PostHog | null> | null = null;
let configured = false;

/**
 * Resolve the lazy singleton. Returns null when PostHog is disabled or has no
 * API key, in which case all public helpers become no-ops. The resolution is
 * memoized so repeated calls don't re-read settings on every request.
 */
async function getClient(): Promise<PostHog | null> {
  if (client) return client;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const cfg = await getPosthogConfig();
      if (!cfg.enabled || !cfg.api_key) {
        configured = false;
        return null;
      }
      client = new PostHog(cfg.api_key, {
        host: cfg.host || "https://us.i.posthog.com",
        // Small batch window keeps server-side memory bounded without blocking.
        flushAt: 20,
        flushInterval: 10_000,
        // Server-side: do not attempt IP geolocation on captured events.
        disableGeoip: true,
      });
      configured = true;
      logger.info({ host: cfg.host }, "posthog initialized");
      return client;
    } catch (err) {
      configured = false;
      logger.error({ err }, "posthog initialization failed; analytics disabled");
      return null;
    }
  })();

  return initPromise;
}

/**
 * Force re-resolution of the client. Call after integration settings change so
 * a newly-enabled (or rotated) PostHog config is picked up without a restart.
 */
export async function resetPosthogClient(): Promise<void> {
  try {
    if (client) await client.shutdown();
  } catch (err) {
    logger.warn({ err }, "posthog shutdown during reset failed");
  } finally {
    client = null;
    initPromise = null;
    configured = false;
  }
}

export interface ErrorContext {
  request_id?: string;
  path?: string;
  tenant_id?: string;
  role?: string;
  [key: string]: unknown;
}

/**
 * Capture an exception. Fire-and-forget: the caller is never blocked and never
 * sees a throw. Context must be pre-sanitized by the caller — do NOT pass raw
 * request bodies or headers (they may carry secrets).
 */
export function captureException(err: unknown, ctx: ErrorContext = {}): void {
  void (async () => {
    try {
      const ph = await getClient();
      if (!ph) return;
      const error = err instanceof Error ? err : new Error(String(err));
      const distinctId = ctx.tenant_id || ctx.request_id || "system";
      ph.captureException(error, distinctId, { ...ctx });
    } catch (internal) {
      logger.error({ err: internal }, "posthog captureException failed");
    }
  })();
}

/**
 * Track a product event. Fire-and-forget. `distinctId` should be a stable
 * identifier (tenant id, user id, or lead id); falls back to "system".
 */
export function trackEvent(
  distinctId: string,
  event: string,
  props: Record<string, unknown> = {},
): void {
  void (async () => {
    try {
      const ph = await getClient();
      if (!ph) return;
      ph.capture({ distinctId: distinctId || "system", event, properties: props });
    } catch (internal) {
      logger.error({ err: internal, event }, "posthog trackEvent failed");
    }
  })();
}

/**
 * Associate properties with a distinct id. Fire-and-forget.
 */
export function identify(distinctId: string, props: Record<string, unknown> = {}): void {
  void (async () => {
    try {
      const ph = await getClient();
      if (!ph) return;
      ph.identify({ distinctId, properties: props });
    } catch (internal) {
      logger.error({ err: internal }, "posthog identify failed");
    }
  })();
}

/**
 * Flush buffered events and close the client. Idempotent. Wired into the
 * graceful-shutdown path so in-flight analytics are not lost on SIGTERM.
 */
export async function shutdownPosthog(): Promise<void> {
  try {
    if (client) {
      await client.shutdown();
      logger.info("posthog flushed and shut down");
    }
  } catch (err) {
    logger.error({ err }, "posthog shutdown failed");
  } finally {
    client = null;
    initPromise = null;
  }
}

/**
 * Lightweight health probe for the integration-health gauge / settings ping.
 * Reports ok when PostHog is enabled and the client resolved, or when it is
 * intentionally disabled (not an error state).
 */
export async function ping(): Promise<{ ok: boolean; error?: string }> {
  try {
    const cfg = await getPosthogConfig();
    if (!cfg.enabled || !cfg.api_key) return { ok: true };
    const ph = await getClient();
    return ph ? { ok: true } : { ok: false, error: "client init failed" };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export function isConfigured(): boolean {
  return configured;
}
