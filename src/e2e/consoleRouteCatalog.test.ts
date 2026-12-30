import { describe, expect, it } from "vitest";

import { missingProductionRoutePaths, unknownRoutePaths } from "../appRoutePaths";
import { consoleRoutes, type WorkflowResponseExpectation } from "./consoleRouteCatalog";

describe("consoleRouteCatalog (v2 parity)", () => {
  it("covers every production path and names no unknown path", () => {
    const catalogPaths = consoleRoutes.flatMap(
      (route) => route.productionPaths ?? [route.path],
    );
    expect(missingProductionRoutePaths(catalogPaths)).toEqual([]);
    expect(unknownRoutePaths(catalogPaths)).toEqual([]);
    expect(consoleRoutes).toHaveLength(6);
    expect(consoleRoutes.every((route) => route.workspace === route.area)).toBe(true);
  });
});

// Mirrors eshu-console@main specs/console-feature-map.v1.yaml: catalog_workflow
// id, visible invariants, and the non-auth invariant request per workspace.
// The endpoint itself must come from src/api/liveWorkspaces.ts (issued on the
// workspace landing, not only after a selection).
const V2_WORKSPACES: Readonly<
  Record<string, { readonly workflowId: string; readonly landingEndpoint: string }>
> = {
  "/": { workflowId: "atlas-3d-globe-and-blast-graph", landingEndpoint: "/api/v0/ecosystem/overview" },
  "/services": { workflowId: "service-story-dossier-and-export", landingEndpoint: "/api/v0/catalog" },
  "/repositories": {
    workflowId: "repositories-search-and-filters",
    landingEndpoint: "/api/v0/repositories",
  },
  "/security": {
    workflowId: "security-command-and-cve-correlation",
    landingEndpoint: "/api/v0/security/posture",
  },
  "/infra": {
    workflowId: "infra-k8s-containers-replatforming",
    landingEndpoint: "/api/v0/kubernetes/resources",
  },
  "/system": { workflowId: "system-pipeline-and-oncall", landingEndpoint: "/api/v0/status/operations" },
};

const RETIRED_V1 = [
  "dashboard-atlas-panel",
  "gcanvas",
  ".tbl",
  "t-name",
  "Repository view",
  "repo-source-page",
  "workspace-page",
  "sec-page",
  "sec-banner",
  "cloud-resources-table",
  "status-hero",
  "src-err",
  "async-guard-error",
  "/api/v0/entities/resolve",
  "/api/v0/impact/entity-map",
  "/api/v0/security/findings",
  "No graph entities are available from the live model yet.",
  "No catalog entries from this source.",
  "No cloud resources have been indexed yet.",
  "Status is unavailable from this source.",
] as const;

function workflowResponses(route: (typeof consoleRoutes)[number]): {
  readonly all: readonly WorkflowResponseExpectation[];
  readonly routePaths: readonly string[];
  readonly bootstrapPaths: readonly string[];
} {
  const workflow = route.workflow;
  if (!workflow || workflow.kind !== "state") return { all: [], routePaths: [], bootstrapPaths: [] };
  const routeResponses = workflow.requiredResponses ?? [];
  const bootstrap = workflow.requiredBootstrapResponses ?? [];
  return {
    all: [
      ...routeResponses,
      ...bootstrap,
      ...(workflow.retainedDataRequiredResponses ?? []),
      ...(workflow.retainedDataRequiredBootstrapResponses ?? []),
    ],
    routePaths: routeResponses.flatMap((response) => (response.path ? [response.path] : [])),
    bootstrapPaths: bootstrap.flatMap((response) => (response.path ? [response.path] : [])),
  };
}

describe("v2 workspace workflow specs (eshu-console@main)", () => {
  it("names the feature-map workflow, shell invariants, and landing endpoint per workspace", () => {
    for (const route of consoleRoutes) {
      const expected = V2_WORKSPACES[route.path];
      expect(expected, route.path).toBeDefined();
      expect(route.workflow?.kind, route.path).toBe("state");
      expect(route.workflow?.id, route.path).toBe(expected?.workflowId);
      if (!route.workflow || route.workflow.kind !== "state") continue;
      expect(route.workflow.anySelectors, route.path).toContain(".page-shell");
      expect(route.workflow.anySelectors, route.path).toContain(".source-pill.src-connected");
      const { routePaths, bootstrapPaths } = workflowResponses(route);
      expect(bootstrapPaths, route.path).toContain("/api/v0/auth/browser-session");
      expect(routePaths, route.path).toContain(expected?.landingEndpoint);
    }
  });

  it("issues only GET expectations and no retired v1 selector, endpoint, or copy", () => {
    for (const route of consoleRoutes) {
      const { all } = workflowResponses(route);
      expect(all.length, route.path).toBeGreaterThan(0);
      expect(all.every((response) => response.method === "GET"), route.path).toBe(true);
      const exactPaths = all.flatMap((response) => (response.path ? [response.path] : []));
      expect(exactPaths, route.path).not.toContain("/api/v0/cloud/resources");
    }
    const serialized = JSON.stringify(consoleRoutes.map((route) => route.workflow));
    for (const retired of RETIRED_V1) {
      expect(serialized).not.toContain(retired);
    }
  });
});
