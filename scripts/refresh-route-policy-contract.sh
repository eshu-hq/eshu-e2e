#!/usr/bin/env bash
# Regenerate contracts/route-policy.v1.json from an upstream tool catalog
# artifact (tools.generated.json in the upstream eshu repo's toolcatalog
# package). Usage:
#
#   scripts/refresh-route-policy-contract.sh <path-to-tools.generated.json> [--commit <sha>]
#   scripts/refresh-route-policy-contract.sh <path-to-tools.generated.json> [<sha>]
#   ESHU_UPSTREAM_COMMIT=<sha> scripts/refresh-route-policy-contract.sh <path-to-tools.generated.json>
#
# source.commit is preserved from the existing contract by default. Pass an
# explicit commit (--commit, a positional SHA, or ESHU_UPSTREAM_COMMIT) only
# when refreshing against a new upstream pin, so the recorded provenance
# always names the artifact's commit exactly.
#
# The disclosure pattern/flags are carried over from the existing contract
# (their source of truth is contracts/disclosure-contract.v1.json). Fresh
# rows are derived from the artifact mechanically (one default row per new
# tool plus one row per route variant value), with method/path/body/query
# resolved from
# each row's arguments (the old Go Resolve() semantics: a matching variant
# replaces the base route wholesale, path placeholders are filled from the
# arguments, body/query keys map or rename them).
#
# Curated fields survive a refresh: a tool that already has curated row(s)
# in the existing contract keeps exactly that row set — each row keeps its
# label, arguments, class, accept, and acceptReason, and only its
# method/path/body/query are re-resolved. No uncurated duplicate or variant
# rows are synthesized for a present tool, so a refresh against the pinned
# upstream artifact is idempotent. A preserved row whose arguments no longer
# resolve against the artifact (strict path resolution) fails the refresh
# loudly instead of emitting a broken row. Only a tool not yet present gets
# fresh rows: a default row plus one row per route variant value, the variant
# rows carrying {variant_arg: value} as their arguments so resolve() picks
# the variant's true method/path/body. Fresh rows are lenient (unfilled path
# placeholders stay in the template), start class=allowlisted, accept=[ok],
# and must be hand-curated afterwards (record the reason in the sync note).
# Rows for tools removed upstream are dropped. Row order: preserved rows
# keep their existing contract order; new rows append in artifact order.
# Review the diff before committing a refresh.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
contract="${repo_root}/contracts/route-policy.v1.json"
artifact="${1:?usage: refresh-route-policy-contract.sh <path-to-tools.generated.json> [--commit <sha>]}"
shift

# Explicit source.commit, highest precedence first: --commit flag, then a
# positional SHA, then ESHU_UPSTREAM_COMMIT. Empty means "preserve the
# existing contract's source.commit" (handled in the Python below).
flag_commit=""
positional_commit=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --commit)
      [[ $# -ge 2 && -n "${2:-}" ]] || {
        echo "refresh-route-policy-contract: --commit requires a non-empty SHA argument" >&2
        exit 1
      }
      flag_commit="$2"
      shift 2
      ;;
    --commit=*)
      flag_commit="${1#--commit=}"
      [[ -n "${flag_commit}" ]] || {
        echo "refresh-route-policy-contract: --commit requires a non-empty SHA argument" >&2
        exit 1
      }
      shift
      ;;
    --)
      shift
      ;;
    -*)
      echo "refresh-route-policy-contract: unknown option: $1" >&2
      exit 1
      ;;
    *)
      [[ -z "${positional_commit}" ]] || {
        echo "refresh-route-policy-contract: unexpected extra argument: $1" >&2
        exit 1
      }
      positional_commit="$1"
      shift
      ;;
  esac
done
explicit_commit="${flag_commit:-${positional_commit:-${ESHU_UPSTREAM_COMMIT:-}}}"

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

python3 - "${artifact}" "${contract}" "${explicit_commit}" <<'PY'
import copy
import json
import re
import sys
from urllib.parse import quote

artifact_path, contract_path = sys.argv[1], sys.argv[2]
explicit_commit = sys.argv[3] if len(sys.argv) > 3 else ""
artifact = json.load(open(artifact_path))
existing = json.load(open(contract_path))


def stringify(value):
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, str):
        return value
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return str(int(value)) if value.is_integer() else repr(value)
    return ""


def first_arg_text(args, alternatives):
    for name in alternatives.split("|"):
        if name in args:
            text = stringify(args[name])
            if text.strip() != "":
                return text
    return ""


def resolve(tool, args, strict_path=True):
    """Mirror toolcatalog.Resolve; raise ValueError when a path arg is missing.

    With strict_path=False (fresh rows only), unfilled placeholders stay in
    the template so const-only body/query keys still surface.
    """
    method = tool["method"]
    path_template = tool["path"]
    query_params = tool.get("query") or []
    body_keys = tool.get("body_keys") or []
    for variant in tool.get("variants") or []:
        got = args.get(variant["arg"])
        if isinstance(got, str) and got in variant["values"]:
            method = variant["method"]
            path_template = variant["path"]
            query_params = variant.get("query") or []
            body_keys = variant.get("body_keys") or []
            break

    def fill(match):
        arg = match.group(1)
        text = first_arg_text(args, arg)
        if text.strip() == "":
            if strict_path:
                raise ValueError(
                    f"tool {tool['name']!r} requires argument {arg!r} for its route path"
                )
            return match.group(0)
        return quote(text, safe="-._~$&+,;=:@")

    path = re.sub(r"\{([^}]+)\}", fill, path_template)

    query = {}
    for q in query_params:
        if q.get("key") == "fields" or q.get("arg") == "fields":
            continue
        qarg = q.get("arg") or ""
        if qarg and qarg in args:
            text = stringify(args[qarg])
            if text != "":
                query[q["key"]] = text
                continue
        const = q.get("const")
        if const:
            query[q["key"]] = const if isinstance(const, str) else str(const)

    body = {}
    for b in body_keys:
        if b.get("key") == "fields" or b.get("arg") == "fields":
            continue
        barg = b.get("arg") or ""
        if barg and barg in args and args[barg] is not None:
            body[b["key"]] = copy.deepcopy(args[barg])
            continue
        if "const" in b:
            body[b["key"]] = copy.deepcopy(b["const"])
    return method, path, query, body


def build_row(tool_name, label, arguments, cls, accept, accept_reason, *, preserved):
    tool = by_name[tool_name]
    try:
        method, path, query, body = resolve(tool, arguments, strict_path=preserved)
    except ValueError as err:
        sys.exit(
            f"refresh-route-policy-contract: preserved row {tool_name}/{label} "
            f"no longer resolves against the artifact: {err}; "
            "curate its arguments in the contract, then re-run"
        )
    row = {
        "tool": tool_name,
        "label": label,
        "method": method,
        "path": path,
        "class": cls,
        "arguments": copy.deepcopy(arguments),
    }
    if body:
        row["body"] = body
    if query:
        row["query"] = query
    row["accept"] = list(accept)
    if accept_reason:
        row["acceptReason"] = accept_reason
    return row


by_name = {t["name"]: t for t in artifact["tools"]}

# Group existing rows by tool. A tool that already has curated row(s) keeps
# exactly that set: synthesizing the default/variant rows an upstream tool
# merely *could* dispatch to would mint uncurated duplicates on every
# refresh and make the pinned contract non-idempotent. Only a tool not yet
# present gets fresh rows (default plus one per variant value, each variant
# row carrying its {arg: value} so resolve() selects the variant route).
existing_by_tool = {}
for row in existing["rows"]:
    existing_by_tool.setdefault(row["tool"], []).append(row)

derived = []  # (output_row, preserved) in artifact order
for tool in artifact["tools"]:
    name = tool["name"]
    curated = existing_by_tool.get(name)
    if curated:
        for match in curated:
            derived.append(
                (
                    build_row(
                        name,
                        match["label"],
                        match.get("arguments") or {},
                        match.get("class") or "allowlisted",
                        match.get("accept") if match.get("accept") is not None else ["ok"],
                        match.get("acceptReason"),
                        preserved=True,
                    ),
                    True,
                )
            )
        continue
    derived.append(
        (
            build_row(name, "default", {}, "allowlisted", ["ok"], None, preserved=False),
            False,
        )
    )
    for variant in tool.get("variants") or []:
        for value in variant["values"]:
            derived.append(
                (
                    build_row(
                        name,
                        f"{variant['arg']}={value}",
                        {variant["arg"]: value},
                        "allowlisted",
                        ["ok"],
                        None,
                        preserved=False,
                    ),
                    False,
                )
            )

# Preserved rows keep existing contract order; fresh rows append in artifact order.
preserved_by_key = {
    (r["tool"], r["label"]): r for r, was_preserved in derived if was_preserved
}
ordered = []
for row in existing["rows"]:
    key = (row["tool"], row["label"])
    if key in preserved_by_key:
        ordered.append(preserved_by_key.pop(key))
ordered.extend(r for r, was_preserved in derived if not was_preserved)
# Any preserved row whose existing position was not visited (defensive) appends.
ordered.extend(preserved_by_key.values())

existing_source = existing.get("source") if isinstance(existing.get("source"), dict) else {}
source_commit = explicit_commit or existing_source.get("commit", "")
source = {
    "repo": existing_source.get("repo", "eshu-hq/eshu"),
}
if source_commit:
    source["commit"] = source_commit
source.update(
    {
        "path": existing_source.get(
            "path", "go/internal/apicontract/toolcatalog/tools.generated.json"
        ),
        "artifact_version": artifact.get("version"),
        "tool_count": len(artifact["tools"]),
    }
)
existing["source"] = source
existing["rows"] = ordered
with open(contract_path, "w") as fh:
    json.dump(existing, fh, indent=2)
    fh.write("\n")
print(
    f"refresh-route-policy-contract: wrote {len(ordered)} rows "
    f"for {len(artifact['tools'])} tools "
    f"({sum(1 for _, p in derived if p)} preserved, {sum(1 for _, p in derived if not p)} new)"
)
PY
