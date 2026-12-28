#!/usr/bin/env bash
# Regenerate contracts/route-policy.v1.json from an upstream tool catalog
# artifact (tools.generated.json in the upstream eshu repo's toolcatalog
# package). Usage:
#
#   scripts/refresh-route-policy-contract.sh <path-to-tools.generated.json>
#
# The disclosure pattern/flags are carried over from the existing contract
# (their source of truth is contracts/disclosure-contract.v1.json). Rows are
# derived mechanically: one default row per tool plus one row per route
# variant value, all class=allowlisted with accept=[ok] and arguments={}.
# DERIVED limitation: upstream no longer publishes the route-class predicates
# the deleted Go sweep-policy test used, so shared_key_only /
# pending_row_filtering rows and curated arguments must be hand-edited into
# the contract afterwards (record the reason in the sync note). Review the
# diff before committing a refresh.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
contract="${repo_root}/contracts/route-policy.v1.json"
artifact="${1:?usage: refresh-route-policy-contract.sh <path-to-tools.generated.json>}"

command -v python3 >/dev/null 2>&1 || {
  echo "refresh-route-policy-contract: missing required tool: python3" >&2
  exit 1
}
[[ -s "${artifact}" ]] || {
  echo "refresh-route-policy-contract: artifact not found or empty: ${artifact}" >&2
  exit 1
}
[[ -s "${contract}" ]] || {
  echo "refresh-route-policy-contract: existing contract missing at ${contract}; refusing to guess disclosure fields" >&2
  exit 1
}

python3 - "${artifact}" "${contract}" <<'PY'
import json
import sys

artifact_path, contract_path = sys.argv[1], sys.argv[2]
artifact = json.load(open(artifact_path))
existing = json.load(open(contract_path))

rows = []
for tool in artifact["tools"]:
    rows.append(
        {
            "tool": tool["name"],
            "label": "default",
            "method": tool["method"],
            "path": tool["path"],
            "class": "allowlisted",
            "arguments": {},
            "accept": ["ok"],
        }
    )
    for variant in tool.get("variants") or []:
        for value in variant["values"]:
            rows.append(
                {
                    "tool": tool["name"],
                    "label": f"{variant['arg']}={value}",
                    "method": variant["method"],
                    "path": variant["path"],
                    "class": "allowlisted",
                    "arguments": {},
                    "accept": ["ok"],
                }
            )

existing["source"] = {
    "repo": "eshu-hq/eshu",
    "commit": "refresh local (see git history)",
    "path": "go/internal/apicontract/toolcatalog/tools.generated.json",
    "artifact_version": artifact.get("version"),
    "tool_count": len(artifact["tools"]),
}
existing["rows"] = rows
with open(contract_path, "w") as fh:
    json.dump(existing, fh, indent=2)
    fh.write("\n")
print(f"refresh-route-policy-contract: wrote {len(rows)} rows for {len(artifact['tools'])} tools")
PY
