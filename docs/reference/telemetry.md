# E2E Telemetry Verification Reference

`e2e/telemetryAssertions.ts` (re-exporting `e2e/prometheusExposition.ts`,
`e2e/telemetryMetrics.ts`, `e2e/telemetryTraceparent.ts`, and
`e2e/telemetryLogs.ts`) provides fail-closed OpenTelemetry (OTEL) verification
primitives for Eshu end-to-end suites, with unit and local-HTTP coverage in
`e2e/telemetryAssertions.test.ts`, `e2e/telemetryMetrics.test.ts`, and
`e2e/telemetryLogs.test.ts`.

The module is designed to run standalone against a live Compose stack or compose
directly into E2E runners via `recordAuthE2EStep` without altering the pinned
`testdata/golden/auth-mcp-e2e-baseline.json` step manifest.

## 1. Service `/metrics` Exposition Assertions

`parsePrometheusTextExposition`, `assertPrometheusExposition`,
`scrapeAndAssertServiceMetrics`, and `assertAllServiceMetrics` scrape service
`/metrics` endpoints and parse **Prometheus text exposition 0.0.4** strictly.

### Expected Service Metric Prefixes

`buildDefaultServiceMetricsTargets` maps each service to its required live
metric prefix and constant resource label (`service_namespace="eshu"` by default):

| Service | Required Metric Prefix | Notes |
| --- | --- | --- |
| `eshu-api` | `eshu_api_` | HTTP API request counters, latency histograms, and API surface series. |
| `eshu-mcp` | `eshu_dp_mcp_` | MCP HTTP transport, tool dispatch, and auth edge series. |
| `eshu-workflow` | `workflow_` | Workflow execution, step, and runtime series. |
| `eshu-extension-host` | `eshu_dp_component_extension_` | Component extension host invocation and lifecycle series. |
| Data-plane workers (`eshu-ingester`, `eshu-reducer`, etc.) | `eshu_dp_` | Collector, queue, projection, and reducer data-plane series. |

### Fail-Closed Rules

Every `/metrics` assertion rejects:

- Non-`200` HTTP status codes or network errors.
- Unexpected `Content-Type` headers (for example `text/html` or `application/json`).
- Empty bodies or comment-only payloads (`# HELP` / `# TYPE` headers with zero live sample lines).
- Malformed non-Prometheus lines (HTML error pages, JSON payloads, invalid escapes, duplicate labels, or unknown metric types).
- Missing live series for any required prefix or `requiredMetricFamilies` entry (accounting for `_bucket`, `_sum`, `_count`, `_created`, `_total`, and `_info` exposition suffixes).
- Matched series missing `requiredLabels` (such as `service_namespace="eshu"`).
- Empty target lists or empty prefix/family requirements (preventing vacuous passes).

## 2. W3C `traceparent` End-to-End Propagation

`createTraceparent`, `parseTraceparent`, `injectTraceparentHeader`,
`fetchWithTraceparent`, `assertTracePropagatedAcrossServiceLogs`, and
`verifyHttpTracePropagation` verify distributed trace propagation using the W3C
Trace Context header format:

```text
traceparent: 00-<32-lowercase-hex-trace-id>-<16-lowercase-hex-parent-id>-01
```

### Verification Flow

1. **Generate & inject**: `createTraceparent()` generates cryptographically random,
   non-zero 16-byte `trace_id` and 8-byte `parent_id` values with sampled flag
   `01` (rejecting all-zero IDs, uppercase hex, wrong lengths, and version `ff`).
2. **HTTP request**: `verifyHttpTracePropagation()` sends the request with the
   injected `traceparent` header, validates the expected HTTP status, and
   optionally verifies that a response `traceparent` header echoes the same
   `trace_id`.
3. **Downstream log correlation**: `assertTracePropagatedAcrossServiceLogs()`
   scans each downstream service's structured logs (stripping Docker Compose
   `<service>-1  | ` prefixes when present) and proves:
   - The exact injected `trace_id` appears in at least one canonical JSON log
     record for **every** listed service.
   - Each matched record carries a valid non-zero 16-hex `span_id` and satisfies
     the canonical Eshu JSON log schema.
   - When `requireChildSpan: true` is set, no service simply echoed the caller's
     `parent_id` as its own `span_id`.
   - When `requireDistinctSpanIds: true` is set, distinct services do not collide
     on identical `span_id`s across hops.

## 3. Canonical Eshu JSON Log Schema & Secret-Leak Validation

`parseEshuLogStream`, `validateCanonicalLogRecord`, and `assertCanonicalJsonLogs`
enforce Eshu's unified telemetry logger contract across container and service
log streams.

### Required Canonical Fields

| Field | Contract |
| --- | --- |
| `timestamp` | Non-empty RFC 3339 timestamp string. |
| `severity_text` | One of `TRACE`, `DEBUG`, `INFO`, `WARN`, `ERROR`, `FATAL`. |
| `service_name` | Non-empty string (optionally matched against `expectedServiceName`). |
| `service_namespace` | Must equal `"eshu"` strictly. |
| `component` | Non-empty string (optionally matched against `expectedComponent`). |
| `runtime_role` | Non-empty string (optionally matched against `expectedRuntimeRole`). |
| `trace_id` | Valid non-zero 32-character lowercase hex W3C trace ID. |
| `span_id` | Valid non-zero 16-character lowercase hex W3C span ID. |

`traceContextMode` controls how `trace_id` and `span_id` are enforced across a
multi-line stream:

- `"all"` (default): every record must carry valid `trace_id` and `span_id`.
- `"at_least_one"`: suitable for full container logs that include untraceable
  startup lines; requires at least one traced record and still rejects any
  unpaired `trace_id` without `span_id` (or vice versa).
- `"optional"`: validates format and pairing whenever either field is present.

### Rejected Regressions

- **Empty log streams**: always fail closed.
- **Plain-text `slog.Default()` and `slog.NewTextHandler` lines**: rejected with
  line number and classification (`slog_default_plaintext`, `slog_text_handler`,
  or `non_json`).
- **Legacy `slog.JSONHandler` keys**: JSON records carrying unrenamed `time`,
  `level`, or `msg` keys are rejected.
- **Secret and token leaks**: checked against both caller-supplied `SecretProbe`
  values (via `authE2ELeakage.ts`, rejecting blank probes up front) and built-in
  patterns (raw JWTs, unredacted `Bearer` tokens, `eshu_pat_`/`eshu_tok_`/
  `eshu_sk_`/`eshu_api_key_`/`eshu_apikey_`/`eshu_key_` tokens, GitHub tokens, AWS access keys, PEM private
  keys, and unredacted sensitive fields such as `password`, `client_secret`,
  `access_token`, or `api_key`). Sanctioned redacted placeholders (`[REDACTED]`,
  `***`) and `sha256:<hex>` hashes are accepted. Error messages never echo raw
  secret values.
- **Sanctioned startup banner**: if scanning `eshu` startup logs that include
  the one-time bootstrap credential banner, opt in with
  `stripBootstrapBanner: true` to strip the complete banner block before schema
  and leak checks (truncated banners fail closed unchanged).

## 4. Composing `verifyStackTelemetry`

`verifyStackTelemetry` runs the metrics and trace pillars, plus the
canonical-log pillar when `canonicalLogChecks` is provided, and returns
`StepResult` entries matching `authE2EStepRecorder.ts` (optionally writing a
JSON report):

```ts
import {
  buildDefaultServiceMetricsTargets,
  verifyStackTelemetry,
} from "./e2e/telemetryAssertions.ts";

const result = await verifyStackTelemetry({
  metricsTargets: buildDefaultServiceMetricsTargets({
    apiMetricsUrl: "http://127.0.0.1:28080/metrics",
    mcpMetricsUrl: "http://127.0.0.1:29081/metrics",
    workflowMetricsUrl: "http://127.0.0.1:29082/metrics",
    extensionHostMetricsUrl: "http://127.0.0.1:29083/metrics",
  }),
  tracePropagation: {
    url: "http://127.0.0.1:28080/api/v0/health",
    expectedStatus: 200,
    requireChildSpan: true,
    collectServiceLogs: async () => [
      { service: "eshu-api", logs: apiLogs, expectedServiceName: "eshu-api" },
      { service: "eshu-mcp", logs: mcpLogs, expectedServiceName: "eshu-mcp" },
    ],
  },
  canonicalLogChecks: [
    {
      service: "eshu-api",
      logs: apiLogs,
      expectedServiceName: "eshu-api",
      traceContextMode: "at_least_one",
      stripBootstrapBanner: true,
    },
  ],
});
```

## 5. Running the Unit Tests

The Vitest suites in `e2e/telemetryAssertions.test.ts` (ephemeral `node:http`
mock servers and end-to-end `verifyStackTelemetry`), `e2e/telemetryMetrics.test.ts`
(Prometheus 0.0.4 parser and metrics assertions), and `e2e/telemetryLogs.test.ts`
(canonical JSON schema and secret-leak assertions) run with no Docker stack
required:

```sh
npm run typecheck
npm test
```

GitHub Actions executes these checks alongside golden contract verification on every pull request.
