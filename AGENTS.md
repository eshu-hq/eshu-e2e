# Eshu E2E Agent Rules

This repo holds the cross-repo Auth/MCP E2E runners extracted from the
`eshu` monorepo. Treating it as a production proof surface:

- Accuracy first. The runners are gates: never weaken an assertion, swallow a
  failure, or add a silent fallback to make a run green. A baseline bump
  (`testdata/golden/auth-mcp-e2e-baseline.json`) is a reviewed claim — review
  the diff, and never capture it from a red run.
- This repo never reads Go source or the parent monorepo at test time.
  Upstream-derived expectations live in pinned contracts under `contracts/`
  (each carries a `sync` note). Refresh them deliberately
  (`scripts/refresh-route-policy-contract.sh`) and review the diff.
- `src/` holds verbatim copies of console helpers the runners import. Change
  them only by re-copying from upstream or with a recorded reason; keep
  `../src/...` imports resolving.
- Live runs need the stack: `ESHU_DEPLOY_CHECKOUT` (required), plus either
  `ESHU_GO_ROOT` (builds the exact-source CLI) or `ESHU_E2E_ESHU_BINARY`
  (prebuilt CLI, must be executable — the wrappers fail closed otherwise).
  The stack itself runs prebuilt GHCR images from the pinned deploy
  compose (overridable via `ESHU_IMAGE`/`ESHU_API_IMAGE`/`ESHU_MCP_IMAGE`/
  `ESHU_MOCK_OIDC_IMAGE`/`ESHU_MOCK_GITHUB_IMAGE`) with no `--build`, so
  `ESHU_REPO_ROOT` is NOT required; set it (derived as
  `${ESHU_GO_ROOT%/go}`) only for the CLI build or the CI-image overlay.
  The mock IdPs live here (`cmd/mock-*`, published to
  `ghcr.io/eshu-hq/mock-*`) — keep them dependency-free of upstream
  `eshu/go/internal`. Fixtures ship here: the wrappers export
  absolute `ESHU_E2E_OIDC_STATIC_CONFIG_PATH` /
  `ESHU_E2E_OIDC_STATIC_CLIENT_SECRET_PATH` into `e2e/fixtures/`, which the
  deploy compose mounts natively. Never point a
  live gate at a long-lived operator stack — the suites own a fresh
  stack's lifecycle by design.
- A bug fix starts with a failing unit test (Vitest under `e2e/` or a shell
  test under `scripts/test-*.sh`) before the fix.
- Run the full unit surface before handing back: `go vet ./...`,
  `go test -race ./...`, `npm ci`, `npm run typecheck`, `npm test`, and
  every `bash scripts/test-*.sh` listed in `.github/workflows/ci.yml`.
  Use `rg`/`rg --files`, never `grep`/`find`.
- Keep `LICENSE` intact. Do not commit `node_modules/` or `e2e-artifacts/`.
