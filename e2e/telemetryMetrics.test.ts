// Unit tests for Prometheus text exposition 0.0.4 parsing and `/metrics`
// live-series assertions (eshu-hq/eshu-agent-kit#229).
import { describe, expect, it } from "vitest";

import {
  assertPrometheusExposition,
  ESHU_EXPECTED_METRIC_PREFIXES,
  matchesMetricFamily,
  parsePrometheusTextExposition,
} from "./telemetryMetrics.ts";

const sampleApiMetrics = [
  "# HELP eshu_api_http_requests_total Total HTTP requests handled by eshu-api.",
  "# TYPE eshu_api_http_requests_total counter",
  'eshu_api_http_requests_total{method="GET",route="/api/v0/repositories",service_name="eshu-api",service_namespace="eshu",status="200"} 14',
  "# HELP eshu_api_http_request_duration_seconds HTTP request latency.",
  "# TYPE eshu_api_http_request_duration_seconds histogram",
  'eshu_api_http_request_duration_seconds_bucket{le="0.1",service_name="eshu-api",service_namespace="eshu"} 12',
  'eshu_api_http_request_duration_seconds_bucket{le="+Inf",service_name="eshu-api",service_namespace="eshu"} 14',
  'eshu_api_http_request_duration_seconds_sum{service_name="eshu-api",service_namespace="eshu"} 0.42',
  'eshu_api_http_request_duration_seconds_count{service_name="eshu-api",service_namespace="eshu"} 14',
].join("\n");

describe("parsePrometheusTextExposition", () => {
  it("parses counters, histograms, escaped labels, special floats, and optional timestamps", () => {
    const payload = [
      "# HELP eshu_api_requests_total Request counter",
      "# TYPE eshu_api_requests_total counter",
      'eshu_api_requests_total{route="/a,b",note="say \\"hi\\"\\\\\\nend",trailing="ok",} 42 1735500000000',
      'eshu_api_latency_bucket{le="+Inf"} +Inf',
      "eshu_api_ratio{} NaN",
      "# EOF",
    ].join("\n");

    const parsed = parsePrometheusTextExposition(payload);
    expect(parsed.malformedLines).toEqual([]);
    expect(parsed.samples).toHaveLength(3);
    expect(parsed.samples[0]).toMatchObject({
      name: "eshu_api_requests_total",
      labels: {
        route: "/a,b",
        note: 'say "hi"\\\nend',
        trailing: "ok",
      },
      value: 42,
      timestamp: 1735500000000,
    });
    expect(parsed.samples[1]!.value).toBe(Number.POSITIVE_INFINITY);
    expect(Number.isNaN(parsed.samples[2]!.value)).toBe(true);
    expect(parsed.families.get("eshu_api_requests_total")).toMatchObject({
      type: "counter",
      help: "Request counter",
      sampleCount: 1,
    });
  });

  it("flags malformed lines such as HTML error pages, JSON bodies, bad escapes, or duplicate labels", () => {
    expect(
      parsePrometheusTextExposition("<html><body><h1>502</h1></body></html>").malformedLines.length,
    ).toBeGreaterThan(0);
    expect(
      parsePrometheusTextExposition('{"error":"metrics disabled"}').malformedLines.length,
    ).toBeGreaterThan(0);
    expect(
      parsePrometheusTextExposition('eshu_api_x{a="1",a="2"} 1').malformedLines[0]!.reason,
    ).toContain("duplicate label");
    expect(
      parsePrometheusTextExposition("# TYPE eshu_api_x bogus_type\neshu_api_x 1").malformedLines[0]!
        .reason,
    ).toContain("unknown metric type");
  });

  it("matches metric families across histogram/summary/counter exposition suffixes", () => {
    expect(
      matchesMetricFamily(
        "eshu_api_http_request_duration_seconds_bucket",
        "eshu_api_http_request_duration_seconds",
      ),
    ).toBe(true);
    expect(
      matchesMetricFamily(
        "eshu_api_http_request_duration_seconds_sum",
        "eshu_api_http_request_duration_seconds",
      ),
    ).toBe(true);
    expect(
      matchesMetricFamily(
        "eshu_api_http_request_duration_seconds_count",
        "eshu_api_http_request_duration_seconds",
      ),
    ).toBe(true);
    expect(matchesMetricFamily("eshu_api_http_requests_total", "eshu_api_http_requests")).toBe(
      true,
    );
    expect(matchesMetricFamily("eshu_api_other_total", "eshu_api_http_requests")).toBe(false);
  });
});

describe("assertPrometheusExposition", () => {
  it("pins the five expected Eshu metric prefixes", () => {
    expect([...ESHU_EXPECTED_METRIC_PREFIXES]).toEqual([
      "eshu_api_",
      "eshu_dp_mcp_",
      "workflow_",
      "eshu_dp_component_extension_",
      "eshu_dp_",
    ]);
  });

  it("accepts valid exposition matching prefixes, families, and required labels", () => {
    const summary = assertPrometheusExposition("eshu-api", sampleApiMetrics, {
      requiredPrefixes: ["eshu_api_"],
      requiredMetricFamilies: [
        "eshu_api_http_requests_total",
        "eshu_api_http_request_duration_seconds",
      ],
      requiredLabels: { service_namespace: "eshu" },
    });
    expect(summary.service).toBe("eshu-api");
    expect(summary.sampleCount).toBe(5);
    expect(summary.matchedPrefixes).toEqual({ eshu_api_: 5 });
    expect(summary.matchedFamilies).toEqual({
      eshu_api_http_requests_total: 1,
      eshu_api_http_request_duration_seconds: 4,
    });
  });

  it("rejects empty scrapes and comment-only payloads with zero live samples", () => {
    expect(() =>
      assertPrometheusExposition("eshu-api", "   \n", { requiredPrefixes: ["eshu_api_"] }),
    ).toThrow(/body is empty/);

    const commentsOnly = [
      "# HELP eshu_api_http_requests_total Declared but no series emitted",
      "# TYPE eshu_api_http_requests_total counter",
    ].join("\n");
    expect(() =>
      assertPrometheusExposition("eshu-api", commentsOnly, { requiredPrefixes: ["eshu_api_"] }),
    ).toThrow(/zero live samples/);
  });

  it("rejects missing prefixes, missing families, missing service_namespace labels, and vacuous config", () => {
    expect(() =>
      assertPrometheusExposition("eshu-mcp", sampleApiMetrics, {
        requiredPrefixes: ["eshu_dp_mcp_"],
      }),
    ).toThrow(/missing live series for prefix "eshu_dp_mcp_"/);

    expect(() =>
      assertPrometheusExposition("eshu-api", sampleApiMetrics, {
        requiredMetricFamilies: ["eshu_api_nonexistent_total"],
      }),
    ).toThrow(/missing live series for metric family "eshu_api_nonexistent_total"/);

    const missingNamespace = 'eshu_api_http_requests_total{service_name="eshu-api"} 1\n';
    expect(() =>
      assertPrometheusExposition("eshu-api", missingNamespace, {
        requiredPrefixes: ["eshu_api_"],
        requiredLabels: { service_namespace: "eshu" },
      }),
    ).toThrow(/missing label service_namespace="eshu"/);

    expect(() => assertPrometheusExposition("eshu-api", sampleApiMetrics, {})).toThrow(
      /misconfigured/,
    );
  });
});
