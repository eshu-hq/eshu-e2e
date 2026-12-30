# Security policy

## Reporting a vulnerability

Please report suspected vulnerabilities privately through GitHub Security
Advisories rather than opening a public issue:

- For this repository (runners, mock providers, contracts):
  <https://github.com/eshu-hq/eshu-e2e/security/advisories/new>
- For the Eshu platform itself:
  <https://github.com/eshu-hq/eshu/security/advisories/new>

Include enough detail to reproduce the issue: the component, the steps,
and what an attacker gains. Because this repo is a test surface, please say
clearly whether the issue affects only a synthetic fixture (for example a
mock identity provider) or could reach a real deployment.

## Scope notes

The mock identity providers under `cmd/mock-*/` are test-only fixtures with
synthetic identities and no credential checks by design. Never deploy them
outside an E2E stack, and never reuse their keys or secrets anywhere else.

## Supported versions

This repository tracks `main`; fixes land on `main` and there are no
separately maintained release branches.
