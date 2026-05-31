import { Router } from "express";
import { requireAuth, requireRole } from "../auth/middleware.js";
import { updateSettingSchema } from "../validators/schemas.js";
import {
  listSettings,
  getSetting,
  upsertSetting,
  getPosthogConfig,
} from "../services/settings.js";
import * as twilio from "../services/twilio.js";
import * as documenso from "../services/documenso.js";
import * as email from "../services/email.js";
import * as eagleview from "../services/eagleview.js";
import * as quickbooks from "../services/quickbooks.js";
import * as abcSupply from "../services/abcSupply.js";
import * as storage from "../services/storage.js";
import * as googleCalendar from "../services/googleCalendar.js";
import * as airtable from "../services/airtable.js";
import { integrationHealthStatus } from "../services/metrics.js";
import { NotFound } from "../utils/errors.js";
import { dataLimiter } from "../middleware/rateLimits.js";

const router = Router();

// Rate-limit every settings endpoint (DB reads/writes + integration pings).
router.use(dataLimiter);

type PingResult = { ok: boolean; error?: string };

// 5s per-integration timeout so one slow upstream cannot stall the dashboard.
function withTimeout(p: Promise<PingResult>, ms = 5000): Promise<PingResult> {
  return Promise.race([
    p,
    new Promise<PingResult>((resolve) =>
      setTimeout(() => resolve({ ok: false, error: "timeout" }), ms),
    ),
  ]);
}

// ~30s cache so dashboard refreshes don't hammer every upstream on each load.
let healthCache: { at: number; data: Record<string, PingResult> } | null = null;
const HEALTH_TTL_MS = 30_000;

async function posthogPing(): Promise<PingResult> {
  const cfg = await getPosthogConfig();
  return cfg.enabled && cfg.api_key ? { ok: true } : { ok: false, error: "not configured" };
}

async function collectHealth(): Promise<Record<string, PingResult>> {
  if (healthCache && Date.now() - healthCache.at < HEALTH_TTL_MS) {
    return healthCache.data;
  }
  const checks: Array<[string, Promise<PingResult>]> = [
    ["documenso", documenso.ping()],
    ["mailgun", email.ping()],
    ["storage", storage.ping()],
    ["google_calendar", googleCalendar.ping()],
    ["airtable", airtable.ping()],
    ["posthog", posthogPing()],
    ["eagleview", eagleview.ping()],
    ["abc_supply", abcSupply.ping()],
    ["quickbooks", quickbooks.ping()],
    ["twilio", twilio.ping()],
  ];

  const settled = await Promise.allSettled(checks.map(([, p]) => withTimeout(p)));
  const data: Record<string, PingResult> = {};
  settled.forEach((r, i) => {
    const name = checks[i][0];
    const result: PingResult =
      r.status === "fulfilled" ? r.value : { ok: false, error: "ping threw" };
    data[name] = result;
    integrationHealthStatus.set({ integration: name }, result.ok ? 1 : 0);
  });

  healthCache = { at: Date.now(), data };
  return data;
}

// ---- Connection status -----------------------------------------------------
router.get(
  "/status/integrations",
  requireAuth,
  requireRole("admin", "manager"),
  async (_req, res, next) => {
    try {
      const data = await collectHealth();
      res.json(data);
    } catch (e) {
      next(e);
    }
  },
);

export default router;
