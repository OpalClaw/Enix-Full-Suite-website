// =============================================================================
// Reusable inbound-webhook verification middleware
// =============================================================================
// Every provider webhook (Documenso, Mailgun, Google Calendar, Twilio status)
// runs through verifyWebhook(), which enforces, in order:
//   1. raw body present      → 400 if the verify-hook buffer is missing
//   2. signature valid       → 401 via a provider-specific, constant-time verifyFn
//   3. timestamp fresh        → 401 if older than maxAgeSeconds (replay defense)
//   4. idempotency            → 200 {duplicate:true} if (provider,event_id) seen
//
// The idempotency check is gated behind a try/catch that no-ops if the
// webhook_events table is missing, so the middleware is safe to deploy before
// migration 0005 — but 0005 ships in the same PR, so it is normally present.
// =============================================================================
import type { Request, Response, NextFunction, RequestHandler } from "express";
import { timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { logger } from "../utils/logger.js";

declare module "express-serve-static-core" {
  interface Request {
    /** Raw request body buffer, stashed by the express.json/urlencoded verify hook. */
    rawBody?: Buffer;
    /** The verified provider event id, set once idempotency passes. */
    webhookEventId?: string;
  }
}

export interface VerifyWebhookOptions {
  /** Stable provider slug, e.g. "documenso", "mailgun", "google", "twilio". */
  provider: string;
  /**
   * Provider-specific signature verification. Receives the raw body buffer and
   * the parsed request. MUST perform a constant-time compare internally and
   * return true only on a valid signature. Never throws.
   */
  verifyFn: (rawBody: Buffer, req: Request) => boolean | Promise<boolean>;
  /**
   * Extracts the provider-specific event id used for idempotency. Returning an
   * empty string disables the idempotency check for that request (rare).
   */
  eventIdFn: (req: Request) => string;
  /**
   * Optional header carrying a unix-seconds (or ms) timestamp. When set, the
   * request is rejected if older than maxAgeSeconds.
   */
  timestampHeader?: string;
  /** Max accepted age of a timestamped request, in seconds. Default 300. */
  maxAgeSeconds?: number;
}

/**
 * Parse a timestamp header that may be in seconds or milliseconds and return
 * its age in seconds. Returns NaN when unparseable.
 */
function ageSeconds(raw: string | undefined): number {
  if (!raw) return NaN;
  const n = Number(raw);
  if (!Number.isFinite(n)) return NaN;
  // Heuristic: > 1e12 implies milliseconds.
  const ms = n > 1e12 ? n : n * 1000;
  return (Date.now() - ms) / 1000;
}

/**
 * Record an event for idempotency. Returns true if this is the FIRST time the
 * (provider, event_id) pair has been seen, false if it is a duplicate. If the
 * webhook_events table does not yet exist (pre-0005), returns true (fail-open
 * on idempotency only — signature/timestamp gates have already passed).
 */
async function recordEvent(provider: string, eventId: string): Promise<boolean> {
  if (!eventId) return true;
  try {
    const result = await db.execute(sql`
      INSERT INTO webhook_events (provider, event_id)
      VALUES (${provider}, ${eventId})
      ON CONFLICT (provider, event_id) DO NOTHING
      RETURNING id
    `);
    // drizzle's execute returns a result whose row count / rows differ by driver;
    // node-postgres exposes `.rowCount` and `.rows`.
    const rows = (result as unknown as { rowCount?: number; rows?: unknown[] });
    const inserted = rows.rowCount ?? rows.rows?.length ?? 0;
    return inserted > 0;
  } catch (err) {
    const code = (err as { code?: string }).code;
    // 42P01 = undefined_table (table not yet created by migration 0005).
    if (code === "42P01") {
      logger.warn({ provider }, "webhook_events table missing; idempotency skipped");
      return true;
    }
    throw err;
  }
}

export function verifyWebhook(opts: VerifyWebhookOptions): RequestHandler {
  const maxAge = opts.maxAgeSeconds ?? 300;

  return async function webhookGuard(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const raw = req.rawBody;
      if (!raw || raw.length === 0) {
        logger.warn({ provider: opts.provider }, "webhook missing raw body");
        res.status(400).json({ error: "missing_raw_body" });
        return;
      }

      // ---- 2. Signature ----
      const sigOk = await opts.verifyFn(raw, req);
      if (!sigOk) {
        logger.warn({ provider: opts.provider }, "webhook signature verification failed");
        res.status(401).json({ error: "invalid_signature" });
        return;
      }

      // ---- 3. Timestamp freshness (replay defense) ----
      if (opts.timestampHeader) {
        const headerVal = req.header(opts.timestampHeader);
        const age = ageSeconds(headerVal);
        if (Number.isNaN(age) || age > maxAge || age < -maxAge) {
          logger.warn(
            { provider: opts.provider, age },
            "webhook timestamp outside accepted window",
          );
          res.status(401).json({ error: "stale_timestamp" });
          return;
        }
      }

      // ---- 4. Idempotency ----
      const eventId = opts.eventIdFn(req);
      const isFirst = await recordEvent(opts.provider, eventId);
      if (!isFirst) {
        logger.info({ provider: opts.provider, event_id: eventId }, "duplicate webhook ignored");
        res.status(200).json({ received: true, duplicate: true });
        return;
      }

      req.webhookEventId = eventId;
      next();
    } catch (err) {
      logger.error({ err, provider: opts.provider }, "webhook guard error");
      next(err);
    }
  };
}

/**
 * Constant-time hex/string signature comparison helper for verifyFn authors.
 * Returns false on any length mismatch (which Buffer.timingSafeEqual would throw on).
 */
export function timingSafeCompare(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
