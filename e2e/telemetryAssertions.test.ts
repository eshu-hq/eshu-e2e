// Local HTTP server and end-to-end orchestration tests for OTEL telemetry
// assertions (eshu-hq/eshu-agent-kit#229): `/metrics` scrapes across services,
// W3C `traceparent` injection/echo/log propagation, canonical JSON logs +
// secret-leak checks, and `verifyStackTelemetry`.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  assertAllServiceMetrics,
  assertTracePropagatedAcrossServiceLogs,
  buildDefaultServiceMetricsTargets,
  createTraceparent,
  fetchWithTraceparent,
  generateSpanId,
  generateTraceId,
  injectTraceparentHeader,
  parseTraceparent,
  scrapeAndAssertServiceMetrics,
  verifyHttpTracePropagation,
  verifyStackTelemetry,
} from "./telemetryAssertions.ts";

interface LocalServerHandle {
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
}

const activeServers: LocalServerHandle[] = [];

async function startLocalServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<LocalServerHandle> {
  const server: Server = createServer(handler);
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("failed to resolve ephemeral TCP port");
  }
  const handle: LocalServerHandle = {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
      }),
  };
  activeServers.push(handle);
  return handle;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    await activeServers.pop()!.close();
  }
});

function makeCanonicalLog(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    timestamp: "2026-12-29T19:15:00.123456Z",
    severity_text: "INFO",
    severity_number: 9,
    service_name: "eshu-api",
    service_namespace: "eshu",
    component: "api",
    runtime_role: "api",
    trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
    span_id: "00f067aa0ba902b7",
    message: "request handled",
    ...overrides,
  };
}

const metricsFixtures: Record<string, string> = {
  "/api/metrics": [
    "# HELP eshu_api_http_requests_total Total HTTP requests.",
    "# TYPE eshu_api_http_requests_total counter",
    'eshu_api_http_requests_total{method="GET",service_name="eshu-api",service_namespace="eshu",status="200"} 14',
  ].join("\n"),
  "/mcp/metrics": [
    "# HELP eshu_dp_mcp_tool_calls_total Total MCP tool calls.",
    "# TYPE eshu_dp_mcp_tool_calls_total counter",
    'eshu_dp_mcp_tool_calls_total{service_name="eshu-mcp",service_namespace="eshu",tool="list_indexed_repositories"} 3',
  ].join("\n"),
  "/workflow/metrics": [
    "# HELP workflow_runs_total Total workflow runs.",
    "# TYPE workflow_runs_total counter",
    'workflow_runs_total{service_name="eshu-workflow",service_namespace="eshu",status="completed"} 2',
  ].join("\n"),
  "/ext/metrics": [
    "# HELP eshu_dp_component_extension_invocations_total Total extension host invocations.",
    "# TYPE eshu_dp_component_extension_invocations_total counter",
    'eshu_dp_component_extension_invocations_total{extension="git",service_name="eshu-extension-host",service_namespace="eshu"} 5',
  ].join("\n"),
  "/dp/metrics": [
    "# HELP eshu_dp_facts_emitted_total Total facts emitted.",
    "# TYPE eshu_dp_facts_emitted_total counter",
    'eshu_dp_facts_emitted_total{service_name="eshu-ingester",service_namespace="eshu"} 99',
  ].join("\n"),
};

describe("local HTTP /metrics scraping across Eshu services", () => {
  it("verifies all expected prefixes across eshu-api, eshu-mcp, eshu-workflow, eshu-extension-host, and data-plane", async () => {
    const seenTraceparents: string[] = [];
    const server = await startLocalServer((req, res) => {
      if (typeof req.headers.traceparent === "string") {
        seenTraceparents.push(req.headers.traceparent);
      }
      const body = metricsFixtures[req.url ?? ""];
      if (!body) {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
        return;
      }
      res.writeHead(200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" });
      res.end(body);
    });

    const targets = buildDefaultServiceMetricsTargets({
      apiMetricsUrl: `${server.baseUrl}/api/metrics`,
      mcpMetricsUrl: `${server.baseUrl}/mcp/metrics`,
      workflowMetricsUrl: `${server.baseUrl}/workflow/metrics`,
      extensionHostMetricsUrl: `${server.baseUrl}/ext/metrics`,
      dataPlaneServices: [{ service: "eshu-ingester", metricsUrl: `${server.baseUrl}/dp/metrics` }],
    });

    const trace = createTraceparent();
    const summaries = await assertAllServiceMetrics(targets, { trace });
    expect(summaries.map((s) => s.service)).toEqual([
      "eshu-api",
      "eshu-mcp",
      "eshu-workflow",
      "eshu-extension-host",
      "eshu-ingester",
    ]);
    expect(seenTraceparents).toEqual(Array(5).fill(trace.traceparent));
  });

  it("fails closed on non-200 status, HTML/JSON content-type, empty targets, and aggregates multi-service failures", async () => {
    const server = await startLocalServer((req, res) => {
      if (req.url === "/500") {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("internal error");
        return;
      }
      if (req.url === "/json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"status":"ok"}');
        return;
      }
      res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
      res.end("");
    });

    await expect(assertAllServiceMetrics([])).rejects.toThrow(/at least one service target/);
    await expect(
      scrapeAndAssertServiceMetrics({
        service: "eshu-api",
        metricsUrl: `${server.baseUrl}/500`,
        requiredPrefixes: ["eshu_api_"],
      }),
    ).rejects.toThrow(/expected HTTP 200, got 500/);
    await expect(
      scrapeAndAssertServiceMetrics({
        service: "eshu-api",
        metricsUrl: `${server.baseUrl}/json`,
        requiredPrefixes: ["eshu_api_"],
      }),
    ).rejects.toThrow(/unexpected Content-Type "application\/json"/);
    await expect(
      assertAllServiceMetrics([
        {
          service: "eshu-api",
          metricsUrl: `${server.baseUrl}/500`,
          requiredPrefixes: ["eshu_api_"],
        },
        {
          service: "eshu-workflow",
          metricsUrl: `${server.baseUrl}/empty`,
          requiredPrefixes: ["workflow_"],
        },
      ]),
    ).rejects.toThrow(/eshu-api.*expected HTTP 200, got 500.*eshu-workflow.*body is empty/);
  });
});

describe("W3C traceparent generation, parsing, injection, and propagation", () => {
  it("generates sampled 00-<32-hex>-<16-hex>-01 traceparent, retries zero entropy, and rejects invalid headers", () => {
    const ctx = createTraceparent();
    expect(ctx.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(parseTraceparent(ctx.traceparent)).toEqual(ctx);

    let calls = 0;
    const id = generateTraceId((size) => {
      calls += 1;
      const buf = new Uint8Array(size);
      if (calls > 1) {
        buf[size - 1] = 0xab;
      }
      return buf;
    });
    expect(calls).toBe(2);
    expect(id).toBe(`${"0".repeat(30)}ab`);

    const original = { "x-custom": "keep" };
    const injected = injectTraceparentHeader(original, ctx);
    expect(injected.get("traceparent")).toBe(ctx.traceparent);
    expect("traceparent" in original).toBe(false);

    for (const bad of [
      "",
      "00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01",
      "ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      `00-${"0".repeat(32)}-00f067aa0ba902b7-01`,
      `00-4bf92f3577b34da6a3ce929d0e0e4736-${"0".repeat(16)}-01`,
    ]) {
      expect(() => parseTraceparent(bad)).toThrow(/invalid W3C traceparent/);
    }
  });

  it("proves end-to-end trace_id propagation across local HTTP server and downstream logs", async () => {
    const apiLogs: string[] = [];
    const mcpLogs: string[] = [];
    const workflowLogs: string[] = [];

    const server = await startLocalServer((req, res) => {
      const incoming = parseTraceparent(String(req.headers.traceparent ?? ""));
      const apiSpan = generateSpanId();
      const mcpSpan = generateSpanId();
      const workflowSpan = generateSpanId();

      apiLogs.push(
        `eshu-api-1  | ${JSON.stringify(
          makeCanonicalLog({
            service_name: "eshu-api",
            component: "api",
            runtime_role: "api",
            trace_id: incoming.traceId,
            span_id: apiSpan,
          }),
        )}`,
      );
      mcpLogs.push(
        `eshu-mcp-1  | ${JSON.stringify(
          makeCanonicalLog({
            service_name: "eshu-mcp",
            component: "mcp",
            runtime_role: "mcp",
            trace_id: incoming.traceId,
            span_id: mcpSpan,
          }),
        )}`,
      );
      workflowLogs.push(
        `eshu-workflow-1  | ${JSON.stringify(
          makeCanonicalLog({
            service_name: "eshu-workflow",
            component: "workflow",
            runtime_role: "worker",
            trace_id: incoming.traceId,
            span_id: workflowSpan,
          }),
        )}`,
      );

      res.writeHead(200, {
        "content-type": "application/json",
        traceparent: `00-${incoming.traceId}-${apiSpan}-01`,
      });
      res.end('{"ok":true}');
    });

    const summary = await verifyHttpTracePropagation({
      url: `${server.baseUrl}/api/v0/health`,
      expectedStatus: 200,
      expectResponseTraceparent: true,
      requireChildSpan: true,
      requireDistinctSpanIds: true,
      collectServiceLogs: async () => [
        { service: "eshu-api", logs: apiLogs.join("\n"), expectedServiceName: "eshu-api" },
        { service: "eshu-mcp", logs: mcpLogs.join("\n"), expectedServiceName: "eshu-mcp" },
        {
          service: "eshu-workflow",
          logs: workflowLogs.join("\n"),
          expectedServiceName: "eshu-workflow",
        },
      ],
    });

    expect(summary.serviceMatches["eshu-api"]!.count).toBe(1);
    expect(summary.serviceMatches["eshu-mcp"]!.count).toBe(1);
    expect(summary.serviceMatches["eshu-workflow"]!.count).toBe(1);
  });

  it("fails closed on dropped trace_id, echoed parent span, colliding spans, or mismatched response traceparent", async () => {
    const trace = createTraceparent();
    const sharedSpan = generateSpanId();
    const apiLog = JSON.stringify(
      makeCanonicalLog({ service_name: "eshu-api", trace_id: trace.traceId, span_id: sharedSpan }),
    );
    const droppedLog = JSON.stringify(
      makeCanonicalLog({
        service_name: "eshu-mcp",
        trace_id: generateTraceId(),
        span_id: generateSpanId(),
      }),
    );

    expect(() =>
      assertTracePropagatedAcrossServiceLogs(trace, [
        { service: "eshu-api", logs: apiLog },
        { service: "eshu-mcp", logs: droppedLog },
      ]),
    ).toThrow(new RegExp(`eshu-mcp: injected trace_id ${trace.traceId} not found`));

    const echoedParentLog = JSON.stringify(
      makeCanonicalLog({ service_name: "eshu-api", trace_id: trace.traceId, span_id: trace.parentId }),
    );
    expect(() =>
      assertTracePropagatedAcrossServiceLogs(
        trace,
        [{ service: "eshu-api", logs: echoedParentLog }],
        { requireChildSpan: true },
      ),
    ).toThrow(/echoed parent span/);

    const collidingLog = JSON.stringify(
      makeCanonicalLog({ service_name: "eshu-mcp", trace_id: trace.traceId, span_id: sharedSpan }),
    );
    expect(() =>
      assertTracePropagatedAcrossServiceLogs(
        trace,
        [
          { service: "eshu-api", logs: apiLog },
          { service: "eshu-mcp", logs: collidingLog },
        ],
        { requireDistinctSpanIds: true },
      ),
    ).toThrow(/collided with eshu-api/);

    const mismatchServer = await startLocalServer((req, res) => {
      const different = createTraceparent();
      res.writeHead(200, {
        traceparent: different.traceparent,
        "x-received": String(req.headers.traceparent ?? ""),
      });
      res.end("ok");
    });
    const direct = await fetchWithTraceparent(`${mismatchServer.baseUrl}/ping`);
    expect(direct.response.headers.get("x-received")).toBe(direct.trace.traceparent);
    await expect(
      verifyHttpTracePropagation({
        url: `${mismatchServer.baseUrl}/ping`,
        expectResponseTraceparent: true,
        collectServiceLogs: async () => [],
      }),
    ).rejects.toThrow(/did not match injected trace_id/);
  });
});

describe("verifyStackTelemetry orchestrator", () => {
  it("runs all three verification pillars against local mock services and writes a report", async () => {
    const logsByService: Record<string, string[]> = { "eshu-api": [], "eshu-mcp": [] };
    const server = await startLocalServer((req, res) => {
      if (req.url === "/api/metrics" || req.url === "/mcp/metrics") {
        res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
        res.end(metricsFixtures[req.url]!);
        return;
      }
      if (req.url === "/api/v0/ping") {
        const incoming = parseTraceparent(String(req.headers.traceparent ?? ""));
        const apiSpan = generateSpanId();
        const mcpSpan = generateSpanId();
        logsByService["eshu-api"]!.push(
          JSON.stringify(
            makeCanonicalLog({
              service_name: "eshu-api",
              trace_id: incoming.traceId,
              span_id: apiSpan,
            }),
          ),
        );
        logsByService["eshu-mcp"]!.push(
          JSON.stringify(
            makeCanonicalLog({
              service_name: "eshu-mcp",
              component: "mcp",
              runtime_role: "mcp",
              trace_id: incoming.traceId,
              span_id: mcpSpan,
            }),
          ),
        );
        res.writeHead(200, {
          "content-type": "application/json",
          traceparent: `00-${incoming.traceId}-${apiSpan}-01`,
        });
        res.end('{"ok":true}');
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });

    const tempDir = await mkdtemp(join(tmpdir(), "eshu-telemetry-test-"));
    const reportPath = join(tempDir, "telemetry-report.json");
    try {
      const result = await verifyStackTelemetry({
        metricsTargets: buildDefaultServiceMetricsTargets({
          apiMetricsUrl: `${server.baseUrl}/api/metrics`,
          mcpMetricsUrl: `${server.baseUrl}/mcp/metrics`,
        }),
        tracePropagation: {
          url: `${server.baseUrl}/api/v0/ping`,
          expectedStatus: 200,
          expectResponseTraceparent: true,
          requireChildSpan: true,
          requireDistinctSpanIds: true,
          collectServiceLogs: async () => [
            {
              service: "eshu-api",
              logs: logsByService["eshu-api"]!.join("\n"),
              expectedServiceName: "eshu-api",
            },
            {
              service: "eshu-mcp",
              logs: logsByService["eshu-mcp"]!.join("\n"),
              expectedServiceName: "eshu-mcp",
            },
          ],
        },
        canonicalLogChecks: [
          {
            service: "eshu-api",
            logs: JSON.stringify(makeCanonicalLog({ service_name: "eshu-api" })),
            expectedServiceName: "eshu-api",
          },
        ],
        reportPath,
      });

      expect(result.passed).toBe(true);
      expect(result.steps.map((s) => ({ id: s.id, status: s.status }))).toEqual([
        { id: "telemetry_metrics_exposition", status: "pass" },
        { id: "telemetry_w3c_traceparent_propagation", status: "pass" },
        { id: "telemetry_canonical_json_logs", status: "pass" },
      ]);
      const savedReport = JSON.parse(await readFile(reportPath, "utf8")) as {
        passed: boolean;
        results: { id: string; status: string }[];
      };
      expect(savedReport.passed).toBe(true);
      expect(savedReport.results).toHaveLength(3);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("fails closed on metrics error, trace propagation error, and plain-text/secret-leak logs", async () => {
    const server = await startLocalServer((_req, res) => {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("unavailable");
    });

    const result = await verifyStackTelemetry({
      metricsTargets: buildDefaultServiceMetricsTargets({
        apiMetricsUrl: `${server.baseUrl}/metrics`,
      }),
      tracePropagation: {
        url: `${server.baseUrl}/ping`,
        expectedStatus: 200,
        collectServiceLogs: async () => [],
      },
      canonicalLogChecks: [
        {
          service: "eshu-api",
          logs: "2026/12/29 19:15:00 INFO plain text fallback",
        },
      ],
    });

    expect(result.passed).toBe(false);
    expect(result.steps.every((s) => s.status === "fail")).toBe(true);
  });

  it("omits telemetry_canonical_json_logs when canonicalLogChecks is not provided", async () => {
    const apiLogs: string[] = [];
    const server = await startLocalServer((req, res) => {
      if (req.url === "/metrics") {
        res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
        res.end(
          '# TYPE eshu_api_requests_total counter\neshu_api_requests_total{service_namespace="eshu"} 1\n',
        );
        return;
      }
      const incoming = parseTraceparent(String(req.headers.traceparent ?? ""));
      const apiSpan = generateSpanId();
      apiLogs.push(
        JSON.stringify(
          makeCanonicalLog({
            service_name: "eshu-api",
            trace_id: incoming.traceId,
            span_id: apiSpan,
          }),
        ),
      );
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });

    const result = await verifyStackTelemetry({
      metricsTargets: buildDefaultServiceMetricsTargets({
        apiMetricsUrl: `${server.baseUrl}/metrics`,
      }),
      tracePropagation: {
        url: `${server.baseUrl}/ping`,
        expectedStatus: 200,
        requireChildSpan: true,
        collectServiceLogs: async () => [
          {
            service: "eshu-api",
            logs: apiLogs.join("\n"),
            expectedServiceName: "eshu-api",
          },
        ],
      },
    });

    expect(result.passed).toBe(true);
    expect(result.steps.map((s) => s.id)).toEqual([
      "telemetry_metrics_exposition",
      "telemetry_w3c_traceparent_propagation",
    ]);
  });
});
