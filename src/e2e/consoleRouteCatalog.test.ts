import { describe, expect, it } from "vitest";

import { missingProductionRoutePaths, unknownRoutePaths } from "../appRoutePaths";
import { consoleRoutes } from "./consoleRouteCatalog";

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
