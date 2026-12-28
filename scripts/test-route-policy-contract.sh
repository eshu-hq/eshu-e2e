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
# well-formed row fields (authMcpE2ECatalogSweep.ts loadSweepPolicy).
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
    (.accept | type == "array" and length > 0)
  ))
' "${policy}" >/dev/null || { echo "FAIL: route-policy contract shape is invalid" >&2; exit 1; }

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

rows="$(jq -r '.rows | length' "${policy}")"
tools="$(jq -r '[.rows[].tool] | unique | length' "${policy}")"
echo "PASS: route-policy contract checks passed (${rows} rows across ${tools} tools)"
