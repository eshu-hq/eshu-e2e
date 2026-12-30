import { APP_ROUTE_PATHS } from "../appRoutePaths";
import { type ConsoleRoute, liveState } from "./consoleRouteCatalogTypes";
import {
  boundedGetResponse,
  browserSessionResponse,
  getResponse,
} from "./consoleRouteResponseOwnership";

// Primary v2 workspaces in APP_ROUTE_PATHS order. Selectors, workflow ids,
// and endpoints mirror eshu-console@main (ed998726677311ca7799a68f94edebe849e47ae1):
// specs/console-feature-map.v1.yaml (catalog_workflow + invariants),
// src/api/liveWorkspaces.ts (landing fetchers), and the workspace components
// under src/features/ (Atlas renders in src/App.tsx). Every workspace first
// proves the feature-map visible invariants ".page-shell" and
// ".source-pill.src-connected", then its own workspace surface. Endpoints
// listed under `route` are issued unconditionally on the landing; detail
// reads that only fire once a first row exists sit under `retainedDataRoute`.
export const primaryConsoleRoutes: readonly ConsoleRoute[] = [
  {
    path: APP_ROUTE_PATHS.atlas,
    label: "Atlas",
    area: "atlas",
    workspace: "atlas",
    // App.tsx renders the Atlas as <main className="stage page-shell"> with a
    // .kpi-strip; fetchLiveAtlasGraph issues the six GETs below.
    workflow: liveState(
      "atlas-3d-globe-and-blast-graph",
      [".page-shell", ".source-pill.src-connected", ".page-shell .kpi-strip"],
      ["Live Atlas degraded:"],
      [],
      {
        bootstrap: [browserSessionResponse()],
        route: [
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
      },
    ),
  },
  {
    path: APP_ROUTE_PATHS.services,
    label: "Services",
    area: "services",
    workspace: "services",
    // ServiceStoryWorkspace renders .workspace-scroll > .hero-title in both
    // its populated and empty states; fetchLiveServiceCatalog lands on
    // /api/v0/catalog, then fetchLiveServiceStory reads the first service.
    workflow: liveState(
      "service-story-dossier-and-export",
      [".page-shell", ".source-pill.src-connected", ".workspace-scroll .hero-title"],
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
    // v2): fetchLiveRepositoriesHub lands on the hub reads below, then
    // fetchLiveRepositoryDetail reads story+stats for the selected repo.
    workflow: liveState(
      "repositories-search-and-filters",
      [
        ".page-shell",
        ".source-pill.src-connected",
        ".workspace-scroll .hero-title",
        ".workspace-scroll .data-table",
      ],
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
