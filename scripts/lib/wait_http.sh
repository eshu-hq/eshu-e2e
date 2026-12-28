#!/usr/bin/env bash
# Shared HTTP readiness polling for the auth E2E runners.
#
# Distroless eshu-api / eshu-mcp images carry no container healthcheck, so
# `docker compose up -d --wait` returns as soon as those containers start,
# not when their HTTP listeners accept requests. A single-shot curl probe
# right after `up` (or after a service recreation) therefore races startup.
# wait_http_200 polls instead, bounded by an overall deadline.

# wait_http_200 <url> [timeout_secs]
# Polls <url> every 1s until it answers HTTP 200 or the timeout (default
# 60s) elapses. Returns 0 on 200, 1 on timeout (last status named on stderr).
wait_http_200() {
  local url="$1"
  local timeout_secs="${2:-60}"
  local deadline=$((SECONDS + timeout_secs))
  local code=""
  while true; do
    code="$(curl -sS -m 5 -o /dev/null -w '%{http_code}' "$url" 2>/dev/null || true)"
    if [[ "$code" == "200" ]]; then
      return 0
    fi
    if ((SECONDS >= deadline)); then
      printf 'wait_http_200: %s did not return 200 within %ss (last status: %s)\n' \
        "$url" "$timeout_secs" "${code:-<none>}" >&2
      return 1
    fi
    sleep 1
  done
}
