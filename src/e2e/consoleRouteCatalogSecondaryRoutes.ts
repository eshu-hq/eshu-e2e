import { APP_ROUTE_PATHS } from "../appRoutePaths";
import { securityConsoleRoutes } from "./consoleRouteCatalogSecurityRoutes";
import { type ConsoleRoute, liveState } from "./consoleRouteCatalogTypes";
import { getResponse, routeOwnership } from "./consoleRouteResponseOwnership";

// Remaining v2 workspaces in APP_ROUTE_PATHS order (security, infra,
// system). The profile and admin browser-session surfaces are not catalog
// routes in v2; authE2ESurfaceProof proves them separately.
export const secondaryConsoleRoutes: readonly ConsoleRoute[] = [
  ...securityConsoleRoutes,
  {
    path: APP_ROUTE_PATHS.infra,
    label: "Infra",
    area: "infra",
    workspace: "infra",
    workflow: liveState(
      "infra-live-inventory",
      [".cloud-resources-table tbody .cloud-row-open"],
      ["Failed to load:"],
      [
        {
          selector: ".cloud-resources-table tbody td.empty",
          exactText: "No cloud resources have been indexed yet.",
        },
      ],
      routeOwnership(getResponse("/api/v0/cloud/resources")),
    ),
  },
  {
    path: APP_ROUTE_PATHS.system,
    label: "System",
    area: "system",
    workspace: "system",
    workflow: {
      id: "system-live-overview",
      kind: "state",
      anySelectors: [".status-hero"],
      requiredResponses: [getResponse("/api/v0/status/collector-readiness")],
      forbiddenText: "Status is unavailable from this source.",
    },
  },
];
