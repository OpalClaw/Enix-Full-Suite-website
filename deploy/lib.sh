#!/usr/bin/env bash
# =============================================================================
# deploy/lib.sh — shared helpers for the Enix backend deploy harness.
# Sourced by deploy.sh, verify_health.sh, rollback.sh. Never run directly.
#
# Design contract: ALL judgment lives in these scripts. The orchestrating
# agent (which may be a low-capability model) branches ONLY on exit codes:
#   0  = success, proceed
#   != 0 = failure, do not proceed (fail-closed)
# No script ever edits source, "fixes" a build, or force-restarts prod on its
# own. Restart is a single deliberate tool call the agent makes between
# deploy.sh (exit 0) and verify_health.sh.
# =============================================================================
set -euo pipefail

# ---- Config (override via env or deploy/deploy.env) -------------------------
# Resolve repo root as the parent of this script's dir, so the harness works
# regardless of which account/path it's checked out into.
DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${DEPLOY_DIR}/.." && pwd)"

# Optional local, gitignored config (DATABASE_URL, SERVICE_NAME, HEALTH_URL...).
if [[ -f "${DEPLOY_DIR}/deploy.env" ]]; then
  # shellcheck disable=SC1091
  set -a; . "${DEPLOY_DIR}/deploy.env"; set +a
fi

ENIX_BRANCH="${ENIX_BRANCH:-main}"
ENIX_BACKEND_DIR="${ENIX_BACKEND_DIR:-${REPO_ROOT}/backend}"
ENIX_SERVICE_NAME="${ENIX_SERVICE_NAME:-enix-api}"
ENIX_HEALTH_URL="${ENIX_HEALTH_URL:-https://enix-api-sage1.zocomputer.io/api/health}"
ENIX_VERSION_URL="${ENIX_VERSION_URL:-https://enix-api-sage1.zocomputer.io/api/version}"
# State dir holds the last-known-good SHA so rollback has a deterministic target.
ENIX_STATE_DIR="${ENIX_STATE_DIR:-${DEPLOY_DIR}/.state}"
ENIX_LASTGOOD_FILE="${ENIX_STATE_DIR}/last_good_sha"
ENIX_DEPLOYLOG="${ENIX_STATE_DIR}/deploy.log"

mkdir -p "${ENIX_STATE_DIR}"

# ---- Logging ----------------------------------------------------------------
log()  { printf '[deploy %s] %s\n' "$(date -u +%H:%M:%SZ)" "$*" | tee -a "${ENIX_DEPLOYLOG}" >&2; }
die()  { log "FATAL: $*"; exit 1; }

# ---- Guards -----------------------------------------------------------------
require_cmd() { command -v "$1" >/dev/null 2>&1 || die "required command not found: $1"; }

ensure_clean_or_safe_tree() {
  # Refuse to deploy with uncommitted changes to tracked files — those would be
  # silently destroyed by the reset, and they mean someone edited prod by hand.
  cd "${REPO_ROOT}"
  if ! git diff --quiet --ignore-submodules HEAD -- 2>/dev/null; then
    die "working tree has uncommitted tracked changes — refusing to deploy. \
Commit or stash on the source machine first."
  fi
}

current_sha() { cd "${REPO_ROOT}" && git rev-parse HEAD; }
