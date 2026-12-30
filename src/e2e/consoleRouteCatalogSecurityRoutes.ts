import { APP_ROUTE_PATHS } from "../appRoutePaths";
import { type ConsoleRoute, liveState } from "./consoleRouteCatalogTypes";
import { browserSessionResponse, getResponse } from "./consoleRouteResponseOwnership";

// The v2 Security workspace landing, mirroring eshu-console@main
// (ed998726677311ca7799a68f94edebe849e47ae1): SecurityWorkspace renders the
// tab list labelled "Security workbench sections", and
// fetchLiveSecurityWorkbench issues the nine unconditional GETs below.
// fetchLiveCveCorrelation only fires when a finding carries a CVE-* id, so it
// is intentionally omitted from the landing state spec (a clean stack with
// zero CVE findings must still pass).
export const securityConsoleRoutes: readonly ConsoleRoute[] = [
  {
    path: APP_ROUTE_PATHS.security,
    label: "Security",
    area: "security",
    workspace: "security",
    workflow: liveState(
      "security-command-and-cve-correlation",
      ['[aria-label="Security workbench sections"]'],
      ["Live security endpoints unavailable:"],
      [],
      {
        bootstrap: [browserSessionResponse()],
        route: [
          getResponse("/api/v0/security/posture"),
          getResponse("/api/v0/security/remediation/top-actions", { limit: "25" }),
          getResponse("/api/v0/security/compute-posture/summary"),
          getResponse("/api/v0/supply-chain/impact/findings", {
            impact_status: "affected_exact",
            limit: "50",
          }),
          getResponse("/api/v0/security/toxic-combinations", { limit: "30" }),
          getResponse("/api/v0/supply-chain/code-scanning/alerts", { limit: "30" }),
          getResponse("/api/v0/supply-chain/secret-scanning/alerts", { limit: "30" }),
          getResponse("/api/v0/security/network/security-groups", { limit: "30" }),
          getResponse("/api/v0/security/trusted-advisor/checks/summary"),
        ],
      },
    ),
  },
];
