import { APP_ROUTE_PATHS } from "../appRoutePaths";
import { type ConsoleRoute, liveState } from "./consoleRouteCatalogTypes";
import {
  bootstrapOwnership,
  getResponse,
  postResponse,
} from "./consoleRouteResponseOwnership";

const atlasOwnership = {
  bootstrap: [getResponse("/api/v0/catalog"), getResponse("/api/v0/repositories")],
  retainedDataBootstrap: [
    postResponse("/api/v0/entities/resolve"),
    postResponse("/api/v0/impact/entity-map"),
  ],
} as const;

// Primary v2 workspaces in APP_ROUTE_PATHS order. Each entry is the
// workspace landing the v2 Console serves; legacy v1 deep links map to
// these workspaces via workspaceForPathname (src/appRoutePaths.ts).
export const primaryConsoleRoutes: readonly ConsoleRoute[] = [
  {
    path: APP_ROUTE_PATHS.atlas,
    label: "Atlas",
    area: "atlas",
    workspace: "atlas",
    workflow: liveState(
      "atlas-live",
      [".dashboard-atlas-panel .gcanvas-svg"],
      [],
      [
        {
          selector: ".dashboard-atlas-panel .gcanvas .empty",
          exactText: "No graph entities are available from the live model yet.",
        },
      ],
      atlasOwnership,
    ),
  },
  {
    path: APP_ROUTE_PATHS.services,
    label: "Services",
    area: "services",
    workspace: "services",
    workflow: liveState(
      "services-live-table",
      [".tbl tbody .t-name"],
      [],
      [
        {
          selector: ".tbl tbody td.empty",
          exactText: "No catalog entries from this source.",
        },
      ],
      bootstrapOwnership(getResponse("/api/v0/catalog")),
    ),
  },
  {
    path: APP_ROUTE_PATHS.repositories,
    label: "Repositories",
    area: "repositories",
    workspace: "repositories",
    workflow: {
      id: "repositories-source-workspace-retained-routes",
      kind: "repositoryDetails",
      firstUsefulSelector: '[role="group"][aria-label="Repository view"]',
      sourceLinkSelector: 'a[href^="/repositories/"][href$="/source"]',
      sourceOutcomeSelector: ".repo-source-page .tbl tbody tr",
      workspaceOutcomeSelector:
        '.workspace-page [aria-label="Truth and freshness"], .workspace-page [aria-label="Service Atlas"]',
    },
  },
];
