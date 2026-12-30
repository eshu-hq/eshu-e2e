import { describe, expect, it } from "vitest";

import {
  APP_ROUTE_PATHS,
  missingProductionRoutePaths,
  unknownRoutePaths,
  workspaceForPathname,
} from "./appRoutePaths";

describe("appRoutePaths (v2 workspaces)", () => {
  it("lists exactly the six production workspace paths", () => {
    expect(Object.values(APP_ROUTE_PATHS)).toEqual([
      "/",
      "/services",
      "/repositories",
      "/security",
      "/infra",
      "/system",
    ]);
  });

  it("reports missing and unknown paths symmetrically", () => {
    expect(missingProductionRoutePaths(["/"])).toEqual([
      "/services",
      "/repositories",
      "/security",
      "/infra",
      "/system",
    ]);
    expect(unknownRoutePaths(["/retired-v1-route"])).toEqual(["/retired-v1-route"]);
    expect(unknownRoutePaths(Object.values(APP_ROUTE_PATHS))).toEqual([]);
  });

  it("maps legacy deep links and nested paths to a workspace", () => {
    expect(workspaceForPathname("/cloud")).toBe("infra");
    expect(workspaceForPathname("/repositories/example/source")).toBe("repositories");
    expect(workspaceForPathname("/unmapped")).toBe("atlas");
  });
});
