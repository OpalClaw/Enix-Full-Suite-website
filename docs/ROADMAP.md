# Roadmap

Status tracker for the Enix Full Suite. Shipped items are immutable history;
planned items are subject to reprioritization. Live issue status:
[OpalClaw/Enix-Full-Suite-website/issues](https://github.com/OpalClaw/Enix-Full-Suite-website/issues).

---

## Shipped

### 0.2.0 — Integrations build-out (current)

The production integration layer. Every integration is fail-open (a down
upstream never breaks core CRM flows), secured by architecture, and covered by
boundary tests.

| Area | Delivered |
| --- | --- |
| **Secrets at rest** | AES-256-GCM field-level encryption (`v1:` envelope) for all integration credentials in `app_settings`; prod fail-fast on missing/invalid key; idempotent backfill script |
| **Observability** | PostHog server-side error capture; Prometheus `/metrics` (bearer-gated, loopback-open); Grafana dashboard (`docs/grafana/enix-dashboard.json`); request/DB/funnel metrics |
| **Auth** | `tenant_id` threaded into the access JWT and error context (backward-compatible optional claim) |
| **Webhook infra** | Reusable `verifyWebhook` middleware: raw-body capture, signature/secret verification (constant-time), timestamp freshness window, `(provider,event_id)` idempotency via `webhook_events` |
| **E-signature** | DocuSign fully removed → Documenso (self-hostable) REST v2; signed-document webhook drives contract state |
| **Email** | SMTP → Mailgun REST transport (SMTP retained as fallback); signed delivery webhook; complaint/permanent-failure → `do_not_contact` suppression on customers + leads |
| **Object storage** | Cloudflare R2 private bucket; tenant-scoped keys; presigned GET (300s); content-type allowlist + size cap; cross-tenant access returns 404 (no existence oracle) |
| **Ordering bridge** | EagleView measurements → deterministic material estimator → ABC Supply catalog/pricing → **draft** order; explicit manager/admin confirm gate before any real order is placed |
| **Calendar** | Two-way Google Calendar sync (service-account JWT + domain-wide delegation); appointment create/update/delete push; inbound push-notification webhook |
| **Ops mirror** | One-way Airtable mirror for jobs, estimates, material orders (Enix is source of truth; record id stored for upsert) |
| **Health** | `/api/settings/status/integrations` aggregates all 10 service pings (`Promise.allSettled`, 5s timeout, ~30s cache) and feeds the `integration_health_status` gauge; admin/manager only |
| **Messages** | Call / Email / SMS quick actions on the Messages dashboard; new `POST /api/messages/email` (Mailgun-backed); fixed broken SMS client path |

### 0.1.0 — Foundation

Multi-tenant CRM core: auth (Argon2id + JWT), leads/customers/jobs/estimates/
invoices/contracts, smart documents, RBAC, audit log, threat model, CI.

---

## Planned

- [ ] **0.2.1** — Promote `tenant_id` to `NOT NULL` across all scoped tables; enable Postgres RLS end-to-end; tenant-scoped query middleware; per-tenant rate limits + audit retention policy
- [ ] **0.3.0** — OpenTelemetry distributed tracing; generated OpenAPI 3.1 spec (`docs/openapi.yaml`) as the machine-readable source of truth; Grafana dashboard pack
- [ ] **0.3.1** — Stripe Connect for tenant-owned merchant accounts
- [ ] **0.4.0** — SOC 2 Type I evidence pack; control mapping in `docs/COMPLIANCE.md`
- [ ] **1.0.0** — General availability; signed releases via cosign; SBOM published on every tag

---

## Known limitations

- `tenant_id` is present on core tables but nullable and not yet RLS-enforced at the DB layer (app-layer scoping today). Promotion to `NOT NULL` + RLS is the 0.2.1 gate before true multi-tenant GA.
- Documenso, Mailgun, R2, Google Calendar, Airtable, ABC Supply, and EagleView are integrated against their documented APIs; live end-to-end runs require real credentials in the secret store (see `backend/.env.example`).
- OpenAPI spec generation is deferred to 0.3.0; `docs/API.md` is the current source of truth and every route-changing PR must update it.
