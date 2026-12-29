# eshu-e2e

Cross-repo End-to-End runners for Eshu authentication and MCP identity,
extracted from the `eshu` monorepo (the console e2e directory + `scripts/run-auth-*.sh`
at `eshu-hq/eshu@cdeaa674bd`) so they can run against any checkout of the
stack without living inside it.

## What lives here

- `e2e/runAuthE2E.ts` — browser-auth gate runner (setup wizard, local/OIDC/
  declarative-provider sign-in, leakage scans). See `e2e/README-auth-mcp-e2e.md`.
- `e2e/runAuthMcpE2E.ts` — MCP-identity gate runner (personal tokens,
  GitHub-mapped grants, scripted RFC 9728 OAuth, credential-less leakage
  module, opt-in `--module catalog-sweep`).
- `e2e/auth*.ts` — the runners' modules and their Vitest unit tests.
- `e2e/telemetryAssertions.ts` + `e2e/telemetryAssertions.test.ts` — reusable
  OTEL observability assertions (Prometheus `/metrics` 0.0.4 live-series checks,
  W3C `traceparent` propagation, and canonical Eshu JSON log schema + secret-leak
  validation). See [docs/reference/telemetry.md](docs/reference/telemetry.md).
- `e2e/fixtures/` — OIDC static-config and declarative-provider fixtures,
  including the client-secret files the stack mounts.
- `src/` — the small set of console helpers the runners import (API client/
  envelope, route catalog, route assertions), copied verbatim so `../src/...`
  imports keep resolving. Refresh by re-copying from the upstream console app.
- `cmd/mock-oidc-idp/`, `cmd/mock-github/`, `cmd/mock-saml-idp/` — the
  synthetic E2E identity providers (standalone Go module
  `github.com/eshu-hq/eshu-e2e`, local `internal/buildinfo`), published as
  `ghcr.io/eshu-hq/mock-oidc-idp`, `ghcr.io/eshu-hq/mock-github`, and
  `ghcr.io/eshu-hq/mock-saml-idp` by
  `.github/workflows/docker-publish-mocks.yml` from `docker/*.Dockerfile`.
- `scripts/` — live-run wrappers (`run-auth-e2e.sh`, `run-auth-mcp-e2e.sh`),
  Vite-SSR runtime bootstraps, baseline manifest/sensitivity verifiers, and
  their shell unit tests.
- `testdata/golden/auth-mcp-e2e-baseline.json` — the named MCP-suite baseline
  the manifest verifier compares reports against.
- `contracts/` — pinned JSON contracts replacing the former Go-source reads:
  - `disclosure-contract.v1.json` — verbatim pin of the upstream Go
    `catalogSweepDisclosurePattern`/`catalogSweepDisclosureFlags` constants.
  - `route-policy.v1.json` — catalog-sweep tool→route→class policy generated
    from the upstream tool catalog. Each contract carries a `sync` note;
    refresh the route policy with `scripts/refresh-route-policy-contract.sh`.
  - `e2e-prebuilt-images.v1.json` — allowlist for the GitHub Actions
    prebuilt path in `scripts/ci/compose.sh`: any digest-pinned
    `ghcr.io/eshu-hq/*@sha256:<64hex>` image plus the explicitly reviewed
    infra images the deploy E2E compose renders (`postgres:18-alpine`,
    digest-pinned `neo4j:2026-community`). Bare/tag-only GHCR images,
    unapproved Docker Hub images, and local builds fail closed before
    Compose runs (teardown `down` excepted).
  - `mock-idp-fidelity.v1.json` — exact endpoint paths, HTTP status
    codes, and JSON/XML/claim keys the upstream connectors and verifiers
    expect from `mock-github`, `mock-oidc-idp`, and `mock-saml-idp`
    (pinned against `eshu-hq/eshu@a016ad4f7b`). The Go contract tests in
    each `cmd/mock-*/server_test.go` load it and assert the live handlers
    satisfy every entry, so mock drift fails the test.
  - `tools.generated.snapshot.json` — vendored byte-exact copy of the pinned
    upstream tool catalog artifact
    (`go/internal/apicontract/toolcatalog/tools.generated.json` in
    `eshu-hq/eshu` at the commit recorded in `route-policy.v1.json`'s
    `source.commit`, currently `cdeaa674bd`: 221 tools). The contract test
    refreshes against this in-repo snapshot and fails closed if it is
    missing, so no machine-local upstream checkout is ever read. To re-pin,
    replace this file with the artifact extracted from the new upstream
    commit (`git show <sha>:go/internal/apicontract/toolcatalog/tools.generated.json`),
    then run `scripts/refresh-route-policy-contract.sh contracts/tools.generated.snapshot.json --commit <sha>`
    (or pass the SHA positionally / via `ESHU_UPSTREAM_COMMIT`; without an
    explicit commit the refresh preserves the existing `source.commit`).

## Unit tests (no stack required)

```sh
go vet ./... && go test -race ./...   # mock IdP Go unit tests
npm ci
npm run typecheck   # tsc -p e2e/tsconfig.json
npm test            # vitest run (e2e/**/*.test.ts)
bash scripts/test-ci-image-compose.sh
bash scripts/test-run-auth-e2e.sh
bash scripts/test-verify-auth-mcp-e2e-manifest.sh
bash scripts/test-verify-auth-mcp-e2e-sensitivity.sh
bash scripts/test-route-policy-contract.sh
```

Node is pinned in `.nvmrc` (22.22.2).

## Live runs (full stack required)

The live gates boot the real Compose stack from an `eshu-deploy` checkout and
drive it with Playwright:

```sh
export ESHU_DEPLOY_CHECKOUT=/path/to/eshu-deploy   # required (pinned compose)
# The stack runs prebuilt GHCR images from that compose file by default
# (no source build): override with ESHU_IMAGE, ESHU_API_IMAGE,
# ESHU_MCP_IMAGE, ESHU_MOCK_OIDC_IMAGE, or ESHU_MOCK_GITHUB_IMAGE.
# The CLI binary still needs one of:
export ESHU_GO_ROOT=/path/to/eshu/go          # build the exact-source CLI
export ESHU_E2E_ESHU_BINARY=/path/to/eshu     # ...or a prebuilt CLI (executable)
bash scripts/run-auth-e2e.sh
bash scripts/run-auth-mcp-e2e.sh            # full MCP-identity suite
bash scripts/run-auth-mcp-e2e.sh --module catalog-sweep
```

`ESHU_REPO_ROOT` is no longer required. Set it (or `ESHU_GO_ROOT`, from
which it is derived as `${ESHU_GO_ROOT%/go}`) only for the exact-source
CLI build or the CI-image overlay (`ESHU_CI_IMAGES=1`, which reads the
upstream `specs/ci-images.v1.json` ledger); the wrappers call
`eshu_ci_compose_prepare` only when it is explicitly set and run
`docker compose ... up -d --wait` with no `--build`. The API readiness
probe uses `/health` + `/readyz` (the standalone `eshu-api` satellite has
no `/healthz`); MCP keeps `/health`. The OIDC static fixtures ship
here: the wrappers export `ESHU_E2E_OIDC_STATIC_CONFIG_PATH` and
`ESHU_E2E_OIDC_STATIC_CLIENT_SECRET_PATH` (absolute, into
`e2e/fixtures/`), which the deploy compose mounts natively at
`/e2e/oidc-static-config.json` and `/e2e/oidc-static-client-secret`.

Live browser runs serve the console through Vite (`vite.config.ts` here
carries only the `/eshu-api` proxy). Set `ESHU_CONSOLE_ROOT` to a console
checkout to serve its UI, or `ESHU_E2E_VITE_CONFIG` to its vite config.
Post-run verification: `scripts/verify-auth-mcp-e2e-manifest.sh`,
`scripts/verify-auth-mcp-e2e-sensitivity.sh`; recapture the baseline with
`scripts/refresh-auth-mcp-e2e-baseline.sh` after an intentional step change.

## Provenance and syncing

Seeded from `eshu-hq/eshu@cdeaa674bd` (Wave 0D extraction). Comments citing
upstream Go/console paths describe where the asserted behavior lives upstream;
they are documentation, not build inputs — this repo never reads Go source or
the parent monorepo at test time. When upstream changes the runners, fixtures,
disclosure constants, or tool catalog, re-copy/refresh and review the diff.
