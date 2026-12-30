import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { missingProductionRoutePaths, unknownRoutePaths } from "../appRoutePaths";
import { consoleRoutes, type WorkflowResponseExpectation } from "./consoleRouteCatalog";

interface VendoredFeatureMap {
  readonly schema_version: number;
  readonly features: readonly {
    readonly id: string;
    readonly route: string;
    readonly catalog_workflow: string;
    readonly invariants: {
      readonly visible: readonly string[];
      readonly requests: readonly string[];
    };
  }[];
}

function loadVendoredFeatureMap(): {
  readonly raw: string;
  readonly parsed: VendoredFeatureMap;
} {
  const path = resolve(import.meta.dirname, "../../contracts/console-feature-map.v1.yaml");
  const raw = readFileSync(path, "utf8");
  const jsonText = raw
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  return { raw, parsed: JSON.parse(jsonText) as VendoredFeatureMap };
}

const CHROME_ONLY_SELECTORS = [
  ".page-shell",
  ".source-pill.src-connected",
  '[aria-label="Security workbench sections"]',
  '[aria-label="Infrastructure sections"]',
  '[aria-label="System and operations sections"]',
] as const;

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
  readonly retainedPrefixes: readonly string[];
} {
  const workflow = route.workflow;
  if (!workflow || workflow.kind !== "state") {
    return { all: [], routePaths: [], bootstrapPaths: [], retainedPrefixes: [] };
  }
  const routeResponses = workflow.requiredResponses ?? [];
  const bootstrap = workflow.requiredBootstrapResponses ?? [];
  const retained = workflow.retainedDataRequiredResponses ?? [];
  return {
    all: [
      ...routeResponses,
      ...bootstrap,
      ...retained,
      ...(workflow.retainedDataRequiredBootstrapResponses ?? []),
    ],
    routePaths: routeResponses.flatMap((response) => (response.path ? [response.path] : [])),
    bootstrapPaths: bootstrap.flatMap((response) => (response.path ? [response.path] : [])),
    retainedPrefixes: retained.flatMap((response) =>
      response.pathPrefix ? [response.pathPrefix] : [],
    ),
  };
}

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

describe("v2 workspace workflow specs (pinned contracts/console-feature-map.v1.yaml)", () => {
  it("matches every route, workflow id, and invariant request in the vendored Console feature map", () => {
    const { raw, parsed } = loadVendoredFeatureMap();
    expect(raw).toContain("source_repo: eshu-hq/eshu-console");
    expect(raw).toContain("source_path: specs/console-feature-map.v1.yaml");
    expect(raw).toMatch(/source_commit: [0-9a-f]{40}/);
    expect(parsed.schema_version).toBe(1);
    expect(parsed.features).toHaveLength(consoleRoutes.length);

    for (const feature of parsed.features) {
      const route = consoleRoutes.find((candidate) => candidate.path === feature.route);
      expect(route, feature.route).toBeDefined();
      expect(route?.workspace, feature.route).toBe(feature.id);
      expect(route?.workflow?.kind, feature.route).toBe("state");
      expect(route?.workflow?.id, feature.route).toBe(feature.catalog_workflow);
      if (!route?.workflow || route.workflow.kind !== "state") continue;

      const { routePaths, bootstrapPaths } = workflowResponses(route);
      for (const req of feature.invariants.requests) {
        const [method, path] = req.split(" ");
        expect(method, `${feature.route} ${req}`).toBe("GET");
        if (path === "/api/v0/auth/browser-session" || feature.id === "atlas") {
          expect(bootstrapPaths, `${feature.route} ${path}`).toContain(path);
        } else {
          expect(routePaths, `${feature.route} ${path}`).toContain(path);
        }
      }
      if (feature.id === "atlas") {
        expect(routePaths, feature.route).toEqual([]);
      }
    }
  });

  it("uses data-bearing anySelectors, scoped emptyStates, and conditional Security CVE correlation", () => {
    for (const route of consoleRoutes) {
      expect(route.workflow?.kind, route.path).toBe("state");
      if (!route.workflow || route.workflow.kind !== "state") continue;

      expect(route.workflow.anySelectors.length, route.path).toBeGreaterThan(0);
      for (const chrome of CHROME_ONLY_SELECTORS) {
        expect(route.workflow.anySelectors, route.path).not.toContain(chrome);
      }

      const emptyStates = route.workflow.emptyStates ?? [];
      expect(emptyStates.length, `${route.path} emptyStates`).toBeGreaterThan(0);
      for (const empty of emptyStates) {
        expect(empty.selector, route.path).not.toBe(".page-shell div");
        expect(empty.selector, route.path).not.toBe(".page-shell");
        expect(empty.exactText.trim().length, route.path).toBeGreaterThan(0);
      }
    }

    const security = consoleRoutes.find((route) => route.path === "/security");
    expect(security?.workflow?.kind).toBe("state");
    if (security) {
      const { retainedPrefixes } = workflowResponses(security);
      expect(retainedPrefixes).toContain("/api/v0/security/cve/");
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
