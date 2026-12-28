# Buildinfo

## Purpose

`buildinfo` is the single source for the version string reported by the
mock IdP binaries in this repo (`cmd/mock-oidc-idp`, `cmd/mock-github`,
`cmd/mock-saml-idp`). It is a standalone copy of the upstream
`eshu-hq/eshu/go/internal/buildinfo` contract, without the eshu-sdk alias,
so this module has zero imports from `github.com/eshu-hq/eshu/go/internal`.

## Exported surface

- `Version` — package-level `var` defaulting to `"dev"`. Overridden at build
  time via `-ldflags "-X github.com/eshu-hq/eshu-e2e/internal/buildinfo.Version=<value>"`.
- `AppVersion() string` — linker-injected value first, then a
  non-`"(devel)"` Go main-module version, then `"dev"`.
- `PrintVersionFlag(args, stdout, applicationName)` — prints
  `<applicationName> <version>` for a single `--version`/`-v` argument;
  returns `handled=false` for normal runtime arguments.

See `doc.go` for the godoc contract.

## Dependencies

Standard library only (`fmt`, `io`, `runtime/debug`, `strings`).

## Gotchas / invariants

- `Version` must only be written via `-ldflags`; an incorrect module path
  silently leaves it at `"dev"`.
- `PrintVersionFlag` handles exactly one argument; binaries call it at the
  top of `main` so version probes never open a listener.
