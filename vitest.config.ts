import { defineConfig } from "vitest/config";

// Standalone unit-test config for the Auth/MCP E2E runners. The suites are
// pure logic (classification, credential/DSN construction, declarative
// parsing, step recording) exercised without a live stack, so the Node
// environment suffices; live browser runs go through scripts/run-auth-*.sh.
export default defineConfig({
  test: {
    environment: "node",
    include: ["*.test.ts", "e2e/**/*.test.ts", "src/**/*.test.ts"],
  },
});
