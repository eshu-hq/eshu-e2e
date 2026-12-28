#!/usr/bin/env bash
# Run one CI Compose command with the same final image override as the gates.
# Usage: compose.sh <compose flags> -- <subcommand and args>
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
compose_args=()
while [[ "$#" -gt 0 && "$1" != "--" ]]; do
    compose_args+=("$1")
    shift
done
if [[ "${1:-}" != "--" || "$#" -lt 2 ]]; then
    printf 'usage: compose.sh <compose flags> -- <command>\n' >&2
    exit 2
fi
shift
# The stack root (build context, Dockerfile, specs/ ledger) is the upstream
# eshu checkout, not this e2e repo: derive ESHU_REPO_ROOT from ESHU_GO_ROOT
# (<root>/go) when unset. CI image mode (below) requires it explicitly;
# without it the project directory falls back to this repo for non-build
# commands only.
if [[ -z "${ESHU_REPO_ROOT:-}" && -n "${ESHU_GO_ROOT:-}" ]]; then
    _go="${ESHU_GO_ROOT%/}"
    ESHU_REPO_ROOT="${_go%/go}"
    export ESHU_REPO_ROOT
fi
stack_root="${ESHU_REPO_ROOT:-${repo_root}}"
# shellcheck source=scripts/lib/ci-image-compose.sh
source "${repo_root}/scripts/lib/ci-image-compose.sh"
normalized_args=()
while IFS= read -r line; do
    normalized_args+=("${line}")
done < <(eshu_ci_compose_ensure_project_directory "${stack_root}" "${compose_args[@]}")
compose_args=("${normalized_args[@]}")
# Prebuilt GHCR mode is the default: without ESHU_REPO_ROOT there is no
# upstream specs/ ledger to mirror from, and the deploy Compose files name
# digest-pinned ghcr.io/eshu-hq/ images directly — run Compose as-is even
# under GITHUB_ACTIONS=true. The Docker Hub guard below only applies in the
# explicit mirror mode (ESHU_REPO_ROOT set): there, prepare returns 0 with
# an empty overlay when ESHU_CI_IMAGES is not 1, and Compose would then run
# against the images the files name (Docker Hub), so a CI job that unsets
# or clears the variable fails here instead of pulling.
if [[ -z "${ESHU_REPO_ROOT:-}" && "${ESHU_CI_IMAGES:-0}" != "1" ]]; then
    # No ledger, no overlay: nothing to prepare. A pre-set overlay variable
    # belongs to an explicitly prepared stack, so only append it when
    # CI image mode was requested (handled below); here run directly.
    exec docker compose "${compose_args[@]}" "$@"
fi
if [[ "${GITHUB_ACTIONS:-}" == "true" && "${ESHU_CI_IMAGES:-}" != "1" ]]; then
    printf 'ci-compose: CI image mode is off in CI; refusing to run Compose against Docker Hub\n' >&2
    exit 1
fi
if [[ "${ESHU_CI_IMAGES:-0}" == "1" && -z "${ESHU_REPO_ROOT:-}" ]]; then
    printf 'ci-compose: ESHU_REPO_ROOT is unset (set it to an upstream eshu checkout root, or ESHU_GO_ROOT to its go/ directory); refusing to resolve the CI image ledger against this e2e repo\n' >&2
    exit 1
fi
if [[ "${ESHU_CI_IMAGES:-0}" == "1" && -n "${ESHU_CI_COMPOSE_OVERLAY:-}" ]]; then
    signature="$(eshu_ci_compose_signature "${stack_root}" "${compose_args[@]}")"
    if [[ ! -s "${ESHU_CI_COMPOSE_OVERLAY}" || "${signature}" != "${ESHU_CI_COMPOSE_SIGNATURE:-}" ]]; then
        printf 'ci-compose: prepared overlay no longer matches Compose files, environment, or pins\n' >&2
        exit 1
    fi
else
    eshu_ci_compose_prepare "${stack_root}" "${compose_args[@]}"
    trap eshu_ci_compose_cleanup EXIT
fi
if [[ -n "${ESHU_CI_COMPOSE_OVERLAY}" ]]; then
    compose_args+=(-f "${ESHU_CI_COMPOSE_OVERLAY}")
fi
docker compose "${compose_args[@]}" "$@"
