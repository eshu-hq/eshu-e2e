import { APP_ROUTE_PATHS } from "../appRoutePaths";
import { type ConsoleRoute, liveState } from "./consoleRouteCatalogTypes";
import {
  boundedGetResponse,
  browserSessionResponse,
  getResponse,
} from "./consoleRouteResponseOwnership";

// The v2 Security workspace landing, mirroring eshu-console@main
// (ed998726677311ca7799a68f94edebe849e47ae1): SecurityWorkspace issues the
// nine unconditional GETs below, and enables the "Export CVE Brief (MD)"
// primary button (`.workspace-scroll .icon-btn.primary:not([disabled])`)
// only once `activeCve` resolves from `GET /api/v0/security/cve/:id/correlation`.
// Gating `anySelectors` on that enabled data-bearing control ensures
// `retainedDataRoute` is proved whenever CVE correlation is loaded while
// clean or non-CVE stacks pass explicitly through `emptyStates`.
export const securityConsoleRoutes: readonly ConsoleRoute[] = [
  {
    path: APP_ROUTE_PATHS.security,
    label: "Security",
    area: "security",
    workspace: "security",
    workflow: liveState(
      "security-command-and-cve-correlation",
      [".workspace-scroll .icon-btn.primary:not([disabled])"],
      ["Live security endpoints unavailable:"],
      [
        {
          selector: ".workspace-scroll .panel-title",
          exactText: "Top Ranked Remediation Actions (0 candidates)",
        },
        {
          selector: ".workspace-scroll .icon-btn.primary[disabled]",
          exactText: "Export CVE Brief (MD)",
        },
      ],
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
        retainedDataRoute: [
          boundedGetResponse("/api/v0/security/cve/", "/correlation"),
        ],
      },
    ),
  },
];
