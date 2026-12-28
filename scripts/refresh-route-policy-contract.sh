#!/usr/bin/env bash
# Regenerate contracts/route-policy.v1.json from an upstream tool catalog
# artifact (tools.generated.json in the upstream eshu repo's toolcatalog
# package). Usage:
#
#   scripts/refresh-route-policy-contract.sh <path-to-tools.generated.json>
#
# The disclosure pattern/flags are carried over from the existing contract
# (their source of truth is contracts/disclosure-contract.v1.json). Rows are
# derived from the artifact mechanically (one default row per tool plus one
# row per route variant value), with method/path/body/query resolved from
# each row's arguments (the old Go Resolve() semantics: a matching variant
# replaces the base route wholesale, path placeholders are filled from the
# arguments, body/query keys map or rename them).
#
# Curated fields survive a refresh: an existing contract row matched by
# (tool, label) — with bare variant labels ("find_callers") and base-route
# curated labels aliasing the derived "arg=value"/"default" rows — keeps its
# label, arguments, class, accept, and acceptReason, and only its
# method/path/body/query are re-resolved. A preserved row whose arguments no
# longer resolve against the artifact fails the refresh loudly instead of
# emitting a broken row. Unmatched (new) rows start as arguments={},
# class=allowlisted, accept=[ok] and must be hand-curated afterwards (record
# the reason in the sync note). Rows for tools removed upstream are dropped.
# Row order: preserved rows keep their existing contract order; new rows
# append in artifact order. Review the diff before committing a refresh.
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
import copy
import json
import re
import sys
from urllib.parse import quote

artifact_path, contract_path = sys.argv[1], sys.argv[2]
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
        method, path, query, body = resolve(tool, arguments, strict_path=not preserved)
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
variant_values = {
    t["name"]: {v for variant in t.get("variants") or [] for v in variant["values"]}
    for t in artifact["tools"]
}

# Index existing rows by (tool, label), plus aliases so curated bare variant
# labels and base-route curated labels match the derived rows: exact keys
# first, then aliases (first writer wins), each row consumed at most once.
index = {}
for row in existing["rows"]:
    index.setdefault((row["tool"], row["label"]), row)
for row in existing["rows"]:
    values = variant_values.get(row["tool"], set())
    if row["label"] in values:
        index.setdefault((row["tool"], row["label"]), row)  # bare variant label
    elif row["label"] != "default":
        index.setdefault((row["tool"], "default"), row)  # base-route curated case

used = set()
derived = []  # (output_row, preserved) in artifact order
for tool in artifact["tools"]:
    name = tool["name"]
    derived_specs = [("default", None, None)]
    for variant in tool.get("variants") or []:
        for value in variant["values"]:
            derived_specs.append((f"{variant['arg']}={value}", variant["arg"], value))
    for derived_label, _varg, vvalue in derived_specs:
        candidates = [(name, derived_label)]
        if vvalue is not None:
            candidates.append((name, vvalue))
        match = None
        for key in candidates:
            row = index.get(key)
            if row is not None and id(row) not in used:
                match = row
                break
        if match is not None:
            used.add(id(match))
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
        else:
            derived.append(
                (
                    build_row(name, derived_label, {}, "allowlisted", ["ok"], None, preserved=False),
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

existing["source"] = {
    "repo": "eshu-hq/eshu",
    "commit": "refresh local (see git history)",
    "path": "go/internal/apicontract/toolcatalog/tools.generated.json",
    "artifact_version": artifact.get("version"),
    "tool_count": len(artifact["tools"]),
}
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
