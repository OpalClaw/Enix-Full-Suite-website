// =============================================================================
// HTTP metrics middleware
// =============================================================================
// Times every request and records http_request_duration_seconds +
// http_requests_total. The `route` label is kept low-cardinality: it uses the
// matched Express route pattern (e.g. "/api/customers/:id"), NOT the concrete
// URL ("/api/customers/3f2a..."), so per-id explosion can never happen.
// =============================================================================
import type { Request, Response, NextFunction } from "express";
import { httpRequestDuration, httpRequestsTotal } from "../services/metrics.js";

/**
 * Build a stable, low-cardinality route label. Prefers the mounted base path
 * plus the matched route pattern; falls back to the base path, then to a
 * literal "unmatched" so unknown URLs collapse into a single series.
 */
function routeLabel(req: Request): string {
  const base = req.baseUrl || "";
  // req.route is only populated once a handler matches; its path is the pattern.
  const pattern = (req.route as { path?: string } | undefined)?.path;
  if (pattern && pattern !== "/") return `${base}${pattern}`;
  if (base) return base;
  return pattern === "/" ? "/" : "unmatched";
}

export function metricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const end = httpRequestDuration.startTimer();
  res.on("finish", () => {
    const labels = {
      method: req.method,
      route: routeLabel(req),
      status: String(res.statusCode),
    };
    end(labels);
    httpRequestsTotal.inc(labels);
  });
  next();
}
