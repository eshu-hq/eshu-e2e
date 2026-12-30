#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2025-2026 eshu-hq
#
# Refreshes contracts/console-feature-map.v1.yaml from an eshu-console checkout.
# Usage: scripts/refresh-console-feature-map.sh [path-to-eshu-console]
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
console_dir="${1:-${ESHU_CONSOLE_CHECKOUT:-}}"
if [ -z "$console_dir" ] || [ ! -f "${console_dir}/specs/console-feature-map.v1.yaml" ]; then
	printf 'refresh-console-feature-map: pass an eshu-console checkout containing specs/console-feature-map.v1.yaml\n' >&2
	exit 2
fi

commit="$(git -C "$console_dir" rev-parse HEAD)"
out="${repo_root}/contracts/console-feature-map.v1.yaml"
{
	printf '# Vendored upstream Console feature map.\n'
	printf '# source_repo: eshu-hq/eshu-console\n'
	printf '# source_path: specs/console-feature-map.v1.yaml\n'
	printf '# source_commit: %s\n' "$commit"
	printf '# refresh: scripts/refresh-console-feature-map.sh <eshu-console-checkout>\n'
	printf '#\n'
	cat "${console_dir}/specs/console-feature-map.v1.yaml"
} >"$out"
printf 'refreshed %s from eshu-console@%s\n' "$out" "$commit"
