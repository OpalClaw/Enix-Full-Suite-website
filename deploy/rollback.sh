#!/usr/bin/env bash
# =============================================================================
# deploy/rollback.sh — STEP 4 (only runs if verify_health.sh failed).
#
# Restores the checkout to the last-known-good SHA and rebuilds, so that the
# agent's subsequent restart tool call brings the PREVIOUS working version back.
# It does NOT restart the service itself (same fail-safe boundary as deploy.sh):
# restart is always the agent's single deliberate tool call.
#
# Note on migrations: forward migrations are written additive/idempotent
# (ADD COLUMN IF NOT EXISTS, CREATE TABLE IF NOT EXISTS, renames guarded). A
# code rollback is safe against a migrated DB because the prior code simply
# ignores the new columns. We do NOT auto-run down-migrations (too dangerous
# unattended); if a destructive migration is ever needed, it must ship with a
# tested paired down-migration and a human in the loop.
#
# Exit 0  => checkout restored + rebuilt at last-good SHA. Agent must now make
#            its ONE restart tool call, then re-run verify_health.sh.
# Exit !=0 => could not roll back (e.g. no anchor). Escalate to a human.
# =============================================================================
set -euo pipefail
# shellcheck disable=SC1091
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

require_cmd git
require_cmd npm
require_cmd node

[[ -f "${ENIX_LASTGOOD_FILE}" ]] || die "no last-good SHA recorded — cannot auto-roll back. ESCALATE."
TARGET="$(cat "${ENIX_LASTGOOD_FILE}")"
[[ -n "${TARGET}" ]] || die "last-good SHA file empty — cannot roll back. ESCALATE."

log "=== rollback.sh start -> ${TARGET} ==="

cd "${REPO_ROOT}"
git fetch --prune origin || log "WARN: fetch failed; rolling back with local objects"
git checkout --quiet "${TARGET}" || die "checkout of ${TARGET} failed — ESCALATE"
log "checkout now at $(current_sha)"

cd "${ENIX_BACKEND_DIR}"
log "npm ci (rollback)..."
npm ci --no-audit --no-fund || die "npm ci failed during rollback — ESCALATE"
log "build (rollback)..."
npm run build || die "build failed during rollback — ESCALATE"

log "=== rollback.sh OK — restored ${TARGET}. Restart the service, then verify_health.sh ==="
echo "${TARGET}"
exit 0
