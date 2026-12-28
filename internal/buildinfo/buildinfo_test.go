// SPDX-License-Identifier: MIT
// Copyright (c) 2025-2026 eshu-hq

package buildinfo

import (
	"bytes"
	"runtime/debug"
	"testing"
)

func TestAppVersionDefaultsToDevWhenEmpty(t *testing.T) {
	orig := Version
	Version = "   "
	t.Cleanup(func() { Version = orig })
	if got := AppVersion(); got != "dev" {
		t.Fatalf("AppVersion() = %q, want dev", got)
	}
}

func TestAppVersionPreservesInjectedValue(t *testing.T) {
	orig := Version
	Version = "v0.0.1"
	t.Cleanup(func() { Version = orig })
	if got := AppVersion(); got != "v0.0.1" {
		t.Fatalf("AppVersion() = %q, want v0.0.1", got)
	}
}

func TestNormalizeAppVersion(t *testing.T) {
	module := func(v string) *debug.BuildInfo { return &debug.BuildInfo{Main: debug.Module{Version: v}} }
	cases := []struct {
		name string
		raw  string
		info *debug.BuildInfo
		ok   bool
		want string
	}{
		{"stamped", "v1.0.0", nil, false, "v1.0.0"},
		{"stamped padded", "  v1.0.0  ", nil, false, "v1.0.0"},
		{"dev with module", "dev", module("v2.0.0"), true, "v2.0.0"},
		{"dev with devel", "dev", module("(devel)"), true, "dev"},
		{"dev missing info", "dev", module("v2.0.0"), false, "dev"},
		{"empty", "", nil, false, "dev"},
		{"whitespace", "   ", module("v2.0.0"), true, "dev"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := normalizeAppVersion(tc.raw, tc.info, tc.ok); got != tc.want {
				t.Fatalf("normalizeAppVersion(%q) = %q, want %q", tc.raw, got, tc.want)
			}
		})
	}
}

func TestPrintVersionFlag(t *testing.T) {
	orig := Version
	Version = "v9.8.7"
	t.Cleanup(func() { Version = orig })
	for _, arg := range []string{"--version", "-v"} {
		var buf bytes.Buffer
		handled, err := PrintVersionFlag([]string{arg}, &buf, "eshu-mock-oidc-idp")
		if err != nil || !handled || buf.String() != "eshu-mock-oidc-idp v9.8.7\n" {
			t.Fatalf("PrintVersionFlag(%q) = (%v,%v,%q)", arg, handled, err, buf.String())
		}
	}
	var buf bytes.Buffer
	if handled, err := PrintVersionFlag([]string{"--format", "json"}, &buf, "x"); err != nil || handled || buf.Len() != 0 {
		t.Fatalf("runtime args = (%v,%v,%q)", handled, err, buf.String())
	}
	buf.Reset()
	if handled, err := PrintVersionFlag([]string{"--version"}, &buf, " "); err != nil || !handled || buf.String() != "eshu v9.8.7\n" {
		t.Fatalf("blank name = (%v,%v,%q)", handled, err, buf.String())
	}
}
