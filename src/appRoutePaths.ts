// Single production route-path source of truth shared by the App navigation
// layer and the feature-map parity tests.
export const APP_ROUTE_PATHS = Object.freeze({
  atlas: "/",
  services: "/services",
  repositories: "/repositories",
  security: "/security",
  infra: "/infra",
  system: "/system",
} as const);

export type AppRoutePath = (typeof APP_ROUTE_PATHS)[keyof typeof APP_ROUTE_PATHS];
export type WorkspaceId = keyof typeof APP_ROUTE_PATHS;

const PATH_TO_WORKSPACE: Readonly<Record<string, WorkspaceId>> = {
  "/": "atlas",
  "/dashboard": "atlas",
  "/explorer": "atlas",
  "/topology": "atlas",
  "/services": "services",
  "/service-story": "services",
  "/service-report": "services",
  "/catalog": "services",
  "/repositories": "repositories",
  "/code-graph": "repositories",
  "/security": "security",
  "/vulnerabilities": "security",
  "/findings": "security",
  "/sbom": "security",
  "/infra": "infra",
  "/cloud": "infra",
  "/iac": "infra",
  "/images": "infra",
  "/replatforming": "infra",
  "/system": "system",
  "/status": "system",
  "/operations": "system",
  "/collector-readiness": "system",
  "/incidents": "system",
};

export function workspaceForPathname(pathname: string): WorkspaceId {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const direct = PATH_TO_WORKSPACE[normalized];
  if (direct) return direct;
  const firstSegment = `/${normalized.split("/").filter(Boolean)[0] ?? ""}`;
  return PATH_TO_WORKSPACE[firstSegment] ?? "atlas";
}

export function missingProductionRoutePaths(
  catalogPaths: readonly string[],
): readonly AppRoutePath[] {
  const covered = new Set(catalogPaths);
  return Object.values(APP_ROUTE_PATHS).filter((path) => !covered.has(path));
}

export function unknownRoutePaths(catalogPaths: readonly string[]): readonly string[] {
  const known = new Set<string>(Object.values(APP_ROUTE_PATHS));
  return catalogPaths.filter((path) => !known.has(path));
}
