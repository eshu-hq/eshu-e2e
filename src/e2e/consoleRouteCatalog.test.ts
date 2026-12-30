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

// Mirrors eshu-console@main specs/console-feature-map.v1.yaml and
// src/api/liveWorkspaces.ts / src/App.tsx: each workspace's catalog_workflow
// id, populated-only surface selector (never always-present shell selectors
// like .page-shell or .source-pill.src-connected that would short-circuit
// anySelectors and hide emptyStates), and unconditional landing endpoint
// ownership (bootstrap for top-level Atlas, route for lazy workspaces).
const V2_WORKSPACES: Readonly<
  Record<
    string,
    {
      readonly workflowId: string;
      readonly populatedSelector: string;
      readonly landingEndpoint: string;
      readonly landingPhase: "bootstrap" | "route";
    }
  >
> = {
  "/": {
    workflowId: "atlas-3d-globe-and-blast-graph",
    populatedSelector: ".page-shell .globe-canvas",
    landingEndpoint: "/api/v0/ecosystem/overview",
    landingPhase: "bootstrap",
  },
  "/services": {
    workflowId: "service-story-dossier-and-export",
    populatedSelector: ".workspace-scroll .hero-card",
    landingEndpoint: "/api/v0/catalog",
    landingPhase: "route",
  },
  "/repositories": {
    workflowId: "repositories-search-and-filters",
    populatedSelector: ".workspace-scroll .data-table tbody tr",
    landingEndpoint: "/api/v0/repositories",
    landingPhase: "route",
  },
  "/security": {
    workflowId: "security-command-and-cve-correlation",
    populatedSelector: '[aria-label="Security workbench sections"]',
    landingEndpoint: "/api/v0/security/posture",
    landingPhase: "route",
  },
  "/infra": {
    workflowId: "infra-k8s-containers-replatforming",
    populatedSelector: ".workspace-scroll .data-table tbody tr",
    landingEndpoint: "/api/v0/kubernetes/resources",
    landingPhase: "route",
  },
  "/system": {
    workflowId: "system-pipeline-and-oncall",
    populatedSelector: '[aria-label="System and operations sections"]',
    landingEndpoint: "/api/v0/status/operations",
    landingPhase: "route",
  },
};

const SHELL_ONLY_SELECTORS = [".page-shell", ".source-pill.src-connected"] as const;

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
  it("names populated workspace selectors, never shell-only selectors, and pins bootstrap vs route ownership", () => {
    for (const route of consoleRoutes) {
      const expected = V2_WORKSPACES[route.path];
      expect(expected, route.path).toBeDefined();
      expect(route.workflow?.kind, route.path).toBe("state");
      expect(route.workflow?.id, route.path).toBe(expected?.workflowId);
      if (!route.workflow || route.workflow.kind !== "state" || !expected) continue;
      for (const shellSelector of SHELL_ONLY_SELECTORS) {
        expect(route.workflow.anySelectors, route.path).not.toContain(shellSelector);
      }
      expect(route.workflow.anySelectors, route.path).toEqual([expected.populatedSelector]);
      const { routePaths, bootstrapPaths } = workflowResponses(route);
      expect(bootstrapPaths, route.path).toContain("/api/v0/auth/browser-session");
      if (expected.landingPhase === "bootstrap") {
        expect(bootstrapPaths, route.path).toContain(expected.landingEndpoint);
        expect(routePaths, route.path).toEqual([]);
      } else {
        expect(routePaths, route.path).toContain(expected.landingEndpoint);
      }
    }

    const security = consoleRoutes.find((route) => route.path === "/security");
    expect(security?.workflow?.kind).toBe("state");
    if (security?.workflow?.kind === "state") {
      expect(security.workflow.retainedDataRequiredResponses ?? []).toEqual([]);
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
