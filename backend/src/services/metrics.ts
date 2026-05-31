// =============================================================================
// Prometheus metrics registry (infra + business funnel)
// =============================================================================
// prom-client Registry with Node default metrics plus the HTTP, DB, integration
// health, and business-funnel series consumed by the Grafana dashboard.
// Cardinality is kept low on purpose: the `route` label is the mounted path
// (e.g. "/api/leads"), never the full URL with ids.
// =============================================================================
import { Registry, collectDefaultMetrics, Counter, Histogram, Gauge } from "prom-client";

export const registry = new Registry();

registry.setDefaultLabels({ app: "enix-api" });
collectDefaultMetrics({ register: registry, prefix: "enix_" });

// ---- HTTP ----
export const httpRequestDuration = new Histogram({
  name: "http_request_duration_seconds",
  help: "HTTP request latency in seconds",
  labelNames: ["method", "route", "status"] as const,
  // Web-tier latency buckets: 5ms → 5s.
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [registry],
});

export const httpRequestsTotal = new Counter({
  name: "http_requests_total",
  help: "Total HTTP requests",
  labelNames: ["method", "route", "status"] as const,
  registers: [registry],
});

// ---- Database ----
export const dbQueryDuration = new Histogram({
  name: "db_query_duration_seconds",
  help: "Database query latency in seconds",
  labelNames: ["operation"] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2],
  registers: [registry],
});

// ---- Integration health (1 = ok, 0 = down) ----
export const integrationHealthStatus = new Gauge({
  name: "integration_health_status",
  help: "Integration health: 1 = ok, 0 = down",
  labelNames: ["integration"] as const,
  registers: [registry],
});

// ---- Business funnel ----
export const leadsReceivedTotal = new Counter({
  name: "leads_received_total",
  help: "Leads received",
  labelNames: ["source"] as const,
  registers: [registry],
});

export const jobsCreatedTotal = new Counter({
  name: "jobs_created_total",
  help: "Jobs created",
  registers: [registry],
});

export const estimatesAcceptedTotal = new Counter({
  name: "estimates_accepted_total",
  help: "Estimates accepted",
  registers: [registry],
});

export const contractsSignedTotal = new Counter({
  name: "contracts_signed_total",
  help: "Contracts signed",
  registers: [registry],
});

export const materialOrdersPlacedTotal = new Counter({
  name: "material_orders_placed_total",
  help: "Material orders placed",
  registers: [registry],
});

/**
 * Time a database operation and record it on db_query_duration_seconds.
 * Records the duration whether the query resolves or rejects.
 */
export async function timeDbQuery<T>(operation: string, fn: () => Promise<T>): Promise<T> {
  const end = dbQueryDuration.startTimer({ operation });
  try {
    return await fn();
  } finally {
    end();
  }
}

/** Render the registry in Prometheus text exposition format. */
export function renderMetrics(): Promise<string> {
  return registry.metrics();
}

export const metricsContentType = registry.contentType;
