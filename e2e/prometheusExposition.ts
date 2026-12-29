// prometheusExposition.ts — strict Prometheus text exposition 0.0.4 parser
// for Eshu E2E `/metrics` assertions (eshu-hq/eshu-agent-kit#229).

export interface PrometheusSample {
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly value: number;
  readonly rawValue: string;
  readonly timestamp?: number;
  readonly lineNumber: number;
}

export interface PrometheusMetricFamily {
  readonly name: string;
  readonly type?: string;
  readonly help?: string;
  readonly sampleCount: number;
}

export interface PrometheusMalformedLine {
  readonly lineNumber: number;
  readonly line: string;
  readonly reason: string;
}

export interface ParsedPrometheusExposition {
  readonly samples: readonly PrometheusSample[];
  readonly families: ReadonlyMap<string, PrometheusMetricFamily>;
  readonly malformedLines: readonly PrometheusMalformedLine[];
}

const PROM_METRIC_NAME_RE = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const PROM_LABEL_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const PROM_VALUE_RE = /^[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|Inf|NaN)$/i;
const PROM_TIMESTAMP_RE = /^[+-]?\d+(?:\.\d+)?$/;
const PROM_KNOWN_TYPES = new Set([
  "counter",
  "gauge",
  "histogram",
  "summary",
  "untyped",
  "info",
  "stateset",
  "gaugehistogram",
]);

function parsePrometheusValue(raw: string): number {
  const lower = raw.toLowerCase();
  if (lower === "+inf" || lower === "inf") {
    return Number.POSITIVE_INFINITY;
  }
  if (lower === "-inf") {
    return Number.NEGATIVE_INFINITY;
  }
  if (lower === "nan") {
    return Number.NaN;
  }
  return Number(raw);
}

// parsePrometheusLabels parses `{k="v",...}` starting at `{`, handling
// escaped quotes `\"`, backslashes `\\`, and `\n` per Prometheus 0.0.4.
function parsePrometheusLabels(
  line: string,
  start: number,
): { labels: Record<string, string>; endIndex: number } | { error: string } {
  const labels = Object.create(null) as Record<string, string>;
  let i = start + 1;
  const len = line.length;
  const skipWs = (): void => {
    while (i < len && (line[i] === " " || line[i] === "\t")) {
      i += 1;
    }
  };

  skipWs();
  if (i < len && line[i] === "}") {
    return { labels, endIndex: i + 1 };
  }

  while (i < len) {
    skipWs();
    if (i < len && line[i] === "}") {
      return { labels, endIndex: i + 1 };
    }
    const nameStart = i;
    while (i < len && line[i] !== "=" && line[i] !== " " && line[i] !== "\t" && line[i] !== "}") {
      i += 1;
    }
    const labelName = line.slice(nameStart, i);
    if (!PROM_LABEL_NAME_RE.test(labelName)) {
      return { error: `invalid label name ${JSON.stringify(labelName)}` };
    }
    if (Object.prototype.hasOwnProperty.call(labels, labelName)) {
      return { error: `duplicate label ${JSON.stringify(labelName)}` };
    }
    skipWs();
    if (i >= len || line[i] !== "=") {
      return { error: `expected "=" after label ${JSON.stringify(labelName)}` };
    }
    i += 1;
    skipWs();
    if (i >= len || line[i] !== '"') {
      return { error: `expected quoted value for label ${JSON.stringify(labelName)}` };
    }
    i += 1;

    let value = "";
    let closed = false;
    while (i < len) {
      const ch = line[i]!;
      if (ch === "\\") {
        if (i + 1 >= len) {
          return { error: `unterminated escape sequence in label ${JSON.stringify(labelName)}` };
        }
        const next = line[i + 1]!;
        if (next === "n") {
          value += "\n";
        } else if (next === '"' || next === "\\") {
          value += next;
        } else {
          return { error: `invalid escape \\${next} in label ${JSON.stringify(labelName)}` };
        }
        i += 2;
        continue;
      }
      if (ch === '"') {
        closed = true;
        i += 1;
        break;
      }
      value += ch;
      i += 1;
    }
    if (!closed) {
      return { error: `unterminated quote for label ${JSON.stringify(labelName)}` };
    }
    labels[labelName] = value;

    skipWs();
    if (i < len && line[i] === ",") {
      i += 1;
      continue;
    }
    if (i < len && line[i] === "}") {
      return { labels, endIndex: i + 1 };
    }
    return { error: `expected "," or "}" after label ${JSON.stringify(labelName)}` };
  }

  return { error: "unterminated label block (missing '}')" };
}

function parsePrometheusSampleLine(
  line: string,
  lineNumber: number,
): PrometheusSample | PrometheusMalformedLine {
  let i = 0;
  const len = line.length;
  while (i < len && line[i] !== "{" && line[i] !== " " && line[i] !== "\t") {
    i += 1;
  }
  const name = line.slice(0, i);
  if (!PROM_METRIC_NAME_RE.test(name)) {
    return { lineNumber, line, reason: `invalid metric name ${JSON.stringify(name)}` };
  }

  let labels: Record<string, string> = {};
  if (i < len && line[i] === "{") {
    const parsedLabels = parsePrometheusLabels(line, i);
    if ("error" in parsedLabels) {
      return { lineNumber, line, reason: parsedLabels.error };
    }
    labels = parsedLabels.labels;
    i = parsedLabels.endIndex;
  }

  if (i >= len || (line[i] !== " " && line[i] !== "\t")) {
    return { lineNumber, line, reason: "missing whitespace before sample value" };
  }
  const parts = line.slice(i).trim().split(/[ \t]+/);
  if (parts.length < 1 || parts.length > 2) {
    return { lineNumber, line, reason: `expected value [timestamp], got ${parts.length} tokens` };
  }
  const rawValue = parts[0]!;
  if (!PROM_VALUE_RE.test(rawValue)) {
    return { lineNumber, line, reason: `invalid sample value ${JSON.stringify(rawValue)}` };
  }
  let timestamp: number | undefined;
  if (parts.length === 2) {
    const rawTs = parts[1]!;
    if (!PROM_TIMESTAMP_RE.test(rawTs)) {
      return { lineNumber, line, reason: `invalid sample timestamp ${JSON.stringify(rawTs)}` };
    }
    timestamp = Number(rawTs);
  }

  return {
    name,
    labels,
    value: parsePrometheusValue(rawValue),
    rawValue,
    ...(timestamp === undefined ? {} : { timestamp }),
    lineNumber,
  };
}

// matchesMetricFamily checks whether a live sample belongs to a declared
// Prometheus metric family, accounting for histogram/summary/counter suffixes.
export function matchesMetricFamily(sampleName: string, familyName: string): boolean {
  if (sampleName === familyName) {
    return true;
  }
  for (const suffix of ["_bucket", "_sum", "_count", "_created", "_total", "_info"]) {
    if (sampleName === `${familyName}${suffix}`) {
      return true;
    }
  }
  return false;
}

// parsePrometheusTextExposition parses Prometheus text exposition 0.0.4 into
// structured samples, declared families, and malformed lines.
export function parsePrometheusTextExposition(body: string): ParsedPrometheusExposition {
  const samples: PrometheusSample[] = [];
  const families = new Map<
    string,
    { name: string; type?: string; help?: string; sampleCount: number }
  >();
  const malformedLines: PrometheusMalformedLine[] = [];

  const ensureFamily = (name: string) => {
    let family = families.get(name);
    if (!family) {
      family = { name, sampleCount: 0 };
      families.set(name, family);
    }
    return family;
  };

  const lines = body.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNumber = idx + 1;
    const trimmed = lines[idx]!.trim();
    if (trimmed === "") {
      continue;
    }

    if (trimmed.startsWith("#")) {
      const helpMatch = /^#\s+HELP\s+([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\s+(.*))?$/.exec(trimmed);
      if (helpMatch) {
        ensureFamily(helpMatch[1]!).help = helpMatch[2] ?? "";
        continue;
      }
      const typeMatch = /^#\s+TYPE\s+([a-zA-Z_:][a-zA-Z0-9_:]*)\s+([a-zA-Z0-9_]+)$/.exec(trimmed);
      if (typeMatch) {
        const metricType = typeMatch[2]!.toLowerCase();
        if (!PROM_KNOWN_TYPES.has(metricType)) {
          malformedLines.push({
            lineNumber,
            line: trimmed,
            reason: `unknown metric type ${JSON.stringify(typeMatch[2])}`,
          });
          continue;
        }
        ensureFamily(typeMatch[1]!).type = metricType;
        continue;
      }
      continue;
    }

    const parsed = parsePrometheusSampleLine(trimmed, lineNumber);
    if ("reason" in parsed) {
      malformedLines.push(parsed);
      continue;
    }
    samples.push(parsed);

    let attributed = false;
    for (const [familyName, fam] of families) {
      if (matchesMetricFamily(parsed.name, familyName)) {
        fam.sampleCount += 1;
        attributed = true;
        break;
      }
    }
    if (!attributed) {
      ensureFamily(parsed.name).sampleCount += 1;
    }
  }

  return { samples, families, malformedLines };
}
