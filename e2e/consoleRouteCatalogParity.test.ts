import { describe, expect, it } from "vitest";

import {
  APP_ROUTE_PATHS,
  missingProductionRoutePaths,
  unknownRoutePaths,
  workspaceForPathname,
} from "../src/appRoutePaths.ts";
import { consoleRoutes } from "../src/e2e/consoleRouteCatalog.ts";

describe("v2 console route catalog parity", () => {
  it("covers exactly the six production workspace routes", () => {
    const catalogPaths = consoleRoutes.flatMap(
      (route) => route.productionPaths ?? [route.path],
    );
    expect(Object.values(APP_ROUTE_PATHS)).toEqual([
      "/",
      "/services",
      "/repositories",
      "/security",
      "/infra",
      "/system",
    ]);
    expect(consoleRoutes.map((route) => route.path)).toEqual([
      "/",
      "/services",
      "/repositories",
      "/security",
      "/infra",
      "/system",
    ]);
    expect(missingProductionRoutePaths(catalogPaths)).toEqual([]);
    expect(unknownRoutePaths(catalogPaths)).toEqual([]);
  });

  it("maps legacy deep links to their v2 workspace", () => {
    expect(workspaceForPathname("/")).toBe("atlas");
    expect(workspaceForPathname("/dashboard")).toBe("atlas");
    expect(workspaceForPathname("/service-story")).toBe("services");
    expect(workspaceForPathname("/code-graph")).toBe("repositories");
    expect(workspaceForPathname("/vulnerabilities")).toBe("security");
    expect(workspaceForPathname("/cloud")).toBe("infra");
    expect(workspaceForPathname("/status")).toBe("system");
  });
});
