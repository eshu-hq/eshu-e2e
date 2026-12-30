// Declarative catalog for the private/live console gate. Aligned to the
// six v2 Console workspaces in src/appRoutePaths.ts (vendored from
// eshu-console): missingProductionRoutePaths and unknownRoutePaths over
// this catalog must both stay empty, which the parity test asserts.

import { primaryConsoleRoutes } from "./consoleRouteCatalogPrimaryRoutes";
import { secondaryConsoleRoutes } from "./consoleRouteCatalogSecondaryRoutes";
import type { ConsoleRoute, NetworkAllowRule } from "./consoleRouteCatalogTypes";

export type {
  CodeGraphWorkflowControls,
  ConsoleAuthMode,
  ConsoleRoute,
  NetworkAllowRule,
  RouteArea,
  RouteWorkflowSpec,
  WorkflowEmptyState,
  WorkflowField,
  WorkflowFollowLink,
  WorkflowResponseExpectation,
  WorkflowTab,
} from "./consoleRouteCatalogTypes";

const routeCatalog: readonly ConsoleRoute[] = [...primaryConsoleRoutes, ...secondaryConsoleRoutes];

export const consoleRoutes: readonly ConsoleRoute[] = routeCatalog.map((route) => ({
  ...route,
  productionPaths: route.productionPaths ?? [route.path],
}));

// Only the exact browser-session fallback handshake is justified. The route
// evaluator matches pathname, method, and status exactly.
export const defaultNetworkAllowList: readonly NetworkAllowRule[] = [
  {
    method: "GET",
    pathname: "/eshu-api/api/v0/auth/browser-session",
    status: 401,
    reason: "no browser-session cookie; configured shared-key fallback follows",
  },
  {
    method: "POST",
    pathname: "/eshu-api/api/v0/auth/browser-session",
    status: 400,
    reason: "all-scope shared key has no tenant context; bearer fallback follows",
  },
];
