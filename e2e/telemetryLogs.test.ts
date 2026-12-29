// Unit tests for canonical Eshu JSON log schema assertions, plain-text
// `slog.Default()` rejection, and secret/token leak validation
// (eshu-hq/eshu-agent-kit#229).
import { describe, expect, it } from "vitest";

import {
  assertCanonicalJsonLogs,
  stripComposeLogPrefix,
  validateCanonicalLogRecord,
} from "./telemetryLogs.ts";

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

describe("canonical Eshu JSON log schema validation", () => {
  it("accepts valid canonical JSON logs (raw and Docker Compose prefixed) including redacted/hashed fields", () => {
    const logs = [
      `eshu-api-1  | ${JSON.stringify(
        makeCanonicalLog({
          actor_id_hash: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
          authorization: "[REDACTED]",
          client_secret: "***",
        }),
      )}`,
      JSON.stringify(
        makeCanonicalLog({
          severity_text: "WARN",
          severity_number: 13,
          message: "token denied",
          outcome: "unknown_issuer",
        }),
      ),
    ].join("\n");

    const summary = assertCanonicalJsonLogs(logs, {
      service: "eshu-api",
      expectedServiceName: "eshu-api",
      expectedComponent: "api",
      expectedRuntimeRole: "api",
    });
    expect(summary).toEqual({
      service: "eshu-api",
      recordCount: 2,
      tracedRecordCount: 2,
      serviceNames: ["eshu-api"],
    });
  });

  it("supports traceContextMode='at_least_one' for startup+request logs while rejecting unpaired trace fields", () => {
    const startupLine = makeCanonicalLog();
    delete startupLine.trace_id;
    delete startupLine.span_id;
    const requestLine = makeCanonicalLog();

    const mixedLogs = [JSON.stringify(startupLine), JSON.stringify(requestLine)].join("\n");
    const summary = assertCanonicalJsonLogs(mixedLogs, {
      service: "eshu-api",
      traceContextMode: "at_least_one",
    });
    expect(summary.recordCount).toBe(2);
    expect(summary.tracedRecordCount).toBe(1);

    expect(() =>
      assertCanonicalJsonLogs(JSON.stringify(startupLine), {
        service: "eshu-api",
        traceContextMode: "at_least_one",
      }),
    ).toThrow(/expected at least one canonical log record with valid trace_id and span_id/);

    const unpaired = makeCanonicalLog();
    delete unpaired.span_id;
    expect(validateCanonicalLogRecord(unpaired, { requireTraceContext: false })).toContain(
      '"span_id" is missing or invalid when trace context is present',
    );
  });

  it("strips Docker Compose prefixes cleanly and supports opt-in bootstrap banner stripping", () => {
    expect(stripComposeLogPrefix('eshu-api-1  | {"ok":true}')).toBe('{"ok":true}');
    const withBanner = [
      "eshu-1  | ================ ESHU BOOTSTRAP ADMIN CREDENTIAL (one-time) ================",
      "eshu-1  | password:      super-secret-bootstrap-pass",
      "eshu-1  | This banner will not be shown again. Save these values now.",
      "eshu-1  | ==============================================================================",
      "eshu-1  | ",
      "eshu-1  |",
      `eshu-1  | ${JSON.stringify(makeCanonicalLog())}`,
    ].join("\n");

    expect(() => assertCanonicalJsonLogs(withBanner, { service: "eshu" })).toThrow(/non_json/);

    const summary = assertCanonicalJsonLogs(withBanner, {
      service: "eshu",
      stripBootstrapBanner: true,
      secretProbes: [{ label: "bootstrap password", value: "super-secret-bootstrap-pass" }],
    });
    expect(summary.recordCount).toBe(1);
  });

  it("rejects empty streams, plain-text slog.Default(), slog.NewTextHandler, and legacy JSON keys", () => {
    expect(() => assertCanonicalJsonLogs("  \n\n ", { service: "eshu-api" })).toThrow(
      /log stream is empty/,
    );

    const slogDefault = [
      "eshu-api-1  | 2026/12/29 19:15:00 INFO starting eshu-api port=8080",
      `eshu-api-1  | ${JSON.stringify(makeCanonicalLog())}`,
    ].join("\n");
    expect(() => assertCanonicalJsonLogs(slogDefault, { service: "eshu-api" })).toThrow(
      /rejected slog_default_plaintext line/,
    );

    const slogText = 'time=2026-12-29T19:15:00.000Z level=INFO msg="server started"';
    expect(() => assertCanonicalJsonLogs(slogText, { service: "eshu-api" })).toThrow(
      /rejected slog_text_handler line/,
    );

    const legacyJson = JSON.stringify({
      ...makeCanonicalLog(),
      time: "2026-12-29T19:15:00Z",
      level: "INFO",
      msg: "legacy key",
    });
    expect(() => assertCanonicalJsonLogs(legacyJson, { service: "eshu-api" })).toThrow(
      /legacy slog key "time".*legacy slog key "level".*legacy slog key "msg"/,
    );
  });

  it("rejects missing or invalid canonical schema fields individually", () => {
    const requiredFields = [
      "timestamp",
      "severity_text",
      "service_name",
      "service_namespace",
      "component",
      "runtime_role",
      "trace_id",
      "span_id",
    ] as const;

    for (const field of requiredFields) {
      const record = makeCanonicalLog();
      delete record[field];
      const problems = validateCanonicalLogRecord(record);
      expect(problems.length, `deleting "${field}" must fail`).toBeGreaterThan(0);
      expect(problems.join("; ")).toContain(`"${field}"`);
    }

    expect(
      validateCanonicalLogRecord(makeCanonicalLog({ service_namespace: "other" })),
    ).toContain('"service_namespace" must equal "eshu" (got "other")');
    expect(validateCanonicalLogRecord(makeCanonicalLog({ timestamp: "not-a-date" }))).toContain(
      '"timestamp" is missing or not valid RFC 3339',
    );
    expect(validateCanonicalLogRecord(makeCanonicalLog({ severity_text: "VERBOSE" }))).toContain(
      '"severity_text" is missing or outside TRACE|DEBUG|INFO|WARN|ERROR|FATAL',
    );
    expect(validateCanonicalLogRecord(makeCanonicalLog({ severity_number: 99 }))).toContain(
      '"severity_number" must be an integer in 1..24 when present',
    );
    expect(
      validateCanonicalLogRecord(makeCanonicalLog({ trace_id: "0".repeat(32) })),
    ).toContain('"trace_id" is missing or not a valid non-zero 32-char lowercase hex ID');
    expect(
      validateCanonicalLogRecord(makeCanonicalLog({ span_id: "ABCDEF0123456789" })),
    ).toContain('"span_id" is missing or not a valid non-zero 16-char lowercase hex ID');
  });

  it("rejects secret and token leaks without echoing the secret value in error output", () => {
    const secretVal = "ultra-sensitive-client-secret-998877";
    const probeLeakLine = JSON.stringify(makeCanonicalLog({ message: `failed with ${secretVal}` }));
    let caughtMessage = "";
    try {
      assertCanonicalJsonLogs(probeLeakLine, {
        service: "eshu-api",
        secretProbes: [{ label: "OIDC client secret", value: secretVal }],
      });
    } catch (err) {
      caughtMessage = err instanceof Error ? err.message : String(err);
    }
    expect(caughtMessage).toContain('secret probe "OIDC client secret" leaked');
    expect(caughtMessage).not.toContain(secretVal);

    expect(() =>
      assertCanonicalJsonLogs(JSON.stringify(makeCanonicalLog()), {
        service: "eshu-api",
        secretProbes: [{ label: "blank probe", value: "   " }],
      }),
    ).toThrow(/empty secret probe/);

    const fakeJwt =
      "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepayload12345";
    const leakCases: readonly {
      readonly name: string;
      readonly record: Record<string, unknown>;
      readonly expected: RegExp;
    }[] = [
      {
        name: "raw JWT",
        record: makeCanonicalLog({ detail: `token=${fakeJwt}` }),
        expected: /raw JWT leaked/,
      },
      {
        name: "Bearer header",
        record: makeCanonicalLog({ header: "Bearer tok_abcdefghijklmnop" }),
        expected: /raw Bearer token leaked/,
      },
      {
        name: "Eshu PAT",
        record: makeCanonicalLog({ message: "saw eshu_pat_0123456789abcdef" }),
        expected: /Eshu API\/personal token leaked/,
      },
      {
        name: "Eshu API key",
        record: makeCanonicalLog({ message: "saw eshu_api_key_0123456789abcdef" }),
        expected: /Eshu API\/personal token leaked/,
      },
      {
        name: "secret probe in JSON key",
        record: makeCanonicalLog({ ["leak_" + secretVal]: "innocent" }),
        expected: /secret probe "OIDC client secret" leaked/,
      },
      {
        name: "GitHub token",
        record: makeCanonicalLog({ message: "saw ghp_1234567890abcdefghij1234567890" }),
        expected: /GitHub token leaked/,
      },
      {
        name: "AWS key",
        record: makeCanonicalLog({ message: "key=AKIAIOSFODNN7EXAMPLE" }),
        expected: /AWS access key leaked/,
      },
      {
        name: "PEM private key",
        record: makeCanonicalLog({ pem: "-----BEGIN RSA PRIVATE KEY-----\nMIIE..." }),
        expected: /PEM private key leaked/,
      },
      {
        name: "sensitive JSON key",
        record: makeCanonicalLog({ nested: { client_secret: "plain-secret-value" } }),
        expected: /sensitive field "nested\.client_secret" carries unredacted value/,
      },
    ];

    for (const tc of leakCases) {
      const problems = validateCanonicalLogRecord(tc.record, {
        secretProbes: [{ label: "OIDC client secret", value: secretVal }],
      });
      expect(problems.join("; "), `case ${tc.name} must fail`).toMatch(tc.expected);
    }

    // Eshu API metric and Postgres role namespaces must not false-positive as API tokens.
    expect(
      validateCanonicalLogRecord(
        makeCanonicalLog({
          metric: "eshu_api_http_requests_total",
          role: "eshu_api_admin_read",
        }),
      ),
    ).toEqual([]);
  });
});
