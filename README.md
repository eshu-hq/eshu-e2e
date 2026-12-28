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
- `e2e/fixtures/` — OIDC static-config and declarative-provider fixtures,
  including the client-secret files the stack mounts.
- `src/` — the small set of console helpers the runners import (API client/
  envelope, route catalog, route assertions), copied verbatim so `../src/...`
  imports keep resolving. Refresh by re-copying from the upstream console app.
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
npm ci
npm run typecheck   # tsc -p e2e/tsconfig.json
npm test            # vitest run (e2e/**/*.test.ts)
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
export ESHU_DEPLOY_CHECKOUT=/path/to/eshu-deploy   # required
# The stack builds Eshu images from an upstream checkout, so one of these
# is required (ESHU_GO_ROOT is <root>/go; ESHU_REPO_ROOT is derived from it
# as ${ESHU_GO_ROOT%/go} when unset):
export ESHU_GO_ROOT=/path/to/eshu/go
# ...or name the checkout root explicitly:
export ESHU_REPO_ROOT=/path/to/eshu
# A prebuilt CLI may replace the exact-source build (must be executable):
export ESHU_E2E_ESHU_BINARY=/path/to/eshu
bash scripts/run-auth-e2e.sh
bash scripts/run-auth-mcp-e2e.sh            # full MCP-identity suite
bash scripts/run-auth-mcp-e2e.sh --module catalog-sweep
```

`ESHU_REPO_ROOT` must be the upstream `eshu` checkout root (the tree
holding `Dockerfile` and `specs/ci-images.v1.json`) — the wrappers refuse to
run compose builds anchored at this e2e repo. The OIDC static fixtures ship
here: the wrappers export `ESHU_E2E_OIDC_STATIC_CONFIG_PATH` (absolute,
into `e2e/fixtures/`) and pass
`e2e/fixtures/docker-compose.e2e-fixtures.override.yaml`, which remounts
the client-secret fixture from this repo over the deploy file's hardcoded
`./apps/console/...` path.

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
