#!/usr/bin/env bash
# =============================================================================
# deploy/deploy.sh — STEP 1 of the redeploy harness (runs on the sage1 host).
#
# Does everything that is safe to do WITHOUT touching the live process:
#   1. Record the currently-running SHA as the rollback target (only if the
#      live service is currently healthy — never overwrite a good anchor with
#      a bad one).
#   2. Fast-forward the local checkout to origin/<branch>.
#   3. npm ci, typecheck, build, run tests.
#   4. Apply DB migrations (idempotent; safe to re-run).
#
# Exit 0  => everything passed; the agent may now make its ONE restart tool
#            call (update_user_service for the backend), then run verify_health.sh.
# Exit !=0 => STOP. Production was NOT touched. No restart. No rollback needed.
#
# This script NEVER restarts the service and NEVER edits source.
# =============================================================================
set -euo pipefail
# shellcheck disable=SC1091
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

require_cmd git
require_cmd npm
require_cmd node
require_cmd curl

log "=== deploy.sh start (branch=${ENIX_BRANCH}, service=${ENIX_SERVICE_NAME}) ==="

# ---- 0. DATABASE_URL must be present (migrations need it) -------------------
if [[ -z "${DATABASE_URL:-}" ]]; then
  # Fall back to backend/.env if present (the running service uses it).
  if [[ -f "${ENIX_BACKEND_DIR}/.env" ]]; then
    log "DATABASE_URL not in env; sourcing ${ENIX_BACKEND_DIR}/.env"
    set -a; . "${ENIX_BACKEND_DIR}/.env"; set +a
  fi
fi
[[ -n "${DATABASE_URL:-}" ]] || die "DATABASE_URL is not set (env or backend/.env) — cannot migrate safely"

# ---- 1. Capture rollback anchor IF currently healthy ------------------------
# We only trust the current SHA as "last good" when the live service answers
# healthy right now. Otherwise we keep whatever anchor we already had.
if curl -fsS --max-time 8 "${ENIX_HEALTH_URL}" >/dev/null 2>&1; then
  current_sha > "${ENIX_LASTGOOD_FILE}"
  log "recorded last-good SHA: $(cat "${ENIX_LASTGOOD_FILE}")"
else
  log "WARN: live service not healthy pre-deploy; keeping existing rollback anchor \
($( [[ -f "${ENIX_LASTGOOD_FILE}" ]] && cat "${ENIX_LASTGOOD_FILE}" || echo "none" ))"
fi

ensure_clean_or_safe_tree

# ---- 2. Sync to origin/<branch> (fast-forward only) -------------------------
cd "${REPO_ROOT}"
log "fetching origin..."
git fetch --prune origin "${ENIX_BRANCH}" || die "git fetch failed"
PRE="$(current_sha)"
git checkout "${ENIX_BRANCH}" 2>/dev/null || git checkout -B "${ENIX_BRANCH}" "origin/${ENIX_BRANCH}"
# Fast-forward only: refuse if local has diverged (someone committed on host).
if ! git merge --ff-only "origin/${ENIX_BRANCH}"; then
  die "local ${ENIX_BRANCH} has diverged from origin — refusing non-ff update. \
Resolve on the source machine."
fi
POST="$(current_sha)"
log "checkout updated: ${PRE} -> ${POST}"

# ---- 3. Build pipeline (in backend/) ----------------------------------------
cd "${ENIX_BACKEND_DIR}"
# The live service runs with NODE_ENV=production, which makes `npm ci` skip
# devDependencies (typescript, vitest, tsc). The build + typecheck + tests need
# those, so force a full install for this phase regardless of ambient NODE_ENV.
log "npm ci (including devDependencies for build)..."
NODE_ENV=development npm ci --include=dev --no-audit --no-fund || die "npm ci failed"
log "typecheck..."
npm run typecheck || die "typecheck failed"
log "build..."
npm run build || die "build failed"
log "tests..."
NODE_ENV=test npm test || die "tests failed"

# ---- 4. Migrations (idempotent) ---------------------------------------------
log "db:migrate..."
npm run db:migrate || die "db:migrate failed"

log "=== deploy.sh OK — built+migrated at ${POST}. Safe to restart the service. ==="
echo "${POST}"
exit 0
