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

# Provenance must name the current upstream artifact location and pin.
jq -e '
  (.source.path == "go/internal/runtime/apicontract/toolcatalog/tools.generated.json") and
  (.source.commit | type == "string" and length >= 7) and
  (.source.tool_count == 221) and
  (.source.artifact_version == "v2")
' "${policy}" >/dev/null || { echo "FAIL: route-policy source provenance is stale" >&2; exit 1; }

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

# Strict-path regression (P1): resolve() is strict for PRESERVED rows and
# lenient for FRESH rows. A brand-new tool whose route still carries an
# unfilled {repo_id} placeholder must refresh successfully with the
# placeholder kept (fresh rows start uncurated, so a template path is the
# honest placeholder); a preserved row whose route gains a {missing_param}
# its curated arguments do not provide must fail loudly instead of emitting
# a row that would call the template literally.
make_fake_tree() {
  local dir="$1"
  mkdir -p "${dir}/scripts" "${dir}/contracts"
  cp "${repo_root}/scripts/refresh-route-policy-contract.sh" "${dir}/scripts/"
}

case_a="${refresh_tmp}/case-fresh-placeholder"
make_fake_tree "${case_a}"
printf '{"rows":[]}\n' >"${case_a}/contracts/route-policy.v1.json"
cat >"${case_a}/tools.generated.json" <<'JSON'
{"version":"v2","tools":[{"name":"brand_new_tool","method":"GET","path":"/api/v0/repositories/{repo_id}/stats"}]}
JSON
bash "${case_a}/scripts/refresh-route-policy-contract.sh" "${case_a}/tools.generated.json" >/dev/null ||
  { echo "FAIL: refresh rejected a brand-new tool with an unfilled {repo_id} path param" >&2; exit 1; }
jq -e '
  (.rows | length == 1)
  and (.rows[0].tool == "brand_new_tool")
  and (.rows[0].label == "default")
  and (.rows[0].path == "/api/v0/repositories/{repo_id}/stats")
  and (.rows[0].arguments == {})
' "${case_a}/contracts/route-policy.v1.json" >/dev/null ||
  { echo "FAIL: fresh row did not keep the {repo_id} placeholder" >&2; exit 1; }

case_b="${refresh_tmp}/case-preserved-missing-param"
make_fake_tree "${case_b}"
cat >"${case_b}/contracts/route-policy.v1.json" <<'JSON'
{"rows":[{"tool":"existing_tool","label":"default","method":"GET","path":"/api/v0/repositories/$REPO/stats","class":"allowlisted","arguments":{"repo_id":"$REPO"},"accept":["ok"]}]}
JSON
cat >"${case_b}/tools.generated.json" <<'JSON'
{"version":"v2","tools":[{"name":"existing_tool","method":"GET","path":"/api/v0/repositories/{repo_id}/things/{missing_param}"}]}
JSON
if case_b_out="$(bash "${case_b}/scripts/refresh-route-policy-contract.sh" "${case_b}/tools.generated.json" 2>&1)"; then
  echo "FAIL: refresh silently accepted a preserved row whose route gained {missing_param}" >&2
  exit 1
fi
case "${case_b_out}" in
  *missing_param*) ;;
  *) echo "FAIL: preserved-row refresh failure did not name missing_param: ${case_b_out}" >&2; exit 1 ;;
esac

# Idempotency regression (P2): a tool that already has curated row(s) keeps
# exactly that set — refresh must not synthesize a default row or the other
# variant values upstream could dispatch to. Only a tool not yet present
# gets fresh rows, and a fresh variant row carries {arg: value} so resolve()
# selects the variant's true method/path/body instead of the base route.
case_c="${refresh_tmp}/case-idempotent-variants"
make_fake_tree "${case_c}"
cat >"${case_c}/contracts/route-policy.v1.json" <<'JSON'
{"rows":[{"tool":"variant_tool","label":"find_callers","method":"POST","path":"/api/v0/relationships/story","class":"allowlisted","arguments":{"query_type":"find_callers","target":"t"},"body":{"direction":"incoming","query_type":"find_callers","target":"t"},"accept":["ok"]}]}
JSON
cat >"${case_c}/tools.generated.json" <<'JSON'
{"version":"v2","tools":[
  {"name":"variant_tool","method":"POST","path":"/api/v0/relationships",
   "body_keys":[{"key":"query_type","arg":"query_type"},{"key":"target","arg":"target"}],
   "variants":[
     {"arg":"query_type","values":["find_callers"],"method":"POST","path":"/api/v0/relationships/story",
      "body_keys":[{"key":"direction","const":"incoming"},{"key":"query_type","arg":"query_type"},{"key":"target","arg":"target"}]},
     {"arg":"query_type","values":["find_callees"],"method":"POST","path":"/api/v0/relationships/story2",
      "body_keys":[{"key":"direction","const":"outgoing"},{"key":"query_type","arg":"query_type"},{"key":"target","arg":"target"}]}]},
  {"name":"fresh_variant_tool","method":"POST","path":"/api/v0/fresh",
   "body_keys":[{"key":"query_type","arg":"query_type"}],
   "variants":[
     {"arg":"query_type","values":["find_callees"],"method":"POST","path":"/api/v0/fresh/story",
      "body_keys":[{"key":"direction","const":"outgoing"},{"key":"query_type","arg":"query_type"}]}]}
]}
JSON
bash "${case_c}/scripts/refresh-route-policy-contract.sh" "${case_c}/tools.generated.json" >/dev/null ||
  { echo "FAIL: refresh failed against the variant idempotency artifact" >&2; exit 1; }
jq -e '
  def only_row($tool; $label): first(.rows[] | select(.tool == $tool and .label == $label));
  ([.rows[] | select(.tool == "variant_tool")] | length == 1)
  and (only_row("variant_tool"; "find_callers")
       | .label == "find_callers"
       and .path == "/api/v0/relationships/story" and .body.direction == "incoming")
  and ([.rows[] | select(.tool == "fresh_variant_tool")] | length == 2)
  and (only_row("fresh_variant_tool"; "default")
       | .path == "/api/v0/fresh" and .arguments == {})
  and (only_row("fresh_variant_tool"; "query_type=find_callees")
       | .path == "/api/v0/fresh/story" and .arguments == {"query_type": "find_callees"}
       and .body.direction == "outgoing" and .body.query_type == "find_callees")
' "${case_c}/contracts/route-policy.v1.json" >/dev/null ||
  { echo "FAIL: refresh synthesized uncurated rows for a present tool or misresolved a fresh variant row" >&2; exit 1; }
jq -c '.rows' "${case_c}/contracts/route-policy.v1.json" >"${case_c}/rows-run1.json"
bash "${case_c}/scripts/refresh-route-policy-contract.sh" "${case_c}/tools.generated.json" >/dev/null ||
  { echo "FAIL: second refresh failed against the variant artifact" >&2; exit 1; }
jq -c '.rows' "${case_c}/contracts/route-policy.v1.json" >"${case_c}/rows-run2.json"
cmp -s "${case_c}/rows-run1.json" "${case_c}/rows-run2.json" ||
  { echo "FAIL: refresh is not idempotent (second run changed rows)" >&2; exit 1; }

# Pinned-upstream idempotency (fail closed): the vendored snapshot of the
# pinned upstream catalog (contracts/tools.generated.snapshot.json, extracted
# from eshu-hq/eshu at the commit recorded in route-policy.v1.json's
# source.commit) must exist in-repo — never a machine-local checkout path —
# and a refresh against it into a scratch copy must reproduce the committed
# rows byte-identically (222 rows across 221 tools, 0 new).
pinned_artifact="${repo_root}/contracts/tools.generated.snapshot.json"
[[ -s "${pinned_artifact}" ]] ||
  { echo "FAIL: pinned upstream snapshot missing or empty (fail closed): ${pinned_artifact}" >&2; exit 1; }
jq -e '.tools | type == "array" and length > 0' "${pinned_artifact}" >/dev/null ||
  { echo "FAIL: pinned upstream snapshot is not a valid tool catalog artifact" >&2; exit 1; }
jq -e '(.rows | length == 222) and ([.rows[].tool] | unique | length == 221)' "${policy}" >/dev/null ||
  { echo "FAIL: committed route-policy must carry 222 rows across 221 tools" >&2; exit 1; }
pinned_commit="$(jq -r '.source.commit // empty' "${policy}")"
[[ -n "${pinned_commit}" ]] ||
  { echo "FAIL: committed route-policy source.commit is missing" >&2; exit 1; }

pin_tmp="${refresh_tmp}/case-pinned"
make_fake_tree "${pin_tmp}"
cp "${policy}" "${pin_tmp}/contracts/route-policy.v1.json"
pin_out="$(bash "${pin_tmp}/scripts/refresh-route-policy-contract.sh" "${pinned_artifact}")" ||
  { echo "FAIL: refresh failed against the pinned upstream snapshot" >&2; exit 1; }
case "${pin_out}" in
  *" 0 new)"*) ;;
  *) echo "FAIL: refresh against the pinned snapshot did not report 0 new rows: ${pin_out}" >&2; exit 1 ;;
esac
jq -c '.rows' "${policy}" >"${pin_tmp}/rows-committed.json"
jq -c '.rows' "${pin_tmp}/contracts/route-policy.v1.json" >"${pin_tmp}/rows-refreshed.json"
cmp -s "${pin_tmp}/rows-committed.json" "${pin_tmp}/rows-refreshed.json" ||
  { echo "FAIL: refresh against the pinned snapshot is not idempotent (rows differ from committed contract)" >&2; exit 1; }

# source.commit preservation: a refresh with no explicit commit preserves
# the existing source.commit exactly...
jq -r '.source.commit' "${pin_tmp}/contracts/route-policy.v1.json" >"${pin_tmp}/commit-preserved.txt"
[[ "$(cat "${pin_tmp}/commit-preserved.txt")" == "${pinned_commit}" ]] ||
  { echo "FAIL: refresh without an explicit commit did not preserve source.commit (${pinned_commit})" >&2; exit 1; }

# ...and a refresh with an explicit commit records that exact SHA, via the
# --commit flag, ESHU_UPSTREAM_COMMIT, and a positional SHA.
explicit_sha="0123456789abcdef0123456789abcdef01234567"
bash "${pin_tmp}/scripts/refresh-route-policy-contract.sh" "${pinned_artifact}" --commit "${explicit_sha}" >/dev/null ||
  { echo "FAIL: refresh with --commit failed against the pinned snapshot" >&2; exit 1; }
[[ "$(jq -r '.source.commit' "${pin_tmp}/contracts/route-policy.v1.json")" == "${explicit_sha}" ]] ||
  { echo "FAIL: refresh with --commit did not set source.commit to ${explicit_sha}" >&2; exit 1; }

cp "${policy}" "${pin_tmp}/contracts/route-policy.v1.json"
ESHU_UPSTREAM_COMMIT="${explicit_sha}" \
  bash "${pin_tmp}/scripts/refresh-route-policy-contract.sh" "${pinned_artifact}" >/dev/null ||
  { echo "FAIL: refresh with ESHU_UPSTREAM_COMMIT failed against the pinned snapshot" >&2; exit 1; }
[[ "$(jq -r '.source.commit' "${pin_tmp}/contracts/route-policy.v1.json")" == "${explicit_sha}" ]] ||
  { echo "FAIL: refresh with ESHU_UPSTREAM_COMMIT did not set source.commit to ${explicit_sha}" >&2; exit 1; }

cp "${policy}" "${pin_tmp}/contracts/route-policy.v1.json"
bash "${pin_tmp}/scripts/refresh-route-policy-contract.sh" "${pinned_artifact}" "${explicit_sha}" >/dev/null ||
  { echo "FAIL: refresh with a positional SHA failed against the pinned snapshot" >&2; exit 1; }
[[ "$(jq -r '.source.commit' "${pin_tmp}/contracts/route-policy.v1.json")" == "${explicit_sha}" ]] ||
  { echo "FAIL: refresh with a positional SHA did not set source.commit to ${explicit_sha}" >&2; exit 1; }

rows="$(jq -r '.rows | length' "${policy}")"
tools="$(jq -r '[.rows[].tool] | unique | length' "${policy}")"
echo "PASS: route-policy contract checks passed (${rows} rows across ${tools} tools)"
