# eshu-e2e

End-to-end tests for Eshu sign-in and MCP identity. This repo proves that a
real, freshly booted Eshu stack handles browser sign-in (local accounts,
OIDC, SAML, GitHub, and declarative providers) and MCP access (personal
tokens, GitHub-mapped grants, and OAuth) correctly — including that no
credential or tenant data leaks where it should not.

It does that with two Playwright runners and three small fake identity
providers. The runners drive a browser and the MCP/API surface against a
stack they boot themselves, while the fake providers answer as deterministic
OIDC, SAML, and GitHub counterparties, so no live third-party account is
needed. Pinned JSON files under `contracts/` record what the runners expect
from the API, so a test run never reads another repo's source.

Product documentation lives at <https://docs.geteshu.com/>.

## How it fits together

```mermaid
flowchart LR
  subgraph Runners["Playwright runners (e2e/)"]
    A["runAuthE2E<br/>browser sign-in gate"]
    M["runAuthMcpE2E<br/>MCP identity gate"]
  end
  subgraph Mocks["Mock identity providers (cmd/)"]
    O["mock-oidc-idp"]
    S["mock-saml-idp"]
    G["mock-github"]
  end
  subgraph Stack["Fresh Eshu stack (deploy Compose)"]
    API["eshu-api"]
    MCP["eshu-mcp"]
    UI["Console (v2 workspaces)"]
  end
  A --> UI
  A --> API
  M --> MCP
  M --> API
  API --> O
  API --> S
  API --> G
  C[("contracts/<br/>pinned expectations")] -.-> A
  C -.-> M
```

## What lives here

- `e2e/runAuthE2E.ts` — browser-auth gate runner (setup wizard, local/OIDC/
  declarative-provider sign-in, leakage scans). See `e2e/README-auth-mcp-e2e.md`.
- `e2e/runAuthMcpE2E.ts` — MCP-identity gate runner (personal tokens,
  GitHub-mapped grants, scripted RFC 9728 OAuth, credential-less leakage
  module, opt-in `--module catalog-sweep`).
- `e2e/auth*.ts` and `e2e/*.test.ts` — the runners' modules and their
  Vitest unit tests, which need no stack.
- `e2e/fixtures/` — OIDC static-config and declarative-provider fixtures,
  including the client-secret files the stack mounts.
- `src/` — the small set of Console helpers the runners import (API client
  and envelope, the v2 route catalog in `src/appRoutePaths.ts` plus
  `src/e2e/consoleRouteCatalog*.ts`, and route assertions). The vendored
  route paths list the six v2 workspaces (Atlas `/`, Services, Repositories,
  Security, Infra, System); refresh them by re-copying from the Console.
- `cmd/mock-oidc-idp/`, `cmd/mock-github/`, `cmd/mock-saml-idp/` — the
  synthetic E2E identity providers, published as
  `ghcr.io/eshu-hq/mock-oidc-idp`, `ghcr.io/eshu-hq/mock-github`, and
  `ghcr.io/eshu-hq/mock-saml-idp` by
  `.github/workflows/docker-publish-mocks.yml` from `docker/*.Dockerfile`.
  Each mock's README describes the auth contract it satisfies.
- `scripts/` — live-run wrappers (`run-auth-e2e.sh`, `run-auth-mcp-e2e.sh`),
  Vite runtime bootstraps, baseline verifiers, and their shell unit tests.
- `testdata/golden/auth-mcp-e2e-baseline.json` — the named MCP-suite baseline
  the manifest verifier compares reports against. Treat a baseline change
  as a reviewed claim, and never capture one from a failing run.
- `contracts/` — pinned JSON contracts, each with a `sync` note:
  - `disclosure-contract.v1.json` — the disclosure pattern the catalog
    sweep uses to recognise an explained refusal.
  - `route-policy.v1.json` — catalog-sweep tool/route/class policy derived
    from the upstream tool catalog. Refresh with
    `scripts/refresh-route-policy-contract.sh` and review the diff.
  - `tools.generated.snapshot.json` — byte-exact copy of the upstream HTTP
    tool catalog (`tools.generated.json`, version `v2`, 221 tools) at the
    upstream commit recorded in `route-policy.v1.json`'s `source.commit`.
    This is the HTTP-dispatched catalog the sweep drives; it is not a
    count of every tool an MCP server may register. To re-pin, replace
    this file with the artifact from the new upstream commit, then run
    `scripts/refresh-route-policy-contract.sh contracts/tools.generated.snapshot.json --commit <sha>`.
  - `e2e-prebuilt-images.v1.json` — allowlist for digest-pinned prebuilt
    images in the GitHub Actions path; anything else fails closed.
  - `mock-idp-fidelity.v1.json` — endpoint paths, status codes, and
    claim/JSON/XML keys the Eshu API expects from the three mocks. The Go
    tests under `cmd/mock-*/` assert the live handlers satisfy it.

## Unit tests (no stack required)

```sh
go vet ./... && go test -race ./...
npm ci
npm run typecheck
npm test
bash scripts/test-ci-image-compose.sh
bash scripts/test-run-auth-e2e.sh
bash scripts/test-verify-auth-mcp-e2e-manifest.sh
bash scripts/test-verify-auth-mcp-e2e-sensitivity.sh
bash scripts/test-route-policy-contract.sh
```

Node is pinned in `.nvmrc` (22.22.2).

## Live runs (full stack required)

The live gates boot the real Compose stack from a deploy checkout and drive
it with Playwright. They own that stack's lifecycle — never point them at a
long-lived operator stack.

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

`ESHU_REPO_ROOT` is not required; set it (or `ESHU_GO_ROOT`, from which it
is derived) only for the exact-source CLI build or the CI-image overlay.
The wrappers export absolute fixture paths into `e2e/fixtures/`, which the
deploy Compose mounts for the mock providers. Live browser runs serve the
Console through Vite; set `ESHU_CONSOLE_ROOT` to a Console checkout to
serve its UI. Post-run checks are
`scripts/verify-auth-mcp-e2e-manifest.sh` and
`scripts/verify-auth-mcp-e2e-sensitivity.sh`; recapture the baseline with
`scripts/refresh-auth-mcp-e2e-baseline.sh` only after an intentional,
reviewed step change on a green run.

## Keeping the pins honest

This repo never reads another repo's source at test time. When upstream
changes the runners' expectations — Console routes, fixtures, disclosure
wording, or the tool catalog — re-copy or refresh the pinned file here and
review the diff before committing it. A green run earned by weakening an
assertion is not evidence; fix the stack or the pin, not the gate.
