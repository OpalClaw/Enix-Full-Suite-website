# Enix backend redeploy harness (`deploy/`)

This directory is the **safe redeploy procedure for the live `sage1` host**, where
the Enix backend runs as the `enix-api` user service (public at
`https://enix-api-sage1.zocomputer.io`) against the `enix-postgres` managed
service, with the SPA served by the `enixexteriors` site.

It exists to answer one question the operator raised:

> *"How does the other Zo account safely update the backend without breaking the
> live service or wiping the database?"*

The answer: **the host never restarts a build it hasn't already proven, and it
can always get back to the last version that was healthy.**

---

## The safety model

```
deploy.sh        → build + test + migrate the NEW code   (does NOT touch the live process)
  │  exit 0
  ▼
[agent restart]  → ONE deliberate restart tool call (update_user_service: enix-api)
  │
  ▼
verify_health.sh → poll /api/health until healthy
  │ exit 0 → DONE (promote new SHA to last-good)
  │ exit !=0
  ▼
rollback.sh      → restore last-good SHA + rebuild   (does NOT touch the live process)
  │  exit 0
  ▼
[agent restart]  → ONE restart tool call back onto the old build
  ▼
verify_health.sh → confirm the old version is healthy again
```

Four invariants make this safe:

1. **Build-before-restart.** `deploy.sh` runs `npm ci → typecheck → build → test
   → db:migrate` and only exits 0 if *all* pass. If anything fails, the live
   process is never touched — there is nothing to roll back.
2. **One restart, made by the agent.** The scripts never call
   `update_user_service` / `pkill` / `node dist/index.js`. Restarting the
   `enix-api` service is always the agent's single explicit tool call. This is
   what keeps "redeploy" from turning into an unsupervised process-management
   loop.
3. **Always a way back.** `deploy.sh` records the running SHA as the rollback
   anchor *only when the live service is currently healthy*, so a bad anchor
   never overwrites a good one. `rollback.sh` rebuilds that exact SHA on demand.
4. **The database is never wiped.** Migrations are additive and idempotent
   (`ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`, guarded renames)
   and tracked in `schema_migrations`, so `db:migrate` is safe to re-run and a
   *code* rollback runs cleanly against an already-migrated DB. The scripts
   **never** run `down` migrations, `DROP`, or `TRUNCATE` unattended.

---

## Why this maps to the sage1 setup in the screenshots

| Screenshot item | Role in this harness |
| --- | --- |
| `enix-api` (Service, public) | The process the agent restarts in step 2/5. |
| `enix-postgres` (Managed, `/home/workspace/.enix-pg`) | Target of `db:migrate`. Never dropped. |
| `enixexteriors` (Site, public) | The SPA. Rebuilt/redeployed separately from the API; unaffected by an API rollback. |
| `enix-pages-autodeploy` (Skill) | The existing autodeploy entrypoint — call this harness from there instead of restarting blind. |

The `sage1.zo.space` routes (`api/enix-lead`, `api/enix-leads-export`,
`workshops`, etc.) are the **public marketing + lead-capture surface** and are
independent of this backend deploy. They are not touched here.

---

## Usage (run on the sage1 host, from the repo root)

```bash
# 1. Build, test, migrate the new code. STOPS on any failure.
DATABASE_URL=... ENIX_BRANCH=main bash deploy/deploy.sh

# 2. (agent) restart the enix-api user service — ONE tool call.

# 3. Confirm it came back healthy. On failure, go to step 4.
bash deploy/verify_health.sh

# 4. Only if step 3 failed: restore the last good build.
bash deploy/rollback.sh
# 5. (agent) restart enix-api again, then re-run deploy/verify_health.sh.
```

### Configuration (env vars, all optional — sane defaults in `lib.sh`)

| Var | Default | Meaning |
| --- | --- | --- |
| `ENIX_BRANCH` | `main` | Branch to deploy. |
| `ENIX_SERVICE_NAME` | `enix-api` | Informational; the user service the agent restarts. |
| `ENIX_HEALTH_URL` | `http://127.0.0.1:3001/api/health` | Health probe. |
| `ENIX_VERSION_URL` | `http://127.0.0.1:3001/api/version` | Version probe. |
| `ENIX_BACKEND_DIR` | `<repo>/backend` | Where `npm` runs. |
| `ENIX_LASTGOOD_FILE` | `<repo>/deploy/.last-good-sha` | Rollback anchor (git-ignored). |
| `ENIX_HEALTH_ATTEMPTS` / `ENIX_HEALTH_SLEEP` | `30` / `3` | Health poll budget (~90s). |

---

## What this harness intentionally does NOT do

- It does not start, stop, or supervise the service process — that is the
  managed user-service's job, triggered by the agent's restart tool call.
- It does not run destructive/`down` migrations unattended.
- It does not deploy the frontend site or the zo.space lead routes.
- It does not push to GitHub. Source changes are authored and pushed from the
  build machine; the host only ever *fast-forwards* to `origin/<branch>` and
  refuses a diverged tree.
