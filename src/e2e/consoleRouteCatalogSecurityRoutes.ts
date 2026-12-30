import { APP_ROUTE_PATHS } from "../appRoutePaths";
import { type ConsoleRoute } from "./consoleRouteCatalogTypes";
import { getResponse } from "./consoleRouteResponseOwnership";

// The v2 Security workspace landing. Findings, vulnerabilities, SBOM, and
// dependency views live inside this workspace; the live gate proves the
// landing and its first reads rather than retired v1 route paths.
export const securityConsoleRoutes: readonly ConsoleRoute[] = [
  {
    path: APP_ROUTE_PATHS.security,
    label: "Security",
    area: "security",
    workspace: "security",
    workflow: {
      id: "security-live-workspace",
      kind: "state",
      anySelectors: [".sec-page"],
      requiredResponses: [
        getResponse("/api/v0/security/findings/summary"),
        getResponse("/api/v0/security/findings"),
      ],
      forbiddenSelectors: [".sec-banner-crit"],
    },
  },
];
