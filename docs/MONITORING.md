# Monitoring & Observability

Enix uses a deliberately two-layer observability stack with **no overlap**:

| Layer | Tool | Covers |
| --- | --- | --- |
| Application | **PostHog** | Errors (exception capture), product analytics, session replay |
| Infrastructure | **Prometheus + Grafana** | Request rate, latency, error rate, DB latency, integration health, business funnel |

> Sentry is intentionally **not** used. PostHog is the single application-layer
> tool so error and product signals live in one place.

---

## Prometheus metrics

The API exposes Prometheus metrics at `GET /metrics` (note: **not** under `/api`).

### Access control

The endpoint is gated. A request is allowed only if **either**:

1. The source IP is loopback or private (`127.0.0.1`, `::1`, `10/8`,
   `172.16/12`, `192.168/16`) — the normal in-cluster scrape path; **or**
2. The request carries `Authorization: Bearer <METRICS_BEARER_TOKEN>` and the
   token matches via constant-time comparison.

Everything else gets `401`. Generate the token with `openssl rand -hex 32` and
set it as `METRICS_BEARER_TOKEN`.

### Exposed series

| Metric | Type | Labels | Meaning |
| --- | --- | --- | --- |
| `http_request_duration_seconds` | Histogram | `method`, `route`, `status` | Request latency |
| `http_requests_total` | Counter | `method`, `route`, `status` | Request count |
| `db_query_duration_seconds` | Histogram | `operation` | DB query latency (wrap calls in `timeDbQuery`) |
| `integration_health_status` | Gauge | `integration` | 1 = ok, 0 = down |
| `leads_received_total` | Counter | `source` | Lead intake funnel |
| `jobs_created_total` | Counter | — | Jobs created |
| `estimates_accepted_total` | Counter | — | Estimates accepted |
| `contracts_signed_total` | Counter | — | Contracts signed |
| `material_orders_placed_total` | Counter | — | Material orders placed |
| `enix_*` | various | — | Node.js default process metrics (prefixed) |

The `route` label is **low-cardinality**: it is the matched Express route
pattern (`/api/customers/:id`), never the concrete URL with ids, so per-id
series explosion cannot occur.

### Example Prometheus scrape config

```yaml
scrape_configs:
  - job_name: enix-api
    metrics_path: /metrics
    scheme: https
    authorization:
      type: Bearer
      credentials: "<METRICS_BEARER_TOKEN>"
    static_configs:
      - targets: ["api.enixexteriors.com"]
```

---

## Grafana dashboard

Import `docs/grafana/enix-dashboard.json`:

1. Grafana → **Dashboards → New → Import**.
2. Upload `docs/grafana/enix-dashboard.json` (or paste its contents).
3. When prompted, select your **Prometheus** data source for the
   `DS_PROMETHEUS` input.
4. Click **Import**.

The dashboard has four sections: **HTTP** (request rate, error rate, latency
p50/p95/p99), **DB** latency, **Integration health** (state timeline), and the
**Business funnel** (leads → jobs → estimates accepted → contracts signed →
material orders).

---

## PostHog

PostHog is configured via the `integration.posthog` settings key
(`{ api_key, host, enabled }`; `api_key` is encrypted at rest) or the
`POSTHOG_API_KEY` / `POSTHOG_HOST` environment variables.

- **Error capture** is wired into the central error handler's unknown-error
  (500) branch only. It sends a sanitized context — `request_id`, `path`,
  `tenant_id`, `role` — and **never** the raw request body or headers (which
  may carry secrets).
- The client is a lazy singleton, fully no-op when disabled, never throws, and
  never blocks the request path (fire-and-forget). Buffered events are flushed
  on `SIGTERM` / `SIGINT`.
- Product events (Phase 10) use `trackEvent(distinctId, event, props)`.

If PostHog has no API key or is disabled, all capture calls are silent no-ops —
the application behaves identically, just without analytics.
