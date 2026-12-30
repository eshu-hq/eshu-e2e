import type {
  StateWorkflowResponseOwnership,
  WorkflowResponseExpectation,
} from "./consoleRouteCatalogTypes";

type ResponseQuery = Readonly<Record<string, string>>;

export function getResponse(path: string, query?: ResponseQuery): WorkflowResponseExpectation {
  return { path, method: "GET", acceptedStatuses: [200], query };
}

// Every v2 workspace landing is preceded by the browser-session probe
// (eshu-console src/api/liveAdapters.ts, and the feature-map invariant
// request shared by all six workspaces).
export function browserSessionResponse(): WorkflowResponseExpectation {
  return getResponse("/api/v0/auth/browser-session");
}

export function postResponse(path: string): WorkflowResponseExpectation {
  return { path, method: "POST", acceptedStatuses: [200] };
}

export function boundedGetResponse(
  pathPrefix: string,
  pathSuffix: string,
): WorkflowResponseExpectation {
  return { pathPrefix, pathSuffix, method: "GET", acceptedStatuses: [200] };
}

export function routeOwnership(
  ...route: readonly WorkflowResponseExpectation[]
): StateWorkflowResponseOwnership {
  return { route };
}

export function bootstrapOwnership(
  ...bootstrap: readonly WorkflowResponseExpectation[]
): StateWorkflowResponseOwnership {
  return { bootstrap };
}
