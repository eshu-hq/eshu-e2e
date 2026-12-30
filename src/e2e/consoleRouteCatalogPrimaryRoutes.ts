import { APP_ROUTE_PATHS } from "../appRoutePaths";
import { type ConsoleRoute, liveState } from "./consoleRouteCatalogTypes";
import {
  boundedGetResponse,
  browserSessionResponse,
  getResponse,
} from "./consoleRouteResponseOwnership";

// Primary v2 workspaces in APP_ROUTE_PATHS order. Selectors, workflow ids,
// and endpoints mirror eshu-console@main (ed998726677311ca7799a68f94edebe849e47ae1):
// specs/console-feature-map.v1.yaml (catalog_workflow),
// src/api/liveWorkspaces.ts (landing fetchers), and the workspace components
// under src/features/ (Atlas renders in src/App.tsx).
//
// `anySelectors` uses OR-disjunction semantics in the state workflow runner:
// the first visible selector marks the route populated, enforces
// `retainedDataRoute`, and skips `emptyStates`. Never place always-present
// shell selectors (such as `.page-shell` or `.source-pill.src-connected`) in
// `anySelectors`; every workspace lists only its populated-state surface.
//
// Atlas mounts `liveAtlas` (`fetchLiveAtlasGraph`) at the top-level App shell
// (`src/App.tsx`), so its six GETs fire once during bootstrap rather than on
// client-side route re-entry. The lazy workspaces mount per route, so their
// unconditional landing reads sit under `route` and row-dependent detail reads
// sit under `retainedDataRoute`.
export const primaryConsoleRoutes: readonly ConsoleRoute[] = [
  {
    path: APP_ROUTE_PATHS.atlas,
    label: "Atlas",
    area: "atlas",
    workspace: "atlas",
    // App.tsx mounts fetchLiveAtlasGraph at bootstrap once authenticated, then
    // renders <KnowledgeGlobe> (.globe-canvas) when entities exist or the
    // empty-instance notice when none are observed yet.
    workflow: liveState(
      "atlas-3d-globe-and-blast-graph",
      [".page-shell .globe-canvas"],
      ["Live Atlas degraded:"],
      [
        {
          selector: ".page-shell div:has(> button.icon-btn.primary) > div:first-child",
          exactText: "No graph entities observed yet in this Eshu instance.",
        },
      ],
      {
        bootstrap: [
          browserSessionResponse(),
          getResponse("/api/v0/ecosystem/overview"),
          getResponse("/api/v0/catalog", { limit: "40" }),
          getResponse("/api/v0/ecosystem/dependency-graph", {
            include_edges: "true",
            limit: "35",
          }),
          getResponse("/api/v0/security/posture"),
          getResponse("/api/v0/kubernetes/resources/summary", {
            group_by: "cluster",
            limit: "10",
          }),
          getResponse("/api/v0/incidents", { limit: "12" }),
        ],
        route: [],
      },
    ),
  },
  {
    path: APP_ROUTE_PATHS.services,
    label: "Services",
    area: "services",
    workspace: "services",
    // ServiceStoryWorkspace renders .workspace-scroll .hero-card only when a
    // catalog service is selected (mutually exclusive with loading and the
    // empty-catalog .panel-card). fetchLiveServiceCatalog lands on
    // /api/v0/catalog, then fetchLiveServiceStory reads the first service.
    workflow: liveState(
      "service-story-dossier-and-export",
      [".workspace-scroll .hero-card"],
      ["Unable to load service story:"],
      [
        {
          selector: ".workspace-scroll .panel-card",
          exactText: "No services observed in `/api/v0/catalog` yet.",
        },
      ],
      {
        bootstrap: [browserSessionResponse()],
        route: [getResponse("/api/v0/catalog", { limit: "100" })],
        retainedDataRoute: [boundedGetResponse("/api/v0/services/", "/story")],
      },
    ),
  },
  {
    path: APP_ROUTE_PATHS.repositories,
    label: "Repositories",
    area: "repositories",
    workspace: "repositories",
    // RepositoriesWorkspace renders detail in place (no /source sub-route in
    // v2): table body rows (.workspace-scroll .data-table tbody tr) appear
    // only when repositories exist, mutually exclusive with the empty-filter
    // .panel-card. fetchLiveRepositoryDetail reads story+stats for the first
    // selected repo.
    workflow: liveState(
      "repositories-search-and-filters",
      [".workspace-scroll .data-table tbody tr"],
      ["Live repositories unavailable:"],
      [
        {
          selector: ".workspace-scroll .panel-card",
          exactText: "No repositories match the current filter.",
        },
      ],
      {
        bootstrap: [browserSessionResponse()],
        route: [
          getResponse("/api/v0/repositories", { limit: "100" }),
          getResponse("/api/v0/repositories/language-inventory", { limit: "50" }),
          getResponse("/api/v0/security/posture"),
        ],
        retainedDataRoute: [
          boundedGetResponse("/api/v0/repositories/", "/story"),
          boundedGetResponse("/api/v0/repositories/", "/stats"),
        ],
      },
    ),
  },
];
