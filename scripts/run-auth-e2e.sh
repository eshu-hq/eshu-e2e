#!/usr/bin/env bash
# Browser-auth E2E gate (issue #4971 phase 2).
#
# Unlike scripts/run-console-live-e2e.sh (which assumes an already-running,
# operator-managed corpus stack), this gate's acceptance items only mean
# something against a stack with ZERO local identities. Reusing a long-lived
# stack would let a prior run's admin identity mask a real "dead-end login
# form" regression. So this script OWNS the docker-compose.e2e.yaml stack's
# full lifecycle: it always brings up a fresh stack and always tears it down
# (`down -v` removes the named Postgres/graph volumes too), using an isolated
# Compose project name so it never touches a developer's own manually-started
# `eshu-e2e` stack (see the SSO auth E2E stack section of the Compose guide in
# eshu-hq/eshu-deploy: docs/run-locally/docker-compose.md).
#
# Usage: scripts/run-auth-e2e.sh
#   ESHU_KEEP_COMPOSE_STACK=true   Skip the `down -v` teardown for debugging.
#
# Optional inputs the browser runner reads from the inherited environment (the
# stack itself is booted from the eshu-deploy Compose file, so these only tell
# the runner what that stack was configured with):
#   ESHU_E2E_SETUP_TOKEN=<value>   The stack's ESHU_SETUP_TOKEN. Required only
#                                  when GET /api/v0/auth/setup-state reports
#                                  claim_mode=setup_token; the runner then
#                                  claims the wizard with it instead of the
#                                  generated bootstrap credential.
#   ESHU_E2E_DECLARATIVE_FILE=<path>
#                                  The ESHU_AUTH_PROVIDERS_DECLARATIVE_FILE
#                                  document the stack booted with (the committed
#                                  e2e/fixtures/declarative-
#                                  providers.json shape). Set: the runner asserts
#                                  the providers were reconciled active with their
#                                  branding and mappings. Unset: it asserts the
#                                  clean local-user fallback. The loader requires
#                                  https:// endpoint URLs, and the fixture's
#                                  pc_declared_github entry only appears on
#                                  GET /api/v0/auth/providers when the stack also
#                                  sets ESHU_AUTH_GITHUB_ENABLED=true. The
#                                  committed fixture uses https://idp.example.test
#                                  to prove reconciliation, branding, and mappings
#                                  without requiring a live TLS IdP.
#   ESHU_E2E_DECLARATIVE_LIVE_OIDC=true
#                                  Opt-in live browser OIDC round trip against
#                                  the first enabled declared OIDC provider. Set
#                                  only when the stack overlay serves a live TLS
#                                  IdP reachable at the declared https:// issuer.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

# By default the stack consumes prebuilt GHCR images named by the pinned
# eshu-deploy compose (compose/docker-compose.e2e.yaml under
# ESHU_DEPLOY_CHECKOUT) — no source build, so ESHU_REPO_ROOT is NOT
# required. Image overrides are inherited by that compose file:
# ESHU_IMAGE, ESHU_API_IMAGE, ESHU_MCP_IMAGE, ESHU_MOCK_OIDC_IMAGE, and
# ESHU_MOCK_GITHUB_IMAGE. ESHU_REPO_ROOT is only used when explicitly set
# (derived from ESHU_GO_ROOT=<root>/go when unset): it enables the
# CI-image overlay (ESHU_CI_IMAGES=1) and the exact-source CLI build.
if [[ -z "${ESHU_REPO_ROOT:-}" && -n "${ESHU_GO_ROOT:-}" ]]; then
  _go="${ESHU_GO_ROOT%/}"
  ESHU_REPO_ROOT="${_go%/go}"
fi
if [[ -n "${ESHU_REPO_ROOT:-}" ]]; then
  export ESHU_REPO_ROOT
fi
# The static OIDC config fixture lives in this repo; export its absolute
# path so the deploy mount does not resolve ./apps/console/... against the
# upstream checkout.
export ESHU_E2E_OIDC_STATIC_CONFIG_PATH="${repo_root}/e2e/fixtures/oidc-static-config.json"
# Companion client-secret fixture: the deploy stack mounts it natively via
# this env (eshu-deploy#121), so no compose override file is needed.
export ESHU_E2E_OIDC_STATIC_CLIENT_SECRET_PATH="${ESHU_E2E_OIDC_STATIC_CLIENT_SECRET_PATH:-${repo_root}/e2e/fixtures/oidc-static-client-secret}"

# shellcheck source=scripts/lib/auth_e2e_cli.sh
source "$repo_root/scripts/lib/auth_e2e_cli.sh"
# shellcheck source=scripts/lib/wait_http.sh
source "$repo_root/scripts/lib/wait_http.sh"

project="${ESHU_E2E_PROJECT_NAME:-eshu-e2e-auth}"
bind_addr="${ESHU_E2E_BIND_ADDR:-127.0.0.1}"
api_port="${ESHU_E2E_API_PORT:-28080}"
postgres_port="${ESHU_E2E_POSTGRES_PORT:-28432}"
postgres_password="${ESHU_E2E_POSTGRES_PASSWORD:-change-me}"
mock_oidc_port="${ESHU_E2E_MOCK_OIDC_PORT:-28090}"
mock_oidc_admin_port="${ESHU_E2E_MOCK_OIDC_ADMIN_PORT:-28091}"
keep_stack="${ESHU_KEEP_COMPOSE_STACK:-false}"

export ESHU_E2E_PROJECT_NAME="$project"
export ESHU_E2E_BIND_ADDR="$bind_addr"
export ESHU_E2E_API_PORT="$api_port"
export ESHU_E2E_POSTGRES_PORT="$postgres_port"
export ESHU_E2E_POSTGRES_PASSWORD="$postgres_password"
export ESHU_E2E_MOCK_OIDC_PORT="$mock_oidc_port"
export ESHU_E2E_MOCK_OIDC_ADMIN_PORT="$mock_oidc_admin_port"

# A prebuilt CLI was explicitly configured: fail closed when it is not
# executable instead of silently falling back to building from source.
if [[ -n "${ESHU_E2E_ESHU_BINARY:-}" && ( ! -f "${ESHU_E2E_ESHU_BINARY}" || ! -x "${ESHU_E2E_ESHU_BINARY}" ) ]]; then
  echo "run-auth-e2e: ESHU_E2E_ESHU_BINARY is set but is not an executable file: ${ESHU_E2E_ESHU_BINARY}" >&2
  exit 1
fi
# The stack's graph is Neo4j: docker-compose.e2e.yaml's neo4j service pulls
# the digest-pinned neo4j:2026-community image docker-compose.neo4j.yml names,
# and the Eshu/mock services use prebuilt GHCR images (no `--build`).

for tool in docker node; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "run-auth-e2e: missing required tool: $tool" >&2
    exit 1
  }
done
# go is only needed to build the exact-source CLI; a prebuilt binary
# (ESHU_E2E_ESHU_BINARY) skips both the requirement and the build.
if [[ -z "${ESHU_E2E_ESHU_BINARY:-}" ]]; then
  command -v go >/dev/null 2>&1 || {
    echo "run-auth-e2e: missing required tool: go (or set ESHU_E2E_ESHU_BINARY to a prebuilt eshu binary)" >&2
    exit 1
  }
fi

# The e2e stack moved to eshu-deploy under #8871: the Compose file comes
# from the ESHU_DEPLOY_CHECKOUT checkout (CI pins the extraction commit).
: "${ESHU_DEPLOY_CHECKOUT:?ESHU_DEPLOY_CHECKOUT must point at an eshu-hq/eshu-deploy checkout; the gate workflow checks it out at the pinned extraction commit}"
compose_args=(-p "$project" -f "${ESHU_DEPLOY_CHECKOUT}/compose/docker-compose.e2e.yaml")
# shellcheck source=scripts/lib/ci-image-compose.sh
source "$repo_root/scripts/lib/ci-image-compose.sh"
# CI-image overlay needs the upstream specs/ ledger; only prepare when
# ESHU_REPO_ROOT is explicitly set (prebuilt-image runs skip it).
if [[ -n "${ESHU_REPO_ROOT:-}" ]]; then
  eshu_ci_compose_prepare "${ESHU_REPO_ROOT}" "${compose_args[@]}"
fi

teardown() {
  local exit_code=$?
  trap - EXIT

  if ! auth_e2e_cli_cleanup; then
    echo "run-auth-e2e: temporary CLI cleanup failed" >&2
    exit_code=1
  fi
  if [[ "$keep_stack" == "true" ]]; then
    echo "run-auth-e2e: ESHU_KEEP_COMPOSE_STACK=true — leaving stack up: docker compose -p $project -f ${ESHU_DEPLOY_CHECKOUT}/compose/docker-compose.e2e.yaml down -v"
    exit "$exit_code"
  fi
  echo "run-auth-e2e: tearing down project $project"
  if ! bash "${repo_root}/scripts/ci/compose.sh" "${compose_args[@]}" -- down -v --remove-orphans >/dev/null 2>&1; then
    echo "run-auth-e2e: Compose teardown failed for project $project" >&2
    exit_code=1
  fi
  eshu_ci_compose_cleanup
  exit "$exit_code"
}
trap teardown EXIT

echo "run-auth-e2e: typechecking the gate"
npx tsc -p e2e/tsconfig.json

if [[ -n "${ESHU_E2E_ESHU_BINARY:-}" ]]; then
  echo "run-auth-e2e: using prebuilt eshu CLI at $ESHU_E2E_ESHU_BINARY"
  AUTH_E2E_CLI_BIN="$ESHU_E2E_ESHU_BINARY"
else
  echo "run-auth-e2e: building the exact-source eshu CLI"
  auth_e2e_cli_build "$repo_root"
fi

echo "run-auth-e2e: bringing up a FRESH stack (project $project) — zero identities required for the acceptance items"
bash "${repo_root}/scripts/ci/compose.sh" "${compose_args[@]}" -- up -d --wait

api_base="http://${bind_addr}:${api_port}"
echo "run-auth-e2e: probing readiness at $api_base"
# The standalone eshu-api satellite serves /health and /readyz (no /healthz).
# Its distroless image has no healthcheck, so `up --wait` only proves the
# container started: poll until the listener answers (wait_http_200).
for endpoint in /health /readyz; do
  if ! wait_http_200 "${api_base}${endpoint}" 60; then
    echo "run-auth-e2e: ${api_base}${endpoint} not ready; stack not ready" >&2
    exit 1
  fi
done

echo "run-auth-e2e: running the browser gate"
ESHU_E2E_API_BASE="$api_base" \
  ESHU_E2E_POSTGRES_HOST="$bind_addr" \
  ESHU_E2E_POSTGRES_PORT="$postgres_port" \
  ESHU_E2E_POSTGRES_PASSWORD="$postgres_password" \
  ESHU_E2E_MOCK_OIDC_PORT="$mock_oidc_port" \
  ESHU_E2E_MOCK_OIDC_ADMIN_PORT="$mock_oidc_admin_port" \
  ESHU_E2E_ESHU_BINARY="$AUTH_E2E_CLI_BIN" \
  node scripts/console-auth-e2e-runtime.mjs
