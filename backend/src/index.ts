// =============================================================================
// Enix API — main HTTP entrypoint
// =============================================================================
// Wiring order is deliberate:
//   1. Trust proxy + disable x-powered-by         (must precede any header logic)
//   2. Helmet + permissions-policy + COOP/HSTS    (security headers on every response)
//   3. Correlation ID                              (must come before logging/errors)
//   4. CORS allowlist (no wildcard)
//   5. Body parsing with 1MB cap
//   6. Cookie parsing
//   7. Pino request logger
//   8. Health + version (cheap, before auth-y routes)
//   9. /api/* routers
//  10. 404 then errorHandler (must be LAST)
// =============================================================================

import "dotenv/config";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { pinoHttp } from "pino-http";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";

import { logger } from "./utils/logger.js";
import { pool } from "./db/index.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { correlationId } from "./middleware/correlation.js";
import { securityHeaders } from "./middleware/securityHeaders.js";
import { metricsMiddleware } from "./middleware/metrics.js";
import { renderMetrics, metricsContentType } from "./services/metrics.js";
import { shutdownPosthog } from "./services/posthog.js";

import authRouter from "./routes/auth.js";
import publicLeadsRouter from "./routes/public_leads.js";
import leadsRouter from "./routes/leads.js";
import jobsRouter from "./routes/jobs.js";
import materialOrdersRouter from "./routes/materialOrders.js";
import customersRouter from "./routes/customers.js";
import estimatesRouter from "./routes/estimates.js";
import invoicesRouter from "./routes/invoices.js";
import smartdocsRouter from "./routes/smartdocs.js";
import tasksRouter from "./routes/tasks.js";
import appointmentsRouter from "./routes/appointments.js";
import messagesRouter from "./routes/messages.js";
import warrantiesRouter from "./routes/warranties.js";
import inspectionsRouter from "./routes/inspections.js";
import contractsRouter from "./routes/contracts.js";
import proposalsRouter from "./routes/proposals.js";
import crewsRouter from "./routes/crews.js";
import usersRouter from "./routes/users.js";
import materialsRouter from "./routes/materials.js";
import activityRouter from "./routes/activity.js";
import insuranceClaimsRouter from "./routes/insurance_claims.js";
import reviewsRouter from "./routes/reviews.js";
import paymentsRouter from "./routes/payments.js";
import settingsRouter from "./routes/settings.js";
import mailgunRouter from "./routes/integrations/mailgun.js";
import filesRouter from "./routes/files.js";
import googleCalendarWebhookRouter from "./routes/integrations/googleCalendar.js";

const app = express();

// ---- 1. Trust proxy (we're behind Nginx / Cloudflare) ----
app.set("trust proxy", 1);
app.disable("x-powered-by");

// ---- 2. Security headers ----
for (const mw of securityHeaders()) {
  app.use(mw as express.RequestHandler);
}

// ---- 3. Correlation ID ----
app.use(correlationId);

// ---- 4. CORS allowlist ----
const allowed = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
if (allowed.length === 0 && process.env.NODE_ENV === "production") {
  logger.error("CORS_ORIGINS is empty in production — refusing to start");
  process.exit(1);
}

const allowedMatchers = allowed.map((entry) => {
  if (entry.includes("*")) {
    const pattern = entry
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, "[^./]+");
    return { exact: null as string | null, regex: new RegExp(`^${pattern}$`) };
  }
  return { exact: entry, regex: null as RegExp | null };
});

function originAllowed(origin: string): boolean {
  for (const m of allowedMatchers) {
    if (m.exact !== null && m.exact === origin) return true;
    if (m.regex !== null && m.regex.test(origin)) return true;
  }
  return false;
}

app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      if (originAllowed(origin)) return cb(null, true);
      cb(new Error("origin_not_allowed"));
    },
    credentials: true,
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    maxAge: 600,
  }),
);

// ---- 5. Body parsing with 1MB cap ----
app.use(
  express.json({
    limit: "1mb",
    strict: true,
    verify: (req, _res, buf) => {
      (req as unknown as { rawBody?: Buffer }).rawBody = buf;
    },
  }),
);
app.use(
  express.urlencoded({
    extended: false,
    limit: "1mb",
    verify: (req, _res, buf) => {
      (req as unknown as { rawBody?: Buffer }).rawBody = buf;
    },
  }),
);

// ---- 6. Cookie parsing ----
app.use(cookieParser());

// ---- 7. Pino request logger (binds correlation ID into log lines) ----
// pino-http v11 introduced strict typing on `logger` that doesn't accept a
// generic Logger; cast to satisfy the type checker. Runtime behavior unchanged.
app.use(
  pinoHttp({
    logger,
    genReqId: (req: IncomingMessage & { correlationId?: string }) => {
      const id = req.correlationId;
      return id ?? randomUUID();
    },
    customLogLevel: (_req: IncomingMessage, res: ServerResponse, err?: Error) => {
      if (err || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
    customSuccessMessage: (req: IncomingMessage, res: ServerResponse) =>
      `${req.method} ${req.url} -> ${res.statusCode}`,
    customErrorMessage: (req: IncomingMessage, res: ServerResponse, err: Error) =>
      `${req.method} ${req.url} -> ${res.statusCode} (${err.message})`,
    serializers: {
      req: (req: { id: string; method: string; url: string; headers: Record<string, unknown> }) => ({
        id: req.id,
        method: req.method,
        url: req.url,
        // Note: pino global redact handles authorization/cookie headers already.
      }),
    },
  } as unknown as Parameters<typeof pinoHttp>[0]),
);

// ---- 7b. Metrics middleware (times every request; low-cardinality route) ----
app.use(metricsMiddleware);

// ---- /metrics (Prometheus scrape target; NOT under /api) ----
// Access gate: loopback/private-network source IP, OR a bearer token that
// constant-time-matches METRICS_BEARER_TOKEN. Everything else gets 401.
function isPrivateIp(ip: string): boolean {
  const addr = ip.replace(/^::ffff:/, "");
  if (addr === "127.0.0.1" || addr === "::1") return true;
  if (addr.startsWith("10.")) return true;
  if (addr.startsWith("192.168.")) return true;
  // 172.16.0.0 – 172.31.255.255
  const m = /^172\.(\d{1,3})\./.exec(addr);
  if (m) {
    const second = Number(m[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function metricsTokenOk(header: string | undefined): boolean {
  const expected = process.env.METRICS_BEARER_TOKEN;
  if (!expected || !header?.startsWith("Bearer ")) return false;
  const provided = header.slice(7);
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

app.get("/metrics", async (req, res, next) => {
  try {
    const ip = req.ip ?? "";
    if (!isPrivateIp(ip) && !metricsTokenOk(req.headers.authorization)) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    res.setHeader("Content-Type", metricsContentType);
    res.send(await renderMetrics());
  } catch (e) {
    next(e);
  }
});

// ---- 8. Health & version ----
app.get("/api/health", async (_req, res) => {
  const started = Date.now();
  try {
    await pool.query("SELECT 1");
    res.json({
      status: "ok",
      db: "ok",
      uptime: process.uptime(),
      check_ms: Date.now() - started,
    });
  } catch (e) {
    res.status(503).json({
      status: "degraded",
      db: "down",
      message: (e as Error).message,
    });
  }
});

app.get("/api/version", (_req, res) => {
  res.json({
    name: "enix-api",
    version: process.env.npm_package_version || "1.0.0",
    node: process.version,
    env: process.env.NODE_ENV || "development",
  });
});

// ---- 9. Routes ----
app.use("/api/auth", authRouter);
app.use("/api/public", publicLeadsRouter);
app.use("/api/leads", leadsRouter);
app.use("/api/jobs", jobsRouter);
app.use("/api/jobs", materialOrdersRouter);
app.use("/api/customers", customersRouter);
app.use("/api/estimates", estimatesRouter);
app.use("/api/invoices", invoicesRouter);
app.use("/api/smartdocs", smartdocsRouter);
app.use("/api/tasks", tasksRouter);
app.use("/api/appointments", appointmentsRouter);
app.use("/api/messages", messagesRouter);
app.use("/api/warranties", warrantiesRouter);
app.use("/api/inspections", inspectionsRouter);
app.use("/api/contracts", contractsRouter);
app.use("/api/proposals", proposalsRouter);
app.use("/api/crews", crewsRouter);
app.use("/api/users", usersRouter);
app.use("/api/materials", materialsRouter);
app.use("/api/activity", activityRouter);
app.use("/api/insurance-claims", insuranceClaimsRouter);
app.use("/api/reviews", reviewsRouter);
app.use("/api/payments", paymentsRouter);
app.use("/api/settings", settingsRouter);
app.use("/api/integrations/mailgun", mailgunRouter);
app.use("/api/integrations/google-calendar", googleCalendarWebhookRouter);
app.use("/api/files", filesRouter);

// ---- 10. 404 + error handlers (MUST be last) ----
app.use(notFoundHandler);
app.use(errorHandler);

const port = Number(process.env.PORT || 3001);
const server =
  process.env.NODE_ENV === "test"
    ? createServer(app)
    : app.listen(port, () => {
        logger.info(
          {
            port,
            env: process.env.NODE_ENV || "development",
            node: process.version,
            cors_origins: allowed.length,
          },
          "enix-api listening",
        );
      });

// ---- Graceful shutdown ----
let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "shutting down — closing connections");
  // Stop accepting new connections; let in-flight requests finish (up to 10s).
  server.close(async () => {
    try {
      await shutdownPosthog();
    } catch (e) {
      logger.error({ err: e }, "error flushing posthog");
    }
    try {
      await pool.end();
      logger.info("pg pool closed");
    } catch (e) {
      logger.error({ err: e }, "error closing pg pool");
    }
    process.exit(0);
  });
  // Hard-kill after 10s if requests are still in flight.
  setTimeout(() => {
    logger.warn("forced exit after 10s grace period");
    process.exit(1);
  }, 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "uncaught exception");
  shutdown("uncaughtException");
});
process.on("unhandledRejection", (reason) => {
  logger.fatal({ reason }, "unhandled rejection");
  shutdown("unhandledRejection");
});

export { app, server };
