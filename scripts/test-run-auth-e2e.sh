#!/usr/bin/env bash
# Companion contract test for scripts/run-auth-e2e.sh (#12779).
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
target="$repo_root/scripts/run-auth-e2e.sh"
runner="$repo_root/e2e/runAuthE2E.ts"

bash -n "$target"

# Required checkout guard must fail closed when ESHU_DEPLOY_CHECKOUT is unset.
# Stub docker/node/go on PATH so this contract test stays hermetic in minimal
# CI containers (e.g., ghcr.io/eshu-hq/ci-tools) that do not ship Docker or Node.
fake_bin="$(mktemp -d)"
trap 'rm -rf "$fake_bin"' EXIT
for tool in docker node go; do
  printf '#!/usr/bin/env bash\nexit 0\n' >"$fake_bin/$tool"
  chmod +x "$fake_bin/$tool"
done

# Also unset ESHU_REPO_ROOT/ESHU_GO_ROOT: prebuilt-image runs must not
# require them, so the failure must name ESHU_DEPLOY_CHECKOUT, not them.
if out="$(env -u ESHU_DEPLOY_CHECKOUT -u ESHU_REPO_ROOT -u ESHU_GO_ROOT PATH="$fake_bin:$PATH" bash "$target" 2>&1)"; then
  echo "FAIL: run-auth-e2e.sh succeeded without ESHU_DEPLOY_CHECKOUT" >&2
  exit 1
fi
if ! printf '%s\n' "$out" | grep -q 'ESHU_DEPLOY_CHECKOUT'; then
  echo "FAIL: missing ESHU_DEPLOY_CHECKOUT error did not name ESHU_DEPLOY_CHECKOUT: $out" >&2
  exit 1
fi

# A configured but non-executable ESHU_E2E_ESHU_BINARY must fail closed
# (naming the path) instead of silently falling back to a source build.
printf 'not a binary\n' >"$fake_bin/not-executable"
chmod 644 "$fake_bin/not-executable"
if out="$(env -u ESHU_REPO_ROOT -u ESHU_GO_ROOT ESHU_E2E_ESHU_BINARY="$fake_bin/not-executable" PATH="$fake_bin:$PATH" bash "$target" 2>&1)"; then
  echo "FAIL: run-auth-e2e.sh succeeded with a non-executable ESHU_E2E_ESHU_BINARY" >&2
  exit 1
fi
if ! printf '%s\n' "$out" | grep -q "ESHU_E2E_ESHU_BINARY is set but is not an executable file: $fake_bin/not-executable"; then
  echo "FAIL: non-executable ESHU_E2E_ESHU_BINARY error did not name the path: $out" >&2
  exit 1
fi

# Every optional inherited harness input documented in run-auth-e2e.sh must be
# read by e2e/runAuthE2E.ts (and vice versa).
for var in ESHU_E2E_SETUP_TOKEN ESHU_E2E_DECLARATIVE_FILE ESHU_E2E_DECLARATIVE_LIVE_OIDC; do
  if ! grep -q "$var" "$target"; then
    echo "FAIL: $target does not document $var" >&2
    exit 1
  fi
  if ! grep -q "$var" "$runner"; then
    echo "FAIL: $runner does not read $var" >&2
    exit 1
  fi
done

# eshu-e2e#2: the deploy stack parameterizes the OIDC static client-secret
# mount natively (ESHU_E2E_OIDC_STATIC_CLIENT_SECRET_PATH, eshu-deploy#121),
# so every runner must export this repo's fixture secret and no runner may
# pass the former docker-compose.e2e-fixtures override workaround.
secret_export='export ESHU_E2E_OIDC_STATIC_CLIENT_SECRET_PATH="${ESHU_E2E_OIDC_STATIC_CLIENT_SECRET_PATH:-${repo_root}/e2e/fixtures/oidc-static-client-secret}"'
for script in run-auth-e2e.sh run-auth-mcp-e2e.sh verify-auth-mcp-e2e-sensitivity.sh; do
  if ! grep -Fq "$secret_export" "$repo_root/scripts/$script"; then
    echo "FAIL: scripts/$script does not export ESHU_E2E_OIDC_STATIC_CLIENT_SECRET_PATH from e2e/fixtures/oidc-static-client-secret" >&2
    exit 1
  fi
done

override_name='docker-compose.e2e-fixtures.override.yaml'
if [[ -e "$repo_root/e2e/fixtures/$override_name" ]]; then
  echo "FAIL: temporary workaround e2e/fixtures/$override_name still exists" >&2
  exit 1
fi
for f in scripts/run-auth-e2e.sh scripts/run-auth-mcp-e2e.sh scripts/verify-auth-mcp-e2e-sensitivity.sh scripts/ci/compose.sh README.md AGENTS.md; do
  if grep -Fq "$override_name" "$repo_root/$f"; then
    echo "FAIL: $f still references $override_name" >&2
    exit 1
  fi
done
if grep -Fq "$override_name" "$repo_root"/e2e/*.ts "$repo_root"/scripts/lib/*.sh 2>/dev/null; then
  echo "FAIL: e2e/ or scripts/lib/ still references $override_name" >&2
  exit 1
fi

# Render check (when a deploy checkout + real Docker are available): with the
# runners' exported env and NO override file, the deploy compose must mount
# both fixtures from this repo. Skipped explicitly, never silently, when
# ESHU_DEPLOY_CHECKOUT is unset (e.g. the unit CI job, which does not check
# out eshu-deploy).
if [[ -n "${ESHU_DEPLOY_CHECKOUT:-}" && -f "${ESHU_DEPLOY_CHECKOUT}/compose/docker-compose.e2e.yaml" ]]; then
  # Restore the pre-stub PATH so `docker` is the real CLI, not the fake above.
  saved_path="$PATH"
  fake_prefix="$fake_bin:"
  PATH="${saved_path#"$fake_prefix"}"
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    rendered="$(
      ESHU_DEPLOY_CHECKOUT="$ESHU_DEPLOY_CHECKOUT" \
      ESHU_REPO_ROOT="${ESHU_REPO_ROOT:-$repo_root}" \
      ESHU_E2E_PROJECT_NAME="eshu-e2e-auth-contract" \
      ESHU_E2E_OIDC_STATIC_CONFIG_PATH="${repo_root}/e2e/fixtures/oidc-static-config.json" \
      ESHU_E2E_OIDC_STATIC_CLIENT_SECRET_PATH="${ESHU_E2E_OIDC_STATIC_CLIENT_SECRET_PATH:-${repo_root}/e2e/fixtures/oidc-static-client-secret}" \
      docker compose -p eshu-e2e-auth-contract -f "${ESHU_DEPLOY_CHECKOUT}/compose/docker-compose.e2e.yaml" config
    )"
    PATH="$saved_path"
    for mount in \
      "source: ${repo_root}/e2e/fixtures/oidc-static-config.json" \
      "target: /e2e/oidc-static-config.json" \
      "source: ${repo_root}/e2e/fixtures/oidc-static-client-secret" \
      "target: /e2e/oidc-static-client-secret"; do
      if ! printf '%s\n' "$rendered" | grep -Fq "$mount"; then
        echo "FAIL: docker compose config (no override) does not render mount: $mount" >&2
        exit 1
      fi
    done
    echo "render check: deploy compose mounts both OIDC fixtures from this repo without an override"
  else
    PATH="$saved_path"
    echo "SKIP: render check (no real docker compose available)"
  fi
else
  echo "SKIP: render check (ESHU_DEPLOY_CHECKOUT unset or missing compose/docker-compose.e2e.yaml)"
fi

# Prebuilt-image contract: no wrapper hard-requires ESHU_REPO_ROOT, builds
# images, or probes the API satellite's nonexistent /healthz. The API
# readiness probes are /health + /readyz; MCP keeps /health.
for script in run-auth-e2e.sh run-auth-mcp-e2e.sh verify-auth-mcp-e2e-sensitivity.sh; do
  f="$repo_root/scripts/$script"
  bash -n "$f"
  if grep -Fq 'up -d --build' "$f"; then
    echo "FAIL: scripts/$script still builds images (up -d --build)" >&2
    exit 1
  fi
  if grep -Fq '${ESHU_REPO_ROOT:?' "$f"; then
    echo "FAIL: scripts/$script still hard-requires ESHU_REPO_ROOT" >&2
    exit 1
  fi
  if grep -Fq '${api_base}/healthz' "$f"; then
    echo "FAIL: scripts/$script probes API /healthz (satellite serves /health + /readyz)" >&2
    exit 1
  fi
done
if ! grep -Fq 'for endpoint in /health /readyz' "$repo_root/scripts/run-auth-e2e.sh"; then
  echo "FAIL: run-auth-e2e.sh API readiness probe is not /health + /readyz" >&2
  exit 1
fi
if ! grep -Fq '"${api_base}/health" "${api_base}/readyz" "${mcp_base}/health"' "$repo_root/scripts/run-auth-mcp-e2e.sh"; then
  echo "FAIL: run-auth-mcp-e2e.sh readiness probes are not API /health+/readyz and MCP /health" >&2
  exit 1
fi
if ! grep -Fq '"${api_base}/health" "${mcp_base}/health"' "$repo_root/scripts/verify-auth-mcp-e2e-sensitivity.sh"; then
  echo "FAIL: verify-auth-mcp-e2e-sensitivity.sh readiness probes are not API/MCP /health" >&2
  exit 1
fi
for script in run-auth-e2e.sh run-auth-mcp-e2e.sh; do
  if ! grep -Fq 'ESHU_MOCK_OIDC_IMAGE' "$repo_root/scripts/$script"; then
    echo "FAIL: scripts/$script does not document GHCR image overrides" >&2
    exit 1
  fi
  if ! grep -Fq 'if [[ -n "${ESHU_REPO_ROOT:-}" ]]; then' "$repo_root/scripts/$script"; then
    echo "FAIL: scripts/$script does not gate the CI-image overlay on ESHU_REPO_ROOT" >&2
    exit 1
  fi
done

echo "PASS: run-auth-e2e.sh contract checks passed"
