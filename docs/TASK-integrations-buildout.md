# TASK — Enix Full Suite Integrations Build-Out

**Owner:** Git (principal engineer)
**Branch:** `feat/integrations-buildout` (single feature branch; migration 0005 must ship
atomically with the code that depends on it, so the phases land as one coherent PR rather
than per-phase branches that would each leave `main` in a half-migrated state).
**Started:** 2026-05-31
**Status:** IN PROGRESS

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
- [→] Phase 2 — Observability (PostHog error capture + Prometheus/Grafana)
- [ ] Phase 3 — Webhook infrastructure (raw body, verifyWebhook helper, webhookLimiter)
- [ ] Phase 4 — DocuSign → Documenso full sweep
- [ ] Phase 5 — SMTP → Mailgun (+ webhook, do-not-contact)
- [ ] Phase 6 — Cloudflare R2 object storage (tenant-scoped)
- [ ] Phase 7 — EagleView → Materials → ABC Supply ordering bridge
- [ ] Phase 8 — Google Calendar two-way sync
- [ ] Phase 9 — Airtable one-way mirror
- [ ] Phase 10 — PostHog product analytics (backend + frontend)
- [ ] Phase 11 — Migration 0005 + health endpoint + docs + CI + final sweep
- [ ] Phase 12 (operator add-on) — Messages tab Call/Email/SMS buttons (frontend)
- [ ] Push + verify CI green + tell sibling Zo account to redeploy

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

## Rollback notes (per phase)

- Phase 0: no code; `git checkout main && git branch -D feat/integrations-buildout`.
- Phase 1: revert the listed files. Encrypted rows remain decryptable as long as
  `SETTINGS_ENCRYPTION_KEY` is unchanged; legacy plaintext rows are unaffected (passthrough).
  No migration involved, so no DB rollback needed.