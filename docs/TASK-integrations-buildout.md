# TASK — Enix Full Suite Integrations Build-Out

**Owner:** Git (principal engineer)
**Branch:** `feat/integrations-buildout` (single feature branch; migration 0005 must ship
atomically with the code that depends on it, so the phases land as one coherent PR rather
than per-phase branches that would each leave `main` in a half-migrated state).
**Started:** 2026-05-31
**Status:** CODE COMPLETE — pending push + CI + sibling redeploy

---

## Goal & Scope

Replace/extend the Enix Exteriors backend integrations to enterprise-grade, secure,
fully-typed, tested-on-security-boundaries standard. Eleven phases + one operator-added
frontend feature (Messages tab: Call / Email / SMS buttons).

DONE = every phase complete, `lint && typecheck && build && test` green, migration 0005
applied and idempotent, zero docusign references outside SQL comments, all
security-boundary tests passing, CI updated, pushed, smoke-tested, then the sibling Zo
account is told to redeploy.

---

## Phase 0 — AUDIT findings (✓ done)

- **Stack confirmed:** Node 20 target (local v22), ESM, `.js` import suffixes, Express 5,
  Drizzle + node-postgres, vitest (forks/singleFork), pino, JWT (cookie `enix_access` or
  Bearer), hand-written SQL migrations tracked in `schema_migrations`.
- **Latest migration is 0004.** New file: `0005_integrations.sql`.
- **Multi-tenant schema, single-tenant in practice.** `tenant_id` is on core tables
  (users, customers, leads, jobs, estimates, invoices, payments, smart_documents) but
  NOT on materials/contracts/appointments/messages. **`AccessClaims` carries NO
  `tenant_id`.** Phases 2 & 6 reference `req.user.tenant_id` → DECISION: add `tenant_id`
  to `AccessClaims` and populate it in `signAccess` at all three call sites
  (login, client-login, refresh) from `users.tenant_id`. File keys in R2 use
  `tenant_id ?? "default"` since the column is nullable in single-tenant mode.
- **License gate:** CI fails on AGPL/GPL/LGPL. Documenso is integrated via its REST API
  over HTTP (raw `fetch`), NOT vendored — no AGPL npm dep is added. Mailgun via raw
  `fetch` (no SDK). New deps: `posthog-node` (MIT), `prom-client` (Apache-2.0),
  `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` (Apache-2.0), `googleapis`
  (Apache-2.0) — all license-clean.
- **Webhook raw-body bug confirmed:** global `express.json()` consumes the body before
  route-level `express.raw()`. Fix via `verify` hook stashing `req.rawBody`.
- **Baseline green:** typecheck 0 errors, migrate 0000→0004 clean, 11/11 tests pass.
- **Vitest 4 deprecation:** `test.poolOptions` removed in v4 — fix as a chore.
- **Messages route** already exposes `/send-sms` and `/call`; operator-added frontend
  buttons wire to those + a new email send path.

---

## Execution checklist

- [✓] Phase 0 — Audit + baseline + branch + task log
- [✓] Phase 1 — Encrypt credentials at rest (AES-256-GCM) + logger redact + backfill
- [✓] Phase 2 — Observability (PostHog error capture + Prometheus/Grafana) + metrics gate
- [✓] Phase 3 — Webhook infrastructure (raw body, verify helper, idempotency, limiter)
- [✓] Phase 4 — DocuSign → Documenso full sweep (service, contracts, schema, migration)
- [✓] Phase 5 — SMTP → Mailgun (REST transport + signed webhook + do-not-contact)
- [✓] Phase 6 — Cloudflare R2 object storage (private, tenant-scoped keys, presigned GET)
- [✓] Phase 7 — EagleView → materials → ABC Supply ordering bridge (draft/confirm gate)
- [✓] Phase 8 — Google Calendar two-way appointment sync (service-account + push webhook)
- [✓] Phase 9 — Airtable one-way ops mirror (jobs/estimates/material orders, no write-back)
- [✓] Phase 10 — PostHog product analytics (backend funnel events + frontend + masked replay)
- [✓] Phase 11 — Health endpoint + docs + CI test step + final sweep
- [✓] Phase 12 (operator add-on) — Messages tab Call/Email/SMS buttons (frontend + backend email endpoint)
- [→] Push + verify CI green + tell sibling Zo account to redeploy

---

## Decisions log

- **2026-05-31** Single feature branch `feat/integrations-buildout` (rationale above).
- **2026-05-31** Add `tenant_id?: string` to `AccessClaims`; backfill in all `signAccess`
  calls. Backward-compatible: existing tokens without it degrade to `undefined` → treated
  as the default tenant for file prefixing.
- **2026-05-31** Documenso + Mailgun via raw `fetch` (no SDK) to keep the dep tree and
  license surface minimal and avoid AGPL.

## Step-by-step running log

- [✓] 0.1 Read full prompt + all Phase-0 files. 0.2 Provisioned local PG15 (db `enix`,
  role `enix`), wrote gitignored `backend/.env` with a generated `SETTINGS_ENCRYPTION_KEY`.
  0.3 Baseline: typecheck clean, migrate 0000→0004, 11/11 tests pass. 0.4 Branch created.
- [✓] Phase 1: Added `utils/crypto.ts` (AES-256-GCM, v1 envelope, prod fail-fast).
  Wired encrypt-on-write / decrypt-on-read into `services/settings.ts` (added
  `access_key_id` + `secret_access_key` to SECRET_FIELDS for Phase 6). Extended logger
  redact list (+10 secret field names). Added `scripts/encrypt-existing-secrets.ts`
  (idempotent backfill). Added `tests/unit/crypto.test.ts` (round-trip, tamper, legacy
  passthrough, key validation, IV uniqueness). Added `SETTINGS_ENCRYPTION_KEY` to
  `.env.example`. THREAT_MODEL: secrets-at-rest row. Fixed Vitest 4 `poolOptions`
  deprecation (chore). VERIFIED: typecheck 0 err, build OK, 20/20 tests, backfill
  idempotent (1→0 on re-run), stored value is `v1:` ciphertext, service read returns
  plaintext. Files: backend/src/utils/crypto.ts, backend/src/services/settings.ts,
  backend/src/utils/logger.ts, backend/scripts/encrypt-existing-secrets.ts,
  backend/tests/unit/crypto.test.ts, backend/.env.example, backend/vitest.config.ts,
  docs/THREAT_MODEL.md.
- [✓] Phase 2: PostHog service (`services/posthog.ts`, lazy singleton, no-op when
  disabled, never throws/blocks, flush on shutdown; verified v5 API: capture/
  captureException/identify/shutdown). Wired captureException into errorHandler 500
  branch with sanitized ctx (request_id/path/tenant_id/role only). prom-client
  registry (`services/metrics.ts`) + `middleware/metrics.ts` (low-cardinality route
  label from matched pattern). Gated `GET /metrics` in index.ts (loopback/private IP
  OR constant-time bearer; 401 else). Added `getPosthogConfig` accessor + `tenant_id`
  to AccessClaims (threaded into all 3 signAccess sites from users.tenant_id).
  Guarded app.listen under NODE_ENV=test (createServer, no bind) so supertest can
  import the app. Grafana dashboard (docs/grafana/enix-dashboard.json, valid JSON) +
  docs/MONITORING.md. .env.example: METRICS_BEARER_TOKEN, POSTHOG_API_KEY,
  POSTHOG_HOST. CI Tests env: SETTINGS_ENCRYPTION_KEY + METRICS_BEARER_TOKEN.
  HARDENING: fixed express-rate-limit ERR_ERL_KEY_GEN_IPV6 (keyByIp now uses
  ipKeyGenerator → correct IPv6 /64; closes a rate-limit-evasion gap) and added the
  Phase 3 webhookLimiter (120/min/IP) in the same file. VERIFIED: typecheck 0 err,
  build OK, 23/23 tests, runtime prod smoke (health 200; /metrics 200 loopback,
  200 w/token, 401 no/wrong token from public IP). deps: posthog-node@5.35.6,
  prom-client@15.1.3.
- [✓] Phase 3: Added rawBody verify hook to global express.json AND urlencoded
  parsers (+ Request.rawBody/webhookEventId augmentation). `middleware/webhook.ts`
  verifyWebhook(): raw-body 400, signature 401 (constant-time via provider verifyFn),
  timestamp freshness 401, idempotency via webhook_events (provider,event_id) UNIQUE
  with 42P01 fail-open pre-migration. webhookLimiter already added in Phase 2 hardening.
  Created migration 0005 EARLY (Phase 3 + later phases all depend on its
  webhook_events table + column changes; per prompt it ships in this PR). 6 boundary
  tests (valid/forged/missing-body/expired/duplicate/table-missing). VERIFIED 35/35.
- [✓] Phase 4: `services/documenso.ts` (Documenso public REST API v2, verified live at
  docs.documenso.com). DEVIATION FROM PROMPT (verified, intentional): Documenso does
  NOT HMAC-sign webhooks — it echoes the secret in the `X-Documenso-Secret` header,
  verified by constant-time compare. Implemented the ACTUAL documented method, not the
  prompt's assumed HMAC-SHA256. Also: auth header is the RAW api token (no "Bearer");
  envelope create+recipients+fields in one multipart POST /envelope/create then
  /distribute; field positions are PERCENTAGES not points. sendEnvelope signature
  preserved so contracts.ts stayed minimal. contracts.ts: removed white-on-white anchor
  strings → visible signature/date lines; routes /documenso-webhook (on verifyWebhook,
  provider "documenso", event_id=docId:event) + /:id/signature-status; flips contract to
  signed + increments contractsSignedTotal on DOCUMENT_COMPLETED. schema.ts: docusign_*
  → documenso_* columns + index. migration 0005: idempotent column/index renames (guarded
  DO blocks), materials ordering cols, appointments.google_event_id, jobs.eagleview_report_id,
  webhook_events table, AND app_settings integration.docusign → integration.documenso row
  migration. Deleted docusign.ts + docusign-esign.d.ts; removed docusign-esign dep.
  VERIFIED: full migration chain fresh-applies + idempotent on re-run; settings row
  migrated to documenso shape; grep docusign in src/*.ts (excl migrations) = ZERO;
  typecheck 0, build OK, 35/35 tests.
- [✓] Phase 5: email.ts rewritten to Mailgun REST (x-www-form-urlencoded, Basic auth
  api:key) PRESERVING SendEmailArgs/sendEmail/ping; SMTP nodemailer retained as
  fallback when MAILGUN_API_KEY unset (one-line deprecation log). getMailgunConfig
  accessor (api_key+webhook_secret are SECRET_FIELDS). verifyMailgunSignature =
  HMAC-SHA256(timestamp+token) constant-time (verified against Mailgun securing-webhooks
  docs). routes/integrations/mailgun.ts mounted /api/integrations/mailgun on the Phase 3
  helper; complaint OR permanent failure → do_not_contact on matching customer+lead +
  activity_log entry. Added do_not_contact columns (customers, leads) in 0005 + schema.
  NOTE: Mailgun has no permanent free tier (Flex 100/day×30d). VERIFIED: migrate fresh,
  do_not_contact cols present, build OK, 41/41 tests.

- [✓] Phase 6: storage.ts (R2 via @aws-sdk/client-s3 3.1057.0 + s3-request-presigner;
  region auto, path-style, private bucket; cached client keyed on creds). files.ts route:
  GET /api/files/*key asserts leading key segment === req.user.tenant_id else 404 (no
  existence oracle), 302 to a 300s presigned URL; POST /api/files/upload (express.raw,
  content-type allowlist pdf/jpeg/png, 20MB cap) stores under caller tenant prefix.
  document_key cols on contracts+estimates (0005). contracts send flow best-effort uploads
  the rendered PDF to R2 (never blocks signing). 6 boundary tests (cross-tenant 404 + never
  signs, no-tenant 404, 401 unauth, disallowed type rejected, happy-path upload). VERIFIED:
  tc 0, build OK, 47/47.
- [✓] Phase 7: config/roofingConstants.ts (named defaults, units documented, override via
  waste_factors + roof_estimate_settings). services/materialEstimator.ts — PURE deterministic
  squares/LF → bill of materials, waste applied to area-based only, ceil to whole units.
  routes/materialOrders.ts mounted at /api/jobs: draft (WRITE roles, resolves job→estimate→
  eagleview_reports, prefers measurement_data, enriches w/ ABC catalog+pricing, persists draft
  rows, NEVER places order) + confirm (admin/manager ONLY, placeOrder, stamps ordered_at +
  abc_supply_order_id, inc material_orders_placed_total, emails office). 9 tests incl exact
  hand-computed quantities + role-gate 403 + draft-never-orders spy. VERIFIED: tc 0, build OK,
  56/56.
- [✓] Phase 8: services/googleCalendar.ts (googleapis 173.0.0; JWT service-account auth +
  domain-wide delegation; createEvent/updateEvent/deleteEvent/getEvent/listUpdatedSince/ping;
  extendedProperties.private = {enix_appointment_id, enix_job_id}; \n-normalized private key).
  appointments.ts POST/PATCH/DELETE fire-and-forget sync (never blocks the DB write; persists
  google_event_id). routes/integrations/googleCalendar.ts push webhook: X-Goog-Channel-Token
  constant-time gate (401 on mismatch), sync-state ack, reconcile updated events back to appts.
  google_event_id col (0005). 4 tests (token gate 401, sync ack, reconcile). VERIFIED: tc 0,
  build OK, 60/60.
- [✓] Phase 9: services/airtable.ts (PAT bearer, createRecord/updateRecord/listRecords/ping +
  syncJob/syncEstimate/syncMaterialOrder; record id stored on row metadata.airtable_record_id
  for upsert; NO write-back). services/airtableSync.ts fire-and-forget wrappers wired into
  jobs.ts + estimates.ts POST/PATCH and materialOrders confirm. estimates.metadata jsonb added
  (0005). 2 tests (create POSTs, update PATCHes stored id via real fetch path). VERIFIED: 62/62.
- [✓] Phase 10: backend trackEvent instrumentation — auth (user_logged_in/login_failed/
  user_registered), jobs (job_created), estimates (estimate_created/estimate_accepted), contracts
  (contract_sent/contract_signed), leads + public_leads (lead_received{source}), materialOrders
  (material_order_drafted/material_order_placed). Frontend: posthog-js 1.376.4, lib/posthog.js
  init from VITE_POSTHOG_KEY/HOST (no-op when unset, respects DNT, autocapture+pageviews+replay,
  maskAllInputs + ph-no-capture maskTextSelector). ph-no-capture applied to Customers/Leads/
  LeadForm PII. CI frontend env gets VITE_POSTHOG_KEY/HOST. VERIFIED: backend 62/62, frontend
  build OK.
- [✓] Phase 11: settings.ts integration-health rewrite (allSettled over 10 services, 5s
  timeout, ~30s cache, feeds integration_health_status gauge, admin/manager). .env.example
  fully reconciled vs every Config interface (SMTP_PASS→SMTP_PASSWORD +SMTP_SECURE/FROM_*,
  QBO_*→QUICKBOOKS_*, dropped Resend/SendGrid/Postmark, +PGSSLMODE/LEADS_FILE/
  ENIX_LEADS_EXPORT_TOKEN). Docs: README Integrations section, docs/API.md (messages/email,
  material-order, files, health, /metrics, webhooks), CHANGELOG Unreleased (Keep a Changelog),
  MONITORING.md + THREAT_MODEL kept coherent. CI backend job already runs npm test after
  migrate with DATABASE_URL→pg service (+ SETTINGS_ENCRYPTION_KEY/METRICS_BEARER_TOKEN added).
  Final sweep: docusign only in 0002/0005 migration SQL; nodemailer only in email.ts SMTP
  fallback. 3 health tests. VERIFIED: 65/65.
- [✓] Phase 12 (operator add-on): Messages dashboard Call/Email/SMS quick-action toolbar on
  the selected conversation, bound to the job's customer phone/email. New backend
  POST /api/messages/email (Mailgun/SMTP, HTML-escaped body, logs outbound email message) +
  sendMessageEmailSchema. FIXED pre-existing bug: frontend client posted SMS to /messages/sms
  (404) → corrected to /messages/send-sms; added sendEmail→/messages/email mapping. PII masked
  (ph-no-capture) on thread header + email dialog. 3 email-endpoint tests (auth gate, recipient
  validation, send+log + body escaping). VERIFIED: backend 68/68, frontend build OK.

- TECH DEBT (tracked): backend `npm run lint` references eslint, but eslint is NOT a
  declared backend dependency and the backend CI job does not run lint (only frontend
  does). Not part of the prompt's per-phase gate (typecheck+build+test). Defer adding
  the full ESLint flat-config toolchain to avoid scope creep / install churn mid-build.

## Rollback notes (per phase)

- Phase 0: no code; `git checkout main && git branch -D feat/integrations-buildout`.
- Phase 1: revert the listed files. Encrypted rows remain decryptable as long as
  `SETTINGS_ENCRYPTION_KEY` is unchanged; legacy plaintext rows are unaffected (passthrough).
  No migration involved, so no DB rollback needed.
- Phase 2: revert the listed files + `npm uninstall posthog-node prom-client`. No DB
  changes. `/metrics` and PostHog capture simply disappear; no data migration to undo.
  The AccessClaims `tenant_id` add is backward-compatible (optional claim), so already-
  issued tokens keep verifying either way.
- Phase 3: revert webhook.ts, the index.ts verify hooks, and the rate-limit webhook
  addition. The webhook_events table (in 0005) can stay — it is inert without the
  middleware. No data loss.
- Phase 4: Documenso replaces DocuSign. To roll back, restore docusign.ts +
  docusign-esign.d.ts + the dep, revert contracts.ts/settings.ts/schema.ts, and write a
  down-migration renaming documenso_* columns back to docusign_* and the settings key
  back to integration.docusign. Migration 0005's renames are the only destructive part;
  everything else is additive (ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS).
- Phase 5: revert email.ts (SMTP path is intact in history) + delete the mailgun router
  + unmount it. do_not_contact columns are additive and can stay. No data loss.
- Phase 6: revert storage.ts/files.ts/contracts.ts + `npm uninstall @aws-sdk/client-s3
  @aws-sdk/s3-request-presigner`. document_key columns are additive/nullable — safe to leave
  or drop in a down-migration. No data loss; uploaded R2 objects persist independently.
- Phase 7: revert roofingConstants.ts, materialEstimator.ts, materialOrders.ts, and the
  /api/jobs mount. The abc_supply_order_id/order_status columns are additive; existing material
  rows default order_status='draft'. No external order is placed by any reverted code path.
- Phase 8: revert googleCalendar.ts + the appointments sync hooks + webhook + mount, and
  `npm uninstall googleapis`. google_event_id is additive/nullable. Calendar events already
  pushed to Google persist independently; clearing the column just unlinks them.
- Phase 9: revert airtable.ts/airtableSync.ts + the sync hooks in jobs/estimates/materialOrders.
  estimates.metadata is additive jsonb. No write-back means reverting has zero effect on Enix data.
- Phase 10: revert the backend trackEvent calls (no-ops when PostHog unset anyway) and the
  frontend posthog init + `ph-no-capture` tags + `npm uninstall posthog-js` (frontend). No DB
  or data impact.
- Phase 11: revert the settings.ts health rewrite (the old 6-service version is in history) and
  the .env.example/doc edits. Docs-only + read-only endpoint; no DB or data impact.
- Phase 12: revert the Messages.jsx toolbar/dialog, the client.js mapping (note: the
  /messages/sms→/messages/send-sms fix should be KEPT — reverting it re-breaks SMS), the
  /api/messages/email route, and sendMessageEmailSchema. No DB or data impact.

---

## File inventory

**New — backend services:** `services/crypto.ts`*, `services/posthog.ts`,
`services/metrics.ts`, `services/documenso.ts`, `services/storage.ts`,
`services/materialEstimator.ts`, `services/googleCalendar.ts`,
`services/airtable.ts`, `services/airtableSync.ts`
(*crypto lives at `utils/crypto.ts`).

**New — backend middleware/config/routes:** `middleware/metrics.ts`,
`middleware/webhook.ts`, `config/roofingConstants.ts`, `routes/materialOrders.ts`,
`routes/files.ts`, `routes/integrations/mailgun.ts`,
`routes/integrations/googleCalendar.ts`.

**New — backend migration/scripts:** `db/migrations/0005_integrations.sql`,
`scripts/encrypt-existing-secrets.ts`.

**New — backend tests:** `crypto`, `metrics`, `webhook`, `documenso-webhook`,
`mailgun`, `files`, `materialEstimator`, `materialOrders`, `googleCalendar`,
`airtable`, `integrationHealth`, `messagesEmail` (under `tests/unit/`).

**New — frontend:** `src/lib/posthog.js`.

**New — docs:** `docs/MONITORING.md`, `docs/grafana/enix-dashboard.json`,
`docs/TASK-integrations-buildout.md`.

**Modified — backend:** `index.ts`, `services/settings.ts`, `services/email.ts`,
`utils/logger.ts`, `auth/tokens.ts`, `routes/auth.ts`, `routes/contracts.ts`,
`routes/settings.ts`, `routes/appointments.ts`, `routes/jobs.ts`,
`routes/estimates.ts`, `routes/leads.ts`, `routes/public_leads.ts`,
`routes/messages.ts`, `middleware/errorHandler.ts`, `middleware/rateLimits.ts`,
`validators/schemas.ts`, `db/schema.ts`, `vitest.config.ts`, `.env.example`,
`package.json`.

**Modified — frontend:** `src/main.jsx`, `src/api/client.js`,
`src/pages/crm/Messages.jsx`, `src/pages/crm/Customers.jsx`,
`src/pages/crm/Leads.jsx`, `src/pages/crm/LeadForm.jsx`, `package.json`.

**Modified — root/docs:** `.github/workflows/ci.yml`, `README.md`, `CHANGELOG.md`,
`docs/API.md`, `docs/THREAT_MODEL.md`.