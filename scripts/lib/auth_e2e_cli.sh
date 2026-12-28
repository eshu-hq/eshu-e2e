#!/usr/bin/env bash

# Shared exact-source CLI build for the fresh-stack auth gates. The browser
# runner invokes this binary only after the build completes, so its credential
# retrieval timeout measures the local Postgres operation rather than a cold Go
# compilation.

AUTH_E2E_CLI_DIR=""
AUTH_E2E_CLI_BIN=""

auth_e2e_cli_build() {
  local repo_root="${1:?repository root is required}"
  local temp_parent="${TMPDIR:-/tmp}"
  temp_parent="${temp_parent%/}"

  if [[ -n "$AUTH_E2E_CLI_DIR" ]]; then
    echo "auth-e2e-cli: build directory is already initialized" >&2
    return 1
  fi

  AUTH_E2E_CLI_DIR="$(mktemp -d "${temp_parent}/eshu-auth-e2e-cli.XXXXXX")"
  AUTH_E2E_CLI_BIN="${AUTH_E2E_CLI_DIR}/eshu"
  # This repo is standalone: the Go tree lives in the upstream eshu checkout.
  # Point ESHU_GO_ROOT at that checkout's go/ directory, or skip this build
  # entirely by exporting ESHU_E2E_ESHU_BINARY (handled by the run scripts).
  local go_root="${ESHU_GO_ROOT:-${repo_root}/go}"
  if [[ ! -d "${go_root}/cmd/eshu" ]]; then
    echo "auth-e2e-cli: no eshu CLI source at ${go_root}/cmd/eshu; set ESHU_GO_ROOT to an upstream eshu checkout's go/ directory, or set ESHU_E2E_ESHU_BINARY to a prebuilt binary" >&2
    auth_e2e_cli_cleanup || true
    return 1
  fi
  if ! go -C "${go_root}" build -trimpath -o "$AUTH_E2E_CLI_BIN" ./cmd/eshu; then
    auth_e2e_cli_cleanup || true
    return 1
  fi
}

auth_e2e_cli_cleanup() {
  if [[ -z "$AUTH_E2E_CLI_DIR" ]]; then
    return 0
  fi

  local temp_parent="${TMPDIR:-/tmp}"
  temp_parent="${temp_parent%/}"
  case "$AUTH_E2E_CLI_DIR" in
    "${temp_parent}"/eshu-auth-e2e-cli.*)
      if ! rm -rf -- "$AUTH_E2E_CLI_DIR"; then
        echo "auth-e2e-cli: failed to remove owned build directory" >&2
        return 1
      fi
      AUTH_E2E_CLI_DIR=""
      AUTH_E2E_CLI_BIN=""
      ;;
    *)
      echo "auth-e2e-cli: refusing to remove non-owned directory" >&2
      return 1
      ;;
  esac
}
