import { APP_ROUTE_PATHS } from "../appRoutePaths";
import { securityConsoleRoutes } from "./consoleRouteCatalogSecurityRoutes";
import { type ConsoleRoute, liveState } from "./consoleRouteCatalogTypes";
import { browserSessionResponse, getResponse } from "./consoleRouteResponseOwnership";

// Remaining v2 workspaces in APP_ROUTE_PATHS order (security, infra,
// system), mirroring eshu-console@main
// (ed998726677311ca7799a68f94edebe849e47ae1). The profile and admin
// browser-session surfaces are not catalog routes in v2;
// authE2ESurfaceProof proves them separately.
export const secondaryConsoleRoutes: readonly ConsoleRoute[] = [
  ...securityConsoleRoutes,
  {
    path: APP_ROUTE_PATHS.infra,
    label: "Infra",
    area: "infra",
    workspace: "infra",
    // InfraK8sWorkspace renders workload table rows
    // (.workspace-scroll .data-table tbody tr) when Kubernetes workloads are
    // present, mutually exclusive with the empty-filter .panel-card.
    // fetchLiveInfraWorkbench issues the six GETs below (cloud inventory is
    // the summary read, never the bare /api/v0/cloud/resources list).
    workflow: liveState(
      "infra-k8s-containers-replatforming",
      [".workspace-scroll .data-table tbody tr"],
      ["Live infrastructure endpoints unavailable:"],
      [
        {
          selector: ".workspace-scroll .panel-card",
          exactText: "No workloads match the selected cluster/kind filters.",
        },
      ],
      {
        bootstrap: [browserSessionResponse()],
        route: [
          getResponse("/api/v0/kubernetes/resources/summary", {
            group_by: "cluster",
            limit: "20",
          }),
          getResponse("/api/v0/kubernetes/resources/summary", {
            group_by: "kind",
            limit: "30",
          }),
          getResponse("/api/v0/kubernetes/resources", { limit: "60" }),
          getResponse("/api/v0/images", { limit: "40" }),
          getResponse("/api/v0/cloud/resources/summary", {
            group_by: "resource_type",
            limit: "20",
          }),
          getResponse("/api/v0/replatforming/posture"),
        ],
      },
    ),
  },
  {
    path: APP_ROUTE_PATHS.system,
    label: "System",
    area: "system",
    workspace: "system",
    // SystemWorkspace renders collector fleet rows
    // (.workspace-scroll .data-table tbody tr) when collectors are reported,
    // or the zero-collector summary in .workspace-scroll .kpi-sub on a clean
    // stack. fetchLiveSystemWorkbench issues the five GETs below.
    workflow: liveState(
      "system-pipeline-and-oncall",
      [".workspace-scroll .data-table tbody tr"],
      ["Live system operations unavailable:"],
      [
        {
          selector: ".workspace-scroll .kpi-sub",
          exactText: "0 fresh · 0 catching up · 0 stalled (sum = 0)",
        },
      ],
      {
        bootstrap: [browserSessionResponse()],
        route: [
          getResponse("/api/v0/status/operations", { limit: "50" }),
          getResponse("/api/v0/status/collector-readiness", { limit: "50" }),
          getResponse("/api/v0/incidents/oncall", { limit: "50" }),
          getResponse("/api/v0/auth/providers"),
          getResponse("/api/v0/ecosystem/overview"),
        ],
      },
    ),
  },
];
