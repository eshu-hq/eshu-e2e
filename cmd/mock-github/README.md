# mock-github

## Purpose

`mock-github` is a minimal, self-contained stand-in for github.com's OAuth2
web-application flow and REST identity endpoints. It exists only to give the
auth/MCP E2E stack a deterministic, credential-free GitHub
counterparty, so that suite can prove Eshu's `githublogin` package end-to-end
without depending on a live GitHub App or GitHub Enterprise Server instance.

## Ownership boundary

This binary owns exactly the endpoint set
the endpoint set the Eshu API's GitHub login connector calls, plus the
unauthenticated reachability probe the admin console's Test-connection
button uses. It does not own GitHub OAuth client behaviour, provider-config storage, the org/team-to-role mapping, or browser session issuance — those live in the Eshu API.
It has no client registry, no persistence, and no credential check: every
login gets the one identity this process was started with.

## Entry points

- `main` and `run` in `cmd/mock-github/main.go`; single-process binary, no
  subcommands
- `eshu-mock-github --version` prints the build-time version through
  `buildinfo.PrintVersionFlag` before opening a listener
- `Server.Mux` (`server.go`) mounts the seven HTTP handlers: `GET
  /login/oauth/authorize`, `POST /login/oauth/access_token`, `GET /user`,
  `GET /user/emails`, `GET /user/memberships/orgs`, `GET /user/teams`, `GET /`

## Configuration

Environment variables read by `configFromEnv` (`main.go`). Unlike
`mock-oidc-idp`'s `MOCK_OIDC_ISSUER_URL`, none is required — this mock never
echoes a caller-supplied issuer/audience back to itself.

| Variable | Default | Purpose |
| --- | --- | --- |
| `MOCK_GITHUB_LISTEN_ADDR` | `0.0.0.0:8080` | HTTP listen address. |
| `MOCK_GITHUB_LOGIN` | `e2e-github-user` | The `login` field of `GET /user`. |
| `MOCK_GITHUB_USER_ID` | `1001` | The numeric `id` field of `GET /user`. |
| `MOCK_GITHUB_EMAIL` | `e2e-github-user@example.test` | The verified primary email `GET /user/emails` returns. |
| `MOCK_GITHUB_ORG` | `eshu-e2e-org` | The org `GET /user/memberships/orgs` reports an ACTIVE membership in. |
| `MOCK_GITHUB_TEAMS` | `eshu-e2e-org/platform-team` | Comma-separated `org/slug` pairs `GET /user/teams` returns. |

## Telemetry

The binary does not register OTEL providers or `eshu_dp_*` metrics; it logs
through the standard library `log/slog` package to stderr, matching
`mock-oidc-idp`'s precedent: a synthetic test fixture with no database and no
production telemetry contract does not need the runtime OTEL bootstrap.

## Gotchas / invariants

- single identity, no login form: `/login/oauth/authorize` redirects to
  `redirect_uri` immediately with a fresh one-time code
- `/login/oauth/access_token` ALWAYS returns HTTP 200, even for an unknown or
  reused code — it responds with a non-empty `error` field instead, matching real GitHub's documented behaviour. The Eshu API's GitHub connector treats the `error` field, not the status code, as the failure signal.
- `GET /user`, `/user/emails`, `/user/memberships/orgs`, and `/user/teams`
  all require `Authorization: Bearer mock-github-token` (the one fixed opaque
  token every successful exchange returns) and 401 otherwise
- `GET /user/memberships/orgs` and `GET /user/teams` return their fixture
  data only on page 1 (or when `page` is unset); any later page is empty, so
  the connector's pagination loop naturally terminates after one page
- `GET /` requires no authentication, matching real `api.github.com`'s root
  and the Eshu API's provider connection-test probe
- issued codes are one-time use, held in an in-memory map guarded by a mutex;
  restarting the process discards all outstanding codes

## Performance & observability evidence

This binary is a **test-only** mock GitHub counterparty: it is built solely
for the auth/MCP E2E stack (`docker-compose.e2e.yaml`) and is
deliberately kept out of the released production image, mirroring
`mock-oidc-idp`.

## Related docs

- Docker Compose deployment: `docs/run-locally/docker-compose.md` in the sibling `eshu-hq/eshu-deploy` repo (the Compose stack that runs this mock lives there, not in this repo)
- The Eshu API's GitHub login contract — the endpoint set and response
  shapes (`githubUser`, `githubEmail`, `githubOrgMembership`, `githubTeam`)
  this mock's handlers satisfy
