// Pins the standalone path resolution of both runners: e2e/ sits directly
// under this repo's root, so repoRoot is ONE directory up from this file —
// not two (the monorepo layout had e2e/ under apps/console/, two levels
// below the eshu root, and the extracted runners kept resolving too far).
// A depth regression here silently points the Vite dev server, the compose
// cwd, and the artifact/report paths outside the repo.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  artifactsDir as authArtifactsDir,
  repoGoDir as authRepoGoDir,
  repoRoot as authRepoRoot,
} from "./runAuthE2E.ts";
import {
  artifactsDir as mcpArtifactsDir,
  repoGoDir as mcpRepoGoDir,
  repoRoot as mcpRepoRoot,
} from "./runAuthMcpE2E.ts";

const here = dirname(fileURLToPath(import.meta.url));
const expectedRepoRoot = resolve(here, "..");
const expectedRepoGoDir =
  (process.env.ESHU_GO_ROOT ?? "").trim() || resolve(expectedRepoRoot, "go");

describe("runner path resolution", () => {
  it("runAuthE2E resolves repoRoot to the repository root, one level above e2e/", () => {
    expect(authRepoRoot).toBe(expectedRepoRoot);
    expect(authRepoRoot).not.toBe(resolve(expectedRepoRoot, ".."));
  });

  it("runAuthMcpE2E resolves repoRoot to the repository root, one level above e2e/", () => {
    expect(mcpRepoRoot).toBe(expectedRepoRoot);
    expect(mcpRepoRoot).not.toBe(resolve(expectedRepoRoot, ".."));
  });

  it("both runners resolve artifactsDir under <repoRoot>/e2e-artifacts", () => {
    expect(authArtifactsDir).toBe(resolve(expectedRepoRoot, "e2e-artifacts"));
    expect(mcpArtifactsDir).toBe(resolve(expectedRepoRoot, "e2e-artifacts"));
  });

  it("both runners resolve repoGoDir from ESHU_GO_ROOT or <repoRoot>/go", () => {
    expect(authRepoGoDir).toBe(expectedRepoGoDir);
    expect(mcpRepoGoDir).toBe(expectedRepoGoDir);
  });
});
