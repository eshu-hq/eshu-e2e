// telemetryMetrics.ts — `/metrics` scraping and live-series assertions across
// Eshu services (eshu-hq/eshu-agent-kit#229).
import {
  matchesMetricFamily,
  parsePrometheusTextExposition,
  type PrometheusSample,
} from "./prometheusExposition.ts";
import { injectTraceparentHeader, type W3CTraceContext } from "./telemetryTraceparent.ts";

export * from "./prometheusExposition.ts";

export const ESHU_DATA_PLANE_METRIC_PREFIX = "eshu_dp_" as const;

export const ESHU_EXPECTED_METRIC_PREFIXES = [
  "eshu_api_",
  "eshu_dp_mcp_",
  "workflow_",
  "eshu_dp_component_extension_",
  "eshu_dp_",
] as const;

export const ESHU_SERVICE_METRIC_PREFIXES = {
  "eshu-api": ["eshu_api_"],
  "eshu-mcp": ["eshu_dp_mcp_"],
  "eshu-workflow": ["workflow_"],
  "eshu-extension-host": ["eshu_dp_component_extension_"],
} as const;

export type EshuTelemetryServiceName = keyof typeof ESHU_SERVICE_METRIC_PREFIXES;

export interface MetricsAssertionOptions {
  readonly requiredPrefixes?: readonly string[];
  readonly requiredMetricFamilies?: readonly string[];
  readonly requiredLabels?: Readonly<Record<string, string>>;
}

export interface ServiceMetricsTarget extends MetricsAssertionOptions {
  readonly service: string;
  readonly metricsUrl: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface MetricsAssertionSummary {
  readonly service: string;
  readonly sampleCount: number;
  readonly matchedPrefixes: Readonly<Record<string, number>>;
  readonly matchedFamilies: Readonly<Record<string, number>>;
}

export interface ScrapeMetricsOptions {
  readonly fetchFn?: typeof fetch;
  readonly trace?: W3CTraceContext | string;
  readonly timeoutMs?: number;
}

// assertPrometheusExposition validates a scraped `/metrics` payload against
// required prefixes, optional exact families, and optional constant labels.
export function assertPrometheusExposition(
  service: string,
  body: string,
  options: MetricsAssertionOptions,
): MetricsAssertionSummary {
  const requiredPrefixes = options.requiredPrefixes ?? [];
  const requiredFamilies = options.requiredMetricFamilies ?? [];
  if (requiredPrefixes.length === 0 && requiredFamilies.length === 0) {
    throw new Error(
      `metrics assertion for ${service} is misconfigured: specify at least one requiredPrefix or requiredMetricFamily`,
    );
  }
  if (body.trim() === "") {
    throw new Error(`metrics assertion for ${service}: /metrics body is empty`);
  }

  const parsed = parsePrometheusTextExposition(body);
  if (parsed.malformedLines.length > 0) {
    const preview = parsed.malformedLines
      .slice(0, 3)
      .map((m) => `line ${m.lineNumber} (${m.reason})`)
      .join("; ");
    throw new Error(
      `metrics assertion for ${service}: invalid Prometheus 0.0.4 exposition (${parsed.malformedLines.length} malformed line(s)): ${preview}`,
    );
  }
  if (parsed.samples.length === 0) {
    throw new Error(
      `metrics assertion for ${service}: /metrics exposed zero live samples (only comments/headers)`,
    );
  }

  const problems: string[] = [];
  const matchedPrefixes: Record<string, number> = {};
  const matchedFamilies: Record<string, number> = {};
  const matchedSamples = new Set<PrometheusSample>();

  for (const prefix of requiredPrefixes) {
    if (prefix.trim() === "") {
      throw new Error(`metrics assertion for ${service}: requiredPrefixes contains a blank prefix`);
    }
    const matching = parsed.samples.filter((s) => s.name.startsWith(prefix));
    matchedPrefixes[prefix] = matching.length;
    if (matching.length === 0) {
      problems.push(`missing live series for prefix "${prefix}"`);
    } else {
      matching.forEach((s) => matchedSamples.add(s));
    }
  }

  for (const family of requiredFamilies) {
    if (family.trim() === "") {
      throw new Error(
        `metrics assertion for ${service}: requiredMetricFamilies contains a blank family name`,
      );
    }
    const matching = parsed.samples.filter((s) => matchesMetricFamily(s.name, family));
    matchedFamilies[family] = matching.length;
    if (matching.length === 0) {
      problems.push(`missing live series for metric family "${family}"`);
    } else {
      matching.forEach((s) => matchedSamples.add(s));
    }
  }

  const requiredLabels = options.requiredLabels;
  if (requiredLabels && Object.keys(requiredLabels).length > 0 && matchedSamples.size > 0) {
    for (const [labelKey, expectedVal] of Object.entries(requiredLabels)) {
      const missingSamples = [...matchedSamples].filter(
        (sample) => sample.labels[labelKey] !== expectedVal,
      );
      if (missingSamples.length > 0) {
        const exampleNames = [...new Set(missingSamples.map((s) => s.name))].slice(0, 3).join(", ");
        problems.push(
          `${missingSamples.length} matched sample(s) missing label ${labelKey}=${JSON.stringify(expectedVal)} (e.g. ${exampleNames})`,
        );
      }
    }
  }

  if (problems.length > 0) {
    throw new Error(`metrics assertion failed for ${service}: ${problems.join("; ")}`);
  }

  return { service, sampleCount: parsed.samples.length, matchedPrefixes, matchedFamilies };
}

// scrapeAndAssertServiceMetrics fetches a service's `/metrics` endpoint,
// asserts HTTP 200 and non-HTML/JSON content-type, and verifies live series.
export async function scrapeAndAssertServiceMetrics(
  target: ServiceMetricsTarget,
  options: ScrapeMetricsOptions = {},
): Promise<MetricsAssertionSummary> {
  const fetchFn = options.fetchFn ?? fetch;
  const headers = options.trace
    ? injectTraceparentHeader(target.headers, options.trace)
    : new Headers(target.headers);

  let response: Response;
  try {
    const signal =
      options.timeoutMs !== undefined ? AbortSignal.timeout(options.timeoutMs) : undefined;
    response = await fetchFn(target.metricsUrl, {
      method: "GET",
      headers,
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`metrics scrape failed for ${target.service} (${target.metricsUrl}): ${reason}`);
  }

  if (response.status !== 200) {
    throw new Error(
      `metrics scrape for ${target.service} (${target.metricsUrl}) expected HTTP 200, got ${response.status}`,
    );
  }

  const contentType = (response.headers.get("content-type") ?? "").trim().toLowerCase();
  const mediaType = contentType.split(";")[0]!.trim();
  if (
    mediaType !== "" &&
    mediaType !== "text/plain" &&
    mediaType !== "application/openmetrics-text"
  ) {
    throw new Error(
      `metrics scrape for ${target.service} (${target.metricsUrl}) returned unexpected Content-Type "${contentType}"`,
    );
  }

  const body = await response.text();
  return assertPrometheusExposition(target.service, body, target);
}

// assertAllServiceMetrics scrapes and validates every configured service target.
export async function assertAllServiceMetrics(
  targets: readonly ServiceMetricsTarget[],
  options: ScrapeMetricsOptions = {},
): Promise<MetricsAssertionSummary[]> {
  if (targets.length === 0) {
    throw new Error("metrics assertion misconfigured: at least one service target is required");
  }

  const summaries: MetricsAssertionSummary[] = [];
  const errors: string[] = [];

  for (const target of targets) {
    try {
      summaries.push(await scrapeAndAssertServiceMetrics(target, options));
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `service /metrics assertions failed (${errors.length}/${targets.length}): ${errors.join(" | ")}`,
    );
  }

  return summaries;
}

export interface DefaultServiceMetricsUrls {
  readonly apiMetricsUrl?: string;
  readonly mcpMetricsUrl?: string;
  readonly workflowMetricsUrl?: string;
  readonly extensionHostMetricsUrl?: string;
  readonly dataPlaneServices?: readonly {
    readonly service: string;
    readonly metricsUrl: string;
  }[];
  readonly requireServiceNamespaceLabel?: boolean;
}

// buildDefaultServiceMetricsTargets builds ServiceMetricsTarget entries for
// `eshu-api`, `eshu-mcp`, `eshu-workflow`, `eshu-extension-host`, and optional
// data-plane workers exposing `eshu_dp_*`.
export function buildDefaultServiceMetricsTargets(
  urls: DefaultServiceMetricsUrls,
): ServiceMetricsTarget[] {
  const requiredLabels =
    urls.requireServiceNamespaceLabel === false ? undefined : { service_namespace: "eshu" };
  const targets: ServiceMetricsTarget[] = [];

  const maybeAdd = (service: EshuTelemetryServiceName, metricsUrl: string | undefined) => {
    const trimmed = (metricsUrl ?? "").trim();
    if (trimmed === "") {
      return;
    }
    targets.push({
      service,
      metricsUrl: trimmed,
      requiredPrefixes: ESHU_SERVICE_METRIC_PREFIXES[service],
      ...(requiredLabels ? { requiredLabels } : {}),
    });
  };

  maybeAdd("eshu-api", urls.apiMetricsUrl);
  maybeAdd("eshu-mcp", urls.mcpMetricsUrl);
  maybeAdd("eshu-workflow", urls.workflowMetricsUrl);
  maybeAdd("eshu-extension-host", urls.extensionHostMetricsUrl);

  for (const dp of urls.dataPlaneServices ?? []) {
    const trimmed = dp.metricsUrl.trim();
    if (trimmed === "") {
      continue;
    }
    targets.push({
      service: dp.service,
      metricsUrl: trimmed,
      requiredPrefixes: [ESHU_DATA_PLANE_METRIC_PREFIX],
      ...(requiredLabels ? { requiredLabels } : {}),
    });
  }

  return targets;
}
