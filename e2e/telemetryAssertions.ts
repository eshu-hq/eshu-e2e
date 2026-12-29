// telemetryAssertions.ts — reusable OTEL observability verification entry
// point and orchestrator for Eshu E2E suites (eshu-hq/eshu-agent-kit#229).
//
// Composes three fail-closed verification pillars without mutating
// `testdata/golden/auth-mcp-e2e-baseline.json`:
//   1. Prometheus `/metrics` (text exposition 0.0.4) live-series checks
//      (telemetryMetrics.ts).
//   2. W3C `traceparent` generation, HTTP injection, and cross-service log
//      propagation checks (telemetryTraceparent.ts).
//   3. Canonical Eshu JSON log schema + secret-leak assertions
//      (telemetryLogs.ts).
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type { SecretProbe } from "./authE2ELeakage.ts";
import { recordAuthE2EStep, type StepResult } from "./authE2EStepRecorder.ts";
import {
  assertCanonicalJsonLogs,
  type CanonicalLogAssertionSummary,
  type TraceContextRequirement,
} from "./telemetryLogs.ts";
import {
  assertAllServiceMetrics,
  type MetricsAssertionSummary,
  type ServiceMetricsTarget,
} from "./telemetryMetrics.ts";
import {
  verifyHttpTracePropagation,
  type HttpTracePropagationOptions,
  type TracePropagationSummary,
} from "./telemetryTraceparent.ts";

export * from "./telemetryLogs.ts";
export * from "./telemetryMetrics.ts";
export * from "./telemetryTraceparent.ts";

export interface StackTelemetryVerificationConfig {
  readonly metricsTargets: readonly ServiceMetricsTarget[];
  readonly tracePropagation: HttpTracePropagationOptions;
  readonly canonicalLogChecks?: readonly {
    readonly service: string;
    readonly logs: string;
    readonly expectedServiceName?: string;
    readonly expectedComponent?: string;
    readonly expectedRuntimeRole?: string;
    readonly traceContextMode?: TraceContextRequirement;
    readonly stripComposePrefix?: boolean;
    readonly stripBootstrapBanner?: boolean;
  }[];
  readonly secretProbes?: readonly SecretProbe[];
  readonly fetchFn?: typeof fetch;
  readonly reportPath?: string;
}

export interface StackTelemetryVerificationResult {
  readonly passed: boolean;
  readonly steps: readonly StepResult[];
  readonly metricsSummaries: readonly MetricsAssertionSummary[];
  readonly traceSummary?: TracePropagationSummary;
  readonly logSummaries: readonly CanonicalLogAssertionSummary[];
}

// verifyStackTelemetry runs the metrics and trace OTEL E2E verification
// pillars, plus the canonical-log pillar when canonicalLogChecks is provided,
// recording per-pillar step results using the repo's shared StepResult shape.
export async function verifyStackTelemetry(
  config: StackTelemetryVerificationConfig,
): Promise<StackTelemetryVerificationResult> {
  const results: StepResult[] = [];
  const step = (id: string, fn: () => Promise<string>): Promise<void> =>
    recordAuthE2EStep(results, id, fn);

  let metricsSummaries: MetricsAssertionSummary[] = [];
  let traceSummary: TracePropagationSummary | undefined;
  const logSummaries: CanonicalLogAssertionSummary[] = [];

  await step("telemetry_metrics_exposition", async () => {
    metricsSummaries = await assertAllServiceMetrics(config.metricsTargets, {
      fetchFn: config.fetchFn,
    });
    const totalSamples = metricsSummaries.reduce((acc, s) => acc + s.sampleCount, 0);
    return `verified ${metricsSummaries.length} service /metrics endpoints (${totalSamples} total live samples)`;
  });

  await step("telemetry_w3c_traceparent_propagation", async () => {
    traceSummary = await verifyHttpTracePropagation({
      ...config.tracePropagation,
      fetchFn: config.tracePropagation.fetchFn ?? config.fetchFn,
      secretProbes: config.tracePropagation.secretProbes ?? config.secretProbes,
    });
    const services = Object.keys(traceSummary.serviceMatches);
    return `propagated trace_id=${traceSummary.traceId} across ${services.length} service(s): ${services.join(", ")}`;
  });

  if (config.canonicalLogChecks && config.canonicalLogChecks.length > 0) {
    await step("telemetry_canonical_json_logs", async () => {
      for (const check of config.canonicalLogChecks!) {
        logSummaries.push(
          assertCanonicalJsonLogs(check.logs, {
            service: check.service,
            expectedServiceName: check.expectedServiceName,
            expectedComponent: check.expectedComponent,
            expectedRuntimeRole: check.expectedRuntimeRole,
            traceContextMode: check.traceContextMode ?? "all",
            stripComposePrefix: check.stripComposePrefix,
            stripBootstrapBanner: check.stripBootstrapBanner,
            secretProbes: config.secretProbes,
          }),
        );
      }
      const totalRecords = logSummaries.reduce((acc, s) => acc + s.recordCount, 0);
      return `validated ${totalRecords} canonical JSON log record(s) across ${logSummaries.length} service(s)`;
    });
  }

  const passed = results.every((r) => r.status === "pass");
  if (config.reportPath) {
    const outPath = resolve(config.reportPath);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, JSON.stringify({ passed, results }, null, 2), "utf8");
  }

  return {
    passed,
    steps: results,
    metricsSummaries,
    ...(traceSummary ? { traceSummary } : {}),
    logSummaries,
  };
}
