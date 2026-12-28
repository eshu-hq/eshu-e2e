#!/usr/bin/env bash
# Unit tests for scripts/lib/ci_image_compose.py and the GitHub Actions
# prebuilt path in scripts/ci/compose.sh (eshu-e2e#4 reviewd threads 1-2).
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bash -n "$repo_root/scripts/ci/compose.sh"

# Thread 1: the digest in _ESHU_GHCR is mandatory, and the prebuilt
# contract accepts only digest-pinned GHCR plus the pinned infra images.
REPO_ROOT="$repo_root" python3 <<'PY'
import json
import os
import pathlib
import sys

root = pathlib.Path(os.environ["REPO_ROOT"])
sys.path.insert(0, str(root / "scripts" / "lib"))
import ci_image_compose as m  # noqa: E402

digest = "a" * 64
pinned = f"ghcr.io/eshu-hq/eshu:main@sha256:{digest}"
assert m._is_approved_prebuilt(pinned), pinned
for bad in (
    "ghcr.io/eshu-hq/eshu",
    "ghcr.io/eshu-hq/eshu:latest",
    "ghcr.io/eshu-hq/eshu:main",
    f"ghcr.io/eshu-hq/eshu@sha256:{'a' * 63}",
    f"ghcr.io/eshu-hq/eshu@sha256:{'A' * 64}",
    f"ghcr.io/other/eshu@sha256:{digest}",
):
    assert not m._is_approved_prebuilt(bad), bad

contract = json.loads(
    (root / "contracts" / "e2e-prebuilt-images.v1.json").read_text(encoding="utf-8")
)


def cfg(services):
    return {"services": services}


# Positive: every shape the rendered e2e stack actually uses.
m.check_prebuilt_contract(
    cfg(
        {
            "eshu": {"image": pinned},
            "postgres": {"image": "postgres:18-alpine"},
            "neo4j": {
                "image": "neo4j:2026-community@sha256:eabfbb042bdaca2fd5e1950db1329b22c794eee80f0eacc4e7a729d44b2e863f"
            },
        }
    ),
    contract,
)


def rejected(services, want_service, want_fragment):
    try:
        m.check_prebuilt_contract(cfg(services), contract)
    except m.OverlayError as error:
        text = str(error)
        assert want_service in text and want_fragment in text, text
        return
    raise AssertionError(f"expected rejection for {services}")


# Negative: unapproved Docker Hub, tag-only/bare GHCR, local build.
rejected({"cache": {"image": "redis:latest"}}, "cache", "redis:latest")
rejected(
    {"eshu": {"image": "ghcr.io/eshu-hq/eshu:latest"}},
    "eshu",
    "ghcr.io/eshu-hq/eshu:latest",
)
rejected({"eshu": {"image": "ghcr.io/eshu-hq/eshu"}}, "eshu", "ghcr.io/eshu-hq/eshu")
rejected({"tool": {"image": "python:3.13-alpine"}}, "tool", "python:3.13-alpine")
rejected({"app": {"build": {"context": "."}}}, "app", "local build")
print("python: _is_approved_prebuilt and check_prebuilt_contract behave as pinned")
PY

# Thread 2: scripts/ci/compose.sh must fail closed under
# GITHUB_ACTIONS=true on the prebuilt path. A stub docker serves the
# rendered JSON from $FAKE_COMPOSE_JSON for `config` and echoes anything
# else, so the test needs no daemon and proves Compose never executes
# the real subcommand when the contract rejects the stack.
fake_bin="$(mktemp -d)"
trap 'rm -rf "$fake_bin"' EXIT
cat >"$fake_bin/docker" <<'EOF'
#!/usr/bin/env bash
for arg in "$@"; do
  if [[ "$arg" == "config" ]]; then
    cat "$FAKE_COMPOSE_JSON"
    exit 0
  fi
done
printf 'FAKE_DOCKER_RAN: %s\n' "$*"
EOF
chmod +x "$fake_bin/docker"
touch "$fake_bin/compose.yaml"

run_compose() {
  FAKE_COMPOSE_JSON="$1" GITHUB_ACTIONS=true \
    env -u ESHU_REPO_ROOT -u ESHU_GO_ROOT -u ESHU_CI_IMAGES \
    PATH="$fake_bin:$PATH" FAKE_COMPOSE_JSON="$1" \
    bash "$repo_root/scripts/ci/compose.sh" -f "$fake_bin/compose.yaml" -- "$2" 2>&1
}

good_json="$fake_bin/good.json"
python3 -c 'import json,sys; json.dump({"services":{"eshu":{"image":"ghcr.io/eshu-hq/eshu:main@sha256:"+"a"*64},"postgres":{"image":"postgres:18-alpine"}}}, open(sys.argv[1],"w"))' "$good_json"
if ! out="$(run_compose "$good_json" config)"; then
  echo "FAIL: compose.sh rejected an approved prebuilt stack under GITHUB_ACTIONS=true: $out" >&2
  exit 1
fi
echo "compose.sh: approved prebuilt stack passes under GITHUB_ACTIONS=true"

for bad_image in 'redis:latest' 'ghcr.io/eshu-hq/eshu:latest' 'ghcr.io/eshu-hq/eshu'; do
  bad_json="$fake_bin/bad.json"
  python3 -c 'import json,sys; json.dump({"services":{"badsvc":{"image":sys.argv[2]}}}, open(sys.argv[1],"w"))' "$bad_json" "$bad_image"
  if out="$(run_compose "$bad_json" up)"; then
    echo "FAIL: compose.sh ran an unapproved image ($bad_image) under GITHUB_ACTIONS=true" >&2
    exit 1
  fi
  if ! printf '%s\n' "$out" | grep -Fq 'badsvc'; then
    echo "FAIL: rejection of $bad_image did not name the offending service: $out" >&2
    exit 1
  fi
  if printf '%s\n' "$out" | grep -Fq 'FAKE_DOCKER_RAN'; then
    echo "FAIL: compose.sh executed the subcommand despite rejecting $bad_image" >&2
    exit 1
  fi
  echo "compose.sh: $bad_image rejected by name under GITHUB_ACTIONS=true"
done

# Teardown stays available even for a stack the contract would reject.
if ! out="$(run_compose "$bad_json" down)"; then
  echo "FAIL: compose.sh down was blocked by the prebuilt contract: $out" >&2
  exit 1
fi
echo "compose.sh: down bypasses the contract for teardown"

echo "PASS: ci-image-compose contract checks passed"
