import { describe, expect, it } from "vitest";

// @ts-expect-error importing the config under test from the repo root
import config from "./vitest.config.ts";

describe("vitest.config", () => {
  it("runs unit tests from both the e2e runners and the vendored src helpers", () => {
    const include = (config as { test?: { include?: string[] } }).test?.include ?? [];
    expect(include).toContain("e2e/**/*.test.ts");
    expect(include).toContain("src/**/*.test.ts");
    expect(include).toContain("*.test.ts");
  });
});
