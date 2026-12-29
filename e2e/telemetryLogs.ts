// telemetryLogs.ts — canonical Eshu JSON log schema assertions, plain-text
// `slog.Default()` rejection, and secret/token leak validation
// (eshu-hq/eshu-agent-kit#229).
import {
  assertProbesNonEmpty,
  findLeakedProbes,
  stripBootstrapBanner,
  type SecretProbe,
} from "./authE2ELeakage.ts";

export const CANONICAL_SERVICE_NAMESPACE = "eshu" as const;

export const CANONICAL_SEVERITY_TEXTS = [
  "TRACE",
  "DEBUG",
  "INFO",
  "WARN",
  "ERROR",
  "FATAL",
] as const;

const CANONICAL_SEVERITY_SET = new Set<string>(CANONICAL_SEVERITY_TEXTS);
const LEGACY_SLOG_KEYS = ["time", "level", "msg"] as const;
const RFC3339_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const COMPOSE_LOG_PREFIX_RE = /^[a-zA-Z0-9_.-]+\s+\|(?:\s(.*))?$/;
const BOOTSTRAP_BANNER_DIVIDER_RE = /^={8,}$/;
const SLOG_DEFAULT_TEXT_RE = /^\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}\s+/;
const SLOG_TEXT_HANDLER_RE = /^time=\S+\s+level=[A-Z]+\s+/;
const TRACE_ID_RE = /^[0-9a-f]{32}$/;
const SPAN_ID_RE = /^[0-9a-f]{16}$/;
const ZERO_TRACE_ID = "0".repeat(32);
const ZERO_SPAN_ID = "0".repeat(16);

const REDACTED_VALUE_RE =
  /^(?:\[REDACTED\]|<redacted>|REDACTED|\*{3,}|sha256:[0-9a-f]{16,})$/i;

const SENSITIVE_LOG_EXACT_KEYS = new Set([
  "password",
  "passwd",
  "secret",
  "client_secret",
  "access_token",
  "refresh_token",
  "id_token",
  "api_key",
  "apikey",
  "authorization",
  "private_key",
  "setup_token",
  "recovery_code",
  "bearer_token",
  "session_token",
  "token_secret",
]);

const SENSITIVE_LOG_KEY_SUFFIXES = [
  "_secret",
  "_password",
  "_private_key",
  "_access_token",
  "_refresh_token",
  "_id_token",
  "_api_key",
] as const;

const SECRET_VALUE_PATTERNS: readonly { readonly label: string; readonly regex: RegExp }[] = [
  {
    label: "raw JWT",
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  },
  {
    label: "raw Bearer token",
    regex: /\bBearer\s+(?!\[REDACTED\]|<redacted>|\*{3,}|sha256:[0-9a-f]{16,})[A-Za-z0-9._~+/=-]{12,}/i,
  },
  {
    label: "Eshu API/personal token",
    regex: /\beshu_(?:pat|tok|sk|api_key|apikey|key)_[A-Za-z0-9_-]{8,}\b/,
  },
  {
    label: "GitHub token",
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  },
  {
    label: "AWS access key",
    regex: /\bAKIA[0-9A-Z]{16}\b/,
  },
  {
    label: "PEM private key",
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  },
];

export type TraceContextRequirement = "all" | "at_least_one" | "optional";

export interface ParsedLogRecordEntry {
  readonly lineNumber: number;
  readonly rawLine: string;
  readonly record: Readonly<Record<string, unknown>>;
}

export interface NonJsonLogLine {
  readonly lineNumber: number;
  readonly classification: "slog_default_plaintext" | "slog_text_handler" | "non_json";
}

export interface ParsedLogStream {
  readonly service: string;
  readonly records: readonly ParsedLogRecordEntry[];
  readonly nonJsonLines: readonly NonJsonLogLine[];
  readonly totalNonEmptyLines: number;
}

export interface CanonicalLogRecordOptions {
  readonly expectedServiceName?: string;
  readonly expectedComponent?: string;
  readonly expectedRuntimeRole?: string;
  readonly requireTraceContext?: boolean;
  readonly secretProbes?: readonly SecretProbe[];
}

export interface CanonicalLogStreamOptions {
  readonly service?: string;
  readonly expectedServiceName?: string;
  readonly expectedComponent?: string;
  readonly expectedRuntimeRole?: string;
  readonly traceContextMode?: TraceContextRequirement;
  readonly stripComposePrefix?: boolean;
  readonly stripBootstrapBanner?: boolean;
  readonly secretProbes?: readonly SecretProbe[];
}

export interface CanonicalLogAssertionSummary {
  readonly service: string;
  readonly recordCount: number;
  readonly tracedRecordCount: number;
  readonly serviceNames: readonly string[];
}

function isValidTraceIdHex(value: unknown): value is string {
  return typeof value === "string" && TRACE_ID_RE.test(value) && value !== ZERO_TRACE_ID;
}

function isValidSpanIdHex(value: unknown): value is string {
  return typeof value === "string" && SPAN_ID_RE.test(value) && value !== ZERO_SPAN_ID;
}

export function stripComposeLogPrefix(line: string): string {
  const match = COMPOSE_LOG_PREFIX_RE.exec(line);
  return match ? (match[1] ?? "") : line;
}

function classifyNonJsonLine(line: string): NonJsonLogLine["classification"] {
  if (SLOG_DEFAULT_TEXT_RE.test(line)) {
    return "slog_default_plaintext";
  }
  if (SLOG_TEXT_HANDLER_RE.test(line)) {
    return "slog_text_handler";
  }
  return "non_json";
}

function isSensitiveLogKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (SENSITIVE_LOG_EXACT_KEYS.has(lower)) {
    return true;
  }
  return SENSITIVE_LOG_KEY_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

function scanValueForSecretLeaks(
  value: unknown,
  path: string,
  probes: readonly SecretProbe[],
  findings: string[],
): void {
  if (typeof value === "string") {
    if (probes.length > 0) {
      for (const label of findLeakedProbes(value, probes)) {
        findings.push(`secret probe "${label}" leaked in field "${path}"`);
      }
    }
    for (const pattern of SECRET_VALUE_PATTERNS) {
      if (pattern.regex.test(value)) {
        findings.push(`${pattern.label} leaked in field "${path}"`);
      }
    }
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      scanValueForSecretLeaks(item, `${path}[${index}]`, probes, findings);
    });
    return;
  }

  if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const childPath = path === "" ? k : `${path}.${k}`;
      scanValueForSecretLeaks(k, `${childPath}(key)`, probes, findings);
      if (
        isSensitiveLogKey(k) &&
        typeof v === "string" &&
        v.trim() !== "" &&
        !REDACTED_VALUE_RE.test(v.trim())
      ) {
        findings.push(`sensitive field "${childPath}" carries unredacted value`);
      }
      scanValueForSecretLeaks(v, childPath, probes, findings);
    }
  }
}

export function stripBootstrapBannerBlock(logs: string): string {
  const stripped = stripBootstrapBanner(logs);
  if (stripped === logs) {
    return logs;
  }
  const origLines = logs.split("\n");
  const start = origLines.findIndex((line) => line.includes("ESHU BOOTSTRAP ADMIN CREDENTIAL"));
  const end = origLines.findIndex(
    (line, index) => index > start && line.includes("Save these values now"),
  );
  if (start === -1 || end === -1) {
    return stripped;
  }
  let removeCount = end - start + 1;
  if (
    end + 1 < origLines.length &&
    BOOTSTRAP_BANNER_DIVIDER_RE.test(stripComposeLogPrefix(origLines[end + 1]!).trim())
  ) {
    removeCount += 1;
  }
  origLines.splice(start, removeCount);
  return origLines.join("\n");
}

// parseEshuLogStream parses a newline-delimited log stream (with optional
// Docker Compose `<service>  | ` prefix stripping) into structured JSON
// objects and classified non-JSON lines.
export function parseEshuLogStream(
  logs: string,
  options: {
    readonly service?: string;
    readonly stripComposePrefix?: boolean;
    readonly stripBootstrapBanner?: boolean;
  } = {},
): ParsedLogStream {
  const service = options.service ?? "service";
  const prepared = options.stripBootstrapBanner ? stripBootstrapBannerBlock(logs) : logs;
  const lines = prepared.split(/\r?\n/);

  const records: ParsedLogRecordEntry[] = [];
  const nonJsonLines: NonJsonLogLine[] = [];
  let totalNonEmptyLines = 0;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNumber = idx + 1;
    const raw = lines[idx]!;
    if (raw.trim() === "") {
      continue;
    }
    const content =
      options.stripComposePrefix === false ? raw.trim() : stripComposeLogPrefix(raw).trim();
    if (content === "") {
      continue;
    }
    totalNonEmptyLines += 1;
    if (!content.startsWith("{")) {
      nonJsonLines.push({ lineNumber, classification: classifyNonJsonLine(content) });
      continue;
    }

    try {
      const parsed: unknown = JSON.parse(content);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        nonJsonLines.push({ lineNumber, classification: "non_json" });
        continue;
      }
      records.push({
        lineNumber,
        rawLine: content,
        record: parsed as Record<string, unknown>,
      });
    } catch {
      nonJsonLines.push({ lineNumber, classification: classifyNonJsonLine(content) });
    }
  }

  return { service, records, nonJsonLines, totalNonEmptyLines };
}

// validateCanonicalLogRecord validates one parsed JSON log object against the
// canonical Eshu telemetry log schema and secret-leak rules. Never echoes raw
// secret values.
export function validateCanonicalLogRecord(
  record: Readonly<Record<string, unknown>>,
  options: CanonicalLogRecordOptions = {},
): string[] {
  const problems: string[] = [];

  for (const legacyKey of LEGACY_SLOG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(record, legacyKey)) {
      problems.push(`legacy slog key "${legacyKey}" present (expected canonical Eshu logger)`);
    }
  }

  if (
    typeof record.timestamp !== "string" ||
    !RFC3339_TIMESTAMP_RE.test(record.timestamp) ||
    Number.isNaN(Date.parse(record.timestamp))
  ) {
    problems.push(`"timestamp" is missing or not valid RFC 3339`);
  }

  if (typeof record.severity_text !== "string" || !CANONICAL_SEVERITY_SET.has(record.severity_text)) {
    problems.push(`"severity_text" is missing or outside ${CANONICAL_SEVERITY_TEXTS.join("|")}`);
  }

  if (
    record.severity_number !== undefined &&
    (typeof record.severity_number !== "number" ||
      !Number.isInteger(record.severity_number) ||
      record.severity_number < 1 ||
      record.severity_number > 24)
  ) {
    problems.push(`"severity_number" must be an integer in 1..24 when present`);
  }

  if (typeof record.service_name !== "string" || record.service_name.trim() === "") {
    problems.push(`"service_name" is missing or empty`);
  } else if (
    options.expectedServiceName !== undefined &&
    record.service_name !== options.expectedServiceName
  ) {
    problems.push(
      `"service_name"=${JSON.stringify(record.service_name)} != expected ${JSON.stringify(options.expectedServiceName)}`,
    );
  }

  if (record.service_namespace !== CANONICAL_SERVICE_NAMESPACE) {
    problems.push(
      `"service_namespace" must equal "${CANONICAL_SERVICE_NAMESPACE}" (got ${JSON.stringify(record.service_namespace)})`,
    );
  }

  if (typeof record.component !== "string" || record.component.trim() === "") {
    problems.push(`"component" is missing or empty`);
  } else if (
    options.expectedComponent !== undefined &&
    record.component !== options.expectedComponent
  ) {
    problems.push(
      `"component"=${JSON.stringify(record.component)} != expected ${JSON.stringify(options.expectedComponent)}`,
    );
  }

  if (typeof record.runtime_role !== "string" || record.runtime_role.trim() === "") {
    problems.push(`"runtime_role" is missing or empty`);
  } else if (
    options.expectedRuntimeRole !== undefined &&
    record.runtime_role !== options.expectedRuntimeRole
  ) {
    problems.push(
      `"runtime_role"=${JSON.stringify(record.runtime_role)} != expected ${JSON.stringify(options.expectedRuntimeRole)}`,
    );
  }

  if (record.message !== undefined && typeof record.message !== "string") {
    problems.push(`"message" must be a string when present`);
  }

  const hasTraceId = record.trace_id !== undefined;
  const hasSpanId = record.span_id !== undefined;
  const requireTrace = options.requireTraceContext !== false;

  if (requireTrace) {
    if (!isValidTraceIdHex(record.trace_id)) {
      problems.push(`"trace_id" is missing or not a valid non-zero 32-char lowercase hex ID`);
    }
    if (!isValidSpanIdHex(record.span_id)) {
      problems.push(`"span_id" is missing or not a valid non-zero 16-char lowercase hex ID`);
    }
  } else if (hasTraceId || hasSpanId) {
    if (!isValidTraceIdHex(record.trace_id)) {
      problems.push(`"trace_id" is missing or invalid when span context is present`);
    }
    if (!isValidSpanIdHex(record.span_id)) {
      problems.push(`"span_id" is missing or invalid when trace context is present`);
    }
  }

  scanValueForSecretLeaks(record, "", options.secretProbes ?? [], problems);
  return problems;
}

// assertCanonicalJsonLogs validates an entire service log stream against the
// canonical Eshu JSON log schema, rejecting empty streams, plain-text
// `slog.Default()` lines, legacy `slog` keys, invalid/missing trace fields,
// and secret/token leaks.
export function assertCanonicalJsonLogs(
  logs: string,
  options: CanonicalLogStreamOptions = {},
): CanonicalLogAssertionSummary {
  const service = options.service ?? "service";
  const traceContextMode = options.traceContextMode ?? "all";
  const probes = options.secretProbes ?? [];
  if (probes.length > 0) {
    assertProbesNonEmpty(probes);
  }

  const preparedLogs = options.stripBootstrapBanner ? stripBootstrapBannerBlock(logs) : logs;
  const parsed = parseEshuLogStream(preparedLogs, {
    service,
    stripComposePrefix: options.stripComposePrefix,
    stripBootstrapBanner: false,
  });

  if (parsed.totalNonEmptyLines === 0) {
    throw new Error(`canonical log assertion for ${service}: log stream is empty`);
  }

  const problems: string[] = [];

  for (const nonJson of parsed.nonJsonLines) {
    problems.push(`line ${nonJson.lineNumber}: rejected ${nonJson.classification} line`);
  }

  if (probes.length > 0 && parsed.nonJsonLines.length > 0) {
    for (const label of findLeakedProbes(preparedLogs, probes)) {
      problems.push(`secret probe "${label}" leaked in raw log stream`);
    }
  }

  let tracedRecordCount = 0;
  const serviceNames = new Set<string>();

  for (const entry of parsed.records) {
    const recordProblems = validateCanonicalLogRecord(entry.record, {
      expectedServiceName: options.expectedServiceName,
      expectedComponent: options.expectedComponent,
      expectedRuntimeRole: options.expectedRuntimeRole,
      requireTraceContext: traceContextMode === "all",
      secretProbes: probes,
    });
    for (const p of recordProblems) {
      problems.push(`line ${entry.lineNumber}: ${p}`);
    }
    if (typeof entry.record.service_name === "string" && entry.record.service_name !== "") {
      serviceNames.add(entry.record.service_name);
    }
    if (isValidTraceIdHex(entry.record.trace_id) && isValidSpanIdHex(entry.record.span_id)) {
      tracedRecordCount += 1;
    }
  }

  if (traceContextMode === "at_least_one" && tracedRecordCount === 0) {
    problems.push(
      `expected at least one canonical log record with valid trace_id and span_id (found 0 across ${parsed.records.length} JSON record(s))`,
    );
  }

  if (problems.length > 0) {
    throw new Error(
      `canonical JSON log assertion failed for ${service} (${problems.length} issue(s)): ${problems.slice(0, 10).join("; ")}`,
    );
  }

  return {
    service,
    recordCount: parsed.records.length,
    tracedRecordCount,
    serviceNames: [...serviceNames],
  };
}
