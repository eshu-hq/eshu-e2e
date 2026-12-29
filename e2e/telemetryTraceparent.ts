// telemetryTraceparent.ts — W3C Trace Context (`traceparent`) generation,
// HTTP injection, and cross-service log propagation assertions
// (eshu-hq/eshu-agent-kit#229).
import { randomBytes } from "node:crypto";

import {
  assertProbesNonEmpty,
  findLeakedProbes,
  type SecretProbe,
} from "./authE2ELeakage.ts";
import {
  parseEshuLogStream,
  stripBootstrapBannerBlock,
  validateCanonicalLogRecord,
} from "./telemetryLogs.ts";

export interface W3CTraceContext {
  readonly version: string;
  readonly traceId: string;
  readonly parentId: string;
  readonly traceFlags: string;
  readonly traceparent: string;
}

export interface CreateTraceparentOptions {
  readonly traceId?: string;
  readonly parentId?: string;
  readonly sampled?: boolean;
  readonly randomBytesFn?: (size: number) => Uint8Array;
}

const TRACE_ID_RE = /^[0-9a-f]{32}$/;
const SPAN_ID_RE = /^[0-9a-f]{16}$/;
const TRACEPARENT_RE = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ZERO_TRACE_ID = "0".repeat(32);
const ZERO_SPAN_ID = "0".repeat(16);

export function isValidTraceId(value: unknown): value is string {
  return typeof value === "string" && TRACE_ID_RE.test(value) && value !== ZERO_TRACE_ID;
}

export function isValidSpanId(value: unknown): value is string {
  return typeof value === "string" && SPAN_ID_RE.test(value) && value !== ZERO_SPAN_ID;
}

function generateNonZeroHex(
  byteLength: number,
  zeroHex: string,
  randomBytesFn: (size: number) => Uint8Array,
): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const bytes = randomBytesFn(byteLength);
    if (bytes.length !== byteLength) {
      throw new Error(`randomBytesFn returned ${bytes.length} bytes, expected ${byteLength}`);
    }
    const hex = Buffer.from(bytes).toString("hex");
    if (hex !== zeroHex) {
      return hex;
    }
  }
  throw new Error(`failed to generate non-zero ${byteLength * 2}-char hex ID`);
}

export function generateTraceId(
  randomBytesFn: (size: number) => Uint8Array = randomBytes,
): string {
  return generateNonZeroHex(16, ZERO_TRACE_ID, randomBytesFn);
}

export function generateSpanId(randomBytesFn: (size: number) => Uint8Array = randomBytes): string {
  return generateNonZeroHex(8, ZERO_SPAN_ID, randomBytesFn);
}

// parseTraceparent strictly validates a W3C Trace Context `traceparent` header
// (`00-<32-lowercase-hex>-<16-lowercase-hex>-<2-lowercase-hex>`).
export function parseTraceparent(header: string): W3CTraceContext {
  const trimmed = header.trim();
  const match = TRACEPARENT_RE.exec(trimmed);
  if (!match) {
    throw new Error(
      `invalid W3C traceparent ${JSON.stringify(header)}: expected "00-<32-lowercase-hex>-<16-lowercase-hex>-<2-hex>"`,
    );
  }
  const version = match[1]!;
  const traceId = match[2]!;
  const parentId = match[3]!;
  const traceFlags = match[4]!;
  if (version === "ff") {
    throw new Error(`invalid W3C traceparent version "ff"`);
  }
  if (!isValidTraceId(traceId)) {
    throw new Error(`invalid W3C traceparent trace-id (all-zero is forbidden)`);
  }
  if (!isValidSpanId(parentId)) {
    throw new Error(`invalid W3C traceparent parent-id (all-zero is forbidden)`);
  }
  return { version, traceId, parentId, traceFlags, traceparent: trimmed };
}

// createTraceparent constructs a sampled (default `01`) W3C `traceparent`
// (`00-<32-hex>-<16-hex>-01`) using cryptographically random non-zero IDs.
export function createTraceparent(options: CreateTraceparentOptions = {}): W3CTraceContext {
  const rng = options.randomBytesFn ?? randomBytes;
  const traceId = options.traceId ?? generateTraceId(rng);
  const parentId = options.parentId ?? generateSpanId(rng);
  const traceFlags = options.sampled === false ? "00" : "01";
  return parseTraceparent(`00-${traceId}-${parentId}-${traceFlags}`);
}

// injectTraceparentHeader returns a new Headers object carrying the validated
// `traceparent` header without mutating the caller's input.
export function injectTraceparentHeader(
  headers: HeadersInit | undefined,
  trace: W3CTraceContext | string,
): Headers {
  const parsed =
    typeof trace === "string" ? parseTraceparent(trace) : parseTraceparent(trace.traceparent);
  const result = new Headers(headers);
  result.set("traceparent", parsed.traceparent);
  return result;
}

export async function fetchWithTraceparent(
  url: string,
  init: RequestInit = {},
  options: { readonly trace?: W3CTraceContext; readonly fetchFn?: typeof fetch } = {},
): Promise<{ readonly response: Response; readonly trace: W3CTraceContext }> {
  const trace = options.trace ?? createTraceparent();
  const fetchFn = options.fetchFn ?? fetch;
  const headers = injectTraceparentHeader(init.headers, trace);
  const response = await fetchFn(url, { ...init, headers });
  return { response, trace };
}

export interface ServiceLogBundle {
  readonly service: string;
  readonly logs: string;
  readonly expectedServiceName?: string;
  readonly expectedComponent?: string;
  readonly expectedRuntimeRole?: string;
}

export interface TracePropagationOptions {
  readonly strictJsonLogs?: boolean;
  readonly stripComposePrefix?: boolean;
  readonly stripBootstrapBanner?: boolean;
  readonly requireChildSpan?: boolean;
  readonly requireDistinctSpanIds?: boolean;
  readonly secretProbes?: readonly SecretProbe[];
}

export interface TracePropagationSummary {
  readonly traceId: string;
  readonly parentId: string;
  readonly serviceMatches: Readonly<
    Record<string, { readonly count: number; readonly spanIds: readonly string[] }>
  >;
}

// assertTracePropagatedAcrossServiceLogs proves an injected W3C `trace_id`
// reached every listed downstream service's canonical structured JSON logs,
// carrying valid `span_id`s and canonical Eshu resource attributes.
export function assertTracePropagatedAcrossServiceLogs(
  trace: W3CTraceContext | string,
  serviceLogs: readonly ServiceLogBundle[],
  options: TracePropagationOptions = {},
): TracePropagationSummary {
  const parsedTrace =
    typeof trace === "string" ? parseTraceparent(trace) : parseTraceparent(trace.traceparent);
  if (serviceLogs.length === 0) {
    throw new Error(
      "trace propagation assertion misconfigured: at least one service log bundle is required",
    );
  }
  if (options.secretProbes && options.secretProbes.length > 0) {
    assertProbesNonEmpty(options.secretProbes);
  }

  const problems: string[] = [];
  const serviceMatches: Record<
    string,
    { readonly count: number; readonly spanIds: readonly string[] }
  > = {};
  const spanOwner = new Map<string, string>();

  for (const bundle of serviceLogs) {
    if (bundle.logs.trim() === "") {
      problems.push(`${bundle.service}: log stream is empty`);
      continue;
    }

    const preparedLogs = options.stripBootstrapBanner
      ? stripBootstrapBannerBlock(bundle.logs)
      : bundle.logs;
    const parsed = parseEshuLogStream(preparedLogs, {
      service: bundle.service,
      stripComposePrefix: options.stripComposePrefix,
      stripBootstrapBanner: false,
    });

    if (options.strictJsonLogs !== false && parsed.nonJsonLines.length > 0) {
      const preview = parsed.nonJsonLines
        .slice(0, 3)
        .map((n) => `line ${n.lineNumber} (${n.classification})`)
        .join(", ");
      problems.push(
        `${bundle.service}: found ${parsed.nonJsonLines.length} non-JSON log line(s): ${preview}`,
      );
    }

    if (options.secretProbes && options.secretProbes.length > 0) {
      const rawLeaks = findLeakedProbes(preparedLogs, options.secretProbes);
      if (rawLeaks.length > 0) {
        problems.push(`${bundle.service}: leaked secret probe(s): ${rawLeaks.join(", ")}`);
      }
    }

    const matched = parsed.records.filter((entry) => entry.record.trace_id === parsedTrace.traceId);
    if (matched.length === 0) {
      const seenTraces = [
        ...new Set(
          parsed.records
            .map((entry) => entry.record.trace_id)
            .filter((v): v is string => typeof v === "string" && v !== ""),
        ),
      ].slice(0, 3);
      const seenHint =
        seenTraces.length > 0
          ? ` (observed trace_id(s): ${seenTraces.join(", ")})`
          : " (no traced records observed)";
      problems.push(
        `${bundle.service}: injected trace_id ${parsedTrace.traceId} not found in structured logs${seenHint}`,
      );
      continue;
    }

    const spanIds = new Set<string>();
    for (const entry of matched) {
      const schemaProblems = validateCanonicalLogRecord(entry.record, {
        expectedServiceName: bundle.expectedServiceName,
        expectedComponent: bundle.expectedComponent,
        expectedRuntimeRole: bundle.expectedRuntimeRole,
        requireTraceContext: true,
        secretProbes: options.secretProbes,
      });
      if (schemaProblems.length > 0) {
        problems.push(`${bundle.service} line ${entry.lineNumber}: ${schemaProblems.join("; ")}`);
      }
      if (isValidSpanId(entry.record.span_id)) {
        if (options.requireChildSpan && entry.record.span_id === parsedTrace.parentId) {
          problems.push(
            `${bundle.service} line ${entry.lineNumber}: span_id echoed parent span ${parsedTrace.parentId} instead of creating a child span`,
          );
        }
        spanIds.add(entry.record.span_id);
      }
    }

    if (options.requireDistinctSpanIds) {
      for (const spanId of spanIds) {
        const previousOwner = spanOwner.get(spanId);
        if (previousOwner && previousOwner !== bundle.service) {
          problems.push(
            `${bundle.service}: span_id ${spanId} collided with ${previousOwner} (expected distinct per-service spans)`,
          );
        } else {
          spanOwner.set(spanId, bundle.service);
        }
      }
    }

    serviceMatches[bundle.service] = { count: matched.length, spanIds: [...spanIds] };
  }

  if (problems.length > 0) {
    throw new Error(
      `trace propagation failed for trace_id=${parsedTrace.traceId}: ${problems.join(" | ")}`,
    );
  }

  return { traceId: parsedTrace.traceId, parentId: parsedTrace.parentId, serviceMatches };
}

export interface HttpTracePropagationOptions extends TracePropagationOptions {
  readonly url: string;
  readonly init?: RequestInit;
  readonly trace?: W3CTraceContext;
  readonly expectedStatus?: number | readonly number[];
  readonly expectResponseTraceparent?: boolean;
  readonly fetchFn?: typeof fetch;
  readonly collectServiceLogs: (trace: W3CTraceContext) => Promise<readonly ServiceLogBundle[]>;
}

// verifyHttpTracePropagation injects a W3C `traceparent` into an HTTP request,
// verifies the HTTP status (and optional response `traceparent` header), and
// asserts the exact `trace_id` propagated into all downstream service logs.
export async function verifyHttpTracePropagation(
  options: HttpTracePropagationOptions,
): Promise<TracePropagationSummary> {
  const { response, trace } = await fetchWithTraceparent(options.url, options.init, {
    trace: options.trace,
    fetchFn: options.fetchFn,
  });

  try {
    if (options.expectedStatus !== undefined) {
      const allowed = Array.isArray(options.expectedStatus)
        ? options.expectedStatus
        : [options.expectedStatus];
      if (!allowed.includes(response.status)) {
        throw new Error(
          `trace propagation request to ${options.url} expected HTTP ${allowed.join("|")}, got ${response.status}`,
        );
      }
    } else if (!response.ok) {
      throw new Error(
        `trace propagation request to ${options.url} failed with HTTP ${response.status}`,
      );
    }

    if (options.expectResponseTraceparent) {
      const respHeader = response.headers.get("traceparent");
      if (!respHeader) {
        throw new Error(
          `trace propagation request to ${options.url} did not return a response traceparent header`,
        );
      }
      const respTrace = parseTraceparent(respHeader);
      if (respTrace.traceId !== trace.traceId) {
        throw new Error(
          `trace propagation response traceparent trace_id=${respTrace.traceId} did not match injected trace_id=${trace.traceId}`,
        );
      }
    }
  } finally {
    await response.body?.cancel().catch(() => {});
  }

  const bundles = await options.collectServiceLogs(trace);
  return assertTracePropagatedAcrossServiceLogs(trace, bundles, options);
}
