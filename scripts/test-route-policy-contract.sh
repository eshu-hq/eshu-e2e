#!/usr/bin/env bash
# Contract test for the pinned catalog-sweep artifacts
# (contracts/route-policy.v1.json + contracts/disclosure-contract.v1.json).
# Replaces the former Go-test derivation: the sweep policy and the disclosure
# pattern must be well-formed, mutually consistent, and free of Go-only regex
# constructs (an inline (?i) flag is a SyntaxError in JavaScript).
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
policy="${repo_root}/contracts/route-policy.v1.json"
disclosure="${repo_root}/contracts/disclosure-contract.v1.json"

for tool in jq node; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "FAIL: missing required tool: $tool" >&2
    exit 1
  }
done
[[ -s "${policy}" ]] || { echo "FAIL: route-policy contract missing: ${policy}" >&2; exit 1; }
[[ -s "${disclosure}" ]] || { echo "FAIL: disclosure contract missing: ${disclosure}" >&2; exit 1; }

jq -e . "${policy}" >/dev/null || { echo "FAIL: route-policy contract is not valid JSON" >&2; exit 1; }
jq -e . "${disclosure}" >/dev/null || { echo "FAIL: disclosure contract is not valid JSON" >&2; exit 1; }

# SweepPolicy shape the runner loads: non-empty rows, disclosure fields, and
# well-formed row fields (authMcpE2ECatalogSweep.ts loadSweepPolicy). The
# accept rule is class-conditional: an allowlisted row must name the outcomes
# it accepts (non-empty), while a shared_key_only / pending_row_filtering row
# expects a disclosed 403 and must declare accept == [] exactly — a non-empty
# accept on a refusing row would let judgeRow pass it on the wrong outcome.
# A multi-outcome accept must carry its acceptReason. body (when present) is
# the dispatcher's renamed-args object; query values are always strings.
jq -e '
  (.rows | type == "array" and length > 0) and
  (.disclosurePattern | type == "string" and length > 0) and
  (.disclosureFlags | type == "string") and
  (.rows | all(
    (.tool | type == "string" and length > 0) and
    (.label | type == "string" and length > 0) and
    (.method | type == "string" and length > 0) and
    (.path | type == "string" and length > 0) and
    (.class | IN("allowlisted", "shared_key_only", "pending_row_filtering")) and
    (.arguments | type == "object") and
    ((has("body") | not) or (.body | type == "object")) and
    ((has("query") | not) or ((.query | type == "object") and (.query | all(.[]; type == "string")))) and
    (
      (.class == "allowlisted" and (.accept | type == "array" and length > 0)) or
      ((.class == "shared_key_only" or .class == "pending_row_filtering") and .accept == [])
    ) and
    (((.accept | length) <= 1) or ((has("acceptReason")) and (.acceptReason | type == "string" and length > 0)))
  ))
' "${policy}" >/dev/null || { echo "FAIL: route-policy contract shape is invalid" >&2; exit 1; }

# The six single-repository tools dispatch to GET /repositories/$REPO/...:
# their resolved paths must carry the $REPO seed placeholder (the runner
# substitutes the granted repository id there), never a raw {repo_id}
# template the sweep would call literally.
jq -e '
  . as $root
  | ["get_repo_summary", "get_repo_context", "get_repo_story",
     "get_repository_stats", "get_repository_coverage", "get_repository_freshness"] as $single
  | all($single[];
      . as $tool
      | ([$root.rows[] | select(.tool == $tool)] | length > 0)
        and all($root.rows[] | select(.tool == $tool);
                .method == "GET" and (.path | contains("$REPO"))))
' "${policy}" >/dev/null || { echo "FAIL: a single-repo tool row is not GET with \$REPO in its path" >&2; exit 1; }

# The route-policy contract's disclosure fields must equal the disclosure
# contract's (single source of truth for the pattern).
jq -n --slurpfile p "${policy}" --slurpfile d "${disclosure}" -e '
  $p[0].disclosurePattern == $d[0].disclosurePattern and
  $p[0].disclosureFlags == $d[0].disclosureFlags
' >/dev/null || { echo "FAIL: route-policy disclosure fields disagree with disclosure contract" >&2; exit 1; }

# The disclosure pattern must compile as a JavaScript RegExp exactly as the
# runner constructs it (mirrors compileDisclosurePattern).
node - "${disclosure}" <<'NODE'
const { readFileSync } = require("node:fs");
const contract = JSON.parse(readFileSync(process.argv[2], "utf8"));
const pattern = contract.disclosurePattern;
const flags = contract.disclosureFlags;
if (/\((\?[:=!<>P]|i:|flags:)/.test(pattern) || pattern.includes("(?i)") || pattern.includes("(?")) {
  console.error(`FAIL: disclosurePattern carries a Go-only inline flag construct: ${pattern}`);
  process.exit(1);
}
let re;
try {
  re = new RegExp(pattern, flags);
} catch (error) {
  console.error(`FAIL: disclosurePattern does not compile as a JavaScript RegExp: ${error.message}`);
  process.exit(1);
}
for (const [text, want] of [
  ["Refused with a 403 for scoped tokens", true],
  ["Shared-key callers only", true],
  ["Runs a Cypher query", false],
]) {
  if (re.test(text) !== want) {
    console.error(`FAIL: disclosurePattern match for ${JSON.stringify(text)} is ${!want}, expected ${want}`);
    process.exit(1);
  }
}
NODE

# Refresh must merge, not wipe: run the refresh script in a fake tree over a
# synthetic artifact and prove curated fields (arguments, class, accept,
# acceptReason, $REPO-resolved paths) survive on matched rows instead of
# being reset to {}/allowlisted/[ok]. The fake artifact carries the real
# routes of four seeded tools: a single-repo GET, a shared-key-only tool, a
# tolerant multi-accept tool, and a curated-arguments POST.
refresh_tmp="$(mktemp -d)"
trap 'rm -rf "${refresh_tmp}"' EXIT
mkdir -p "${refresh_tmp}/scripts" "${refresh_tmp}/contracts"
cp "${repo_root}/scripts/refresh-route-policy-contract.sh" "${refresh_tmp}/scripts/"
cp "${policy}" "${refresh_tmp}/contracts/route-policy.v1.json"
cat >"${refresh_tmp}/tools.generated.json" <<'JSON'
{
  "version": "v2",
  "tools": [
    {"name": "get_repo_summary", "method": "GET", "path": "/api/v0/repositories/{repo_id}/stats"},
    {"name": "execute_cypher_query", "method": "POST", "path": "/api/v0/code/cypher",
     "body_keys": [{"key": "cypher_query", "arg": "cypher_query"}, {"key": "limit", "arg": "limit"}]},
    {"name": "get_file_content", "method": "POST", "path": "/api/v0/content/files/read",
     "body_keys": [{"key": "relative_path", "arg": "relative_path"}, {"key": "repo_id", "arg": "repo_id"}]},
    {"name": "find_code", "method": "POST", "path": "/api/v0/code/search",
     "body_keys": [{"key": "limit", "arg": "limit"}, {"key": "query", "arg": "query"}, {"key": "repo_id", "arg": "repo_id"}]}
  ]
}
JSON
bash "${refresh_tmp}/scripts/refresh-route-policy-contract.sh" "${refresh_tmp}/tools.generated.json" >/dev/null ||
  { echo "FAIL: refresh-route-policy-contract.sh failed against the synthetic artifact" >&2; exit 1; }
refreshed="${refresh_tmp}/contracts/route-policy.v1.json"
jq -n --slurpfile seeded "${policy}" --slurpfile refreshed "${refreshed}" -e '
  def seeded_row($tool): first($seeded[0].rows[] | select(.tool == $tool));
  def refreshed_row($tool): first($refreshed[0].rows[] | select(.tool == $tool));
  (refreshed_row("get_repo_summary") | .method == "GET"
    and (.path | contains("$REPO"))
    and .arguments == seeded_row("get_repo_summary").arguments)
  and (refreshed_row("execute_cypher_query") | .class == "shared_key_only" and .accept == [])
  and (refreshed_row("get_file_content")
    | .accept == seeded_row("get_file_content").accept
    and .acceptReason == seeded_row("get_file_content").acceptReason
    and .arguments == seeded_row("get_file_content").arguments)
  and (refreshed_row("find_code").arguments == seeded_row("find_code").arguments)
' >/dev/null || { echo "FAIL: refresh wiped curated route-policy row fields" >&2; exit 1; }

rows="$(jq -r '.rows | length' "${policy}")"
tools="$(jq -r '[.rows[].tool] | unique | length' "${policy}")"
echo "PASS: route-policy contract checks passed (${rows} rows across ${tools} tools)"
