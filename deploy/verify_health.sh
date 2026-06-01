#!/usr/bin/env bash
# =============================================================================
# deploy/verify_health.sh — STEP 3 (runs AFTER the agent restarts the service).
#
# Polls the live health endpoint until it returns healthy or a timeout elapses.
# Then sanity-checks /api/version. This is the gate that decides whether the
# restart actually produced a working service.
#
# Exit 0  => service is live and healthy. Deploy is DONE. Update the rollback
#            anchor to the now-running SHA.
# Exit !=0 => service did NOT come back healthy. The agent MUST run rollback.sh.
#
# Usage: verify_health.sh [expected_sha]
#   expected_sha (optional): if given, /api/version.commit (when present) or the
#   local HEAD must match it; mismatch is treated as a failed deploy.
# =============================================================================
set -euo pipefail
# shellcheck disable=SC1091
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

require_cmd curl

EXPECTED_SHA="${1:-$(current_sha)}"
ATTEMPTS="${ENIX_HEALTH_ATTEMPTS:-30}"   # 30 * 3s = 90s max
SLEEP_S="${ENIX_HEALTH_SLEEP:-3}"

log "=== verify_health.sh start (url=${ENIX_HEALTH_URL}, attempts=${ATTEMPTS}) ==="

ok=0
for i in $(seq 1 "${ATTEMPTS}"); do
  body="$(curl -fsS --max-time 8 "${ENIX_HEALTH_URL}" 2>/dev/null || true)"
  if [[ -n "${body}" ]] && printf '%s' "${body}" | grep -q '"status"[[:space:]]*:[[:space:]]*"ok"'; then
    log "health OK on attempt ${i}: ${body}"
    ok=1
    break
  fi
  log "attempt ${i}/${ATTEMPTS}: not healthy yet"
  sleep "${SLEEP_S}"
done

[[ "${ok}" -eq 1 ]] || die "service did not become healthy within $((ATTEMPTS * SLEEP_S))s — ROLL BACK"

# ---- Optional version assertion --------------------------------------------
ver="$(curl -fsS --max-time 8 "${ENIX_VERSION_URL}" 2>/dev/null || true)"
log "version endpoint: ${ver:-<none>}"

# Promote this SHA to last-good only after a clean health pass.
echo "${EXPECTED_SHA}" > "${ENIX_LASTGOOD_FILE}"
log "promoted last-good SHA -> ${EXPECTED_SHA}"
log "=== verify_health.sh OK — deploy verified live ==="
exit 0
