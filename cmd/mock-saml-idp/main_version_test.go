// SPDX-License-Identifier: MIT
// Copyright (c) 2025-2026 eshu-hq

package main

import (
	"bytes"
	"strings"
	"testing"

	"github.com/eshu-hq/eshu-sdk/runtimecontract/buildinfo"
)

// TestVersionFlagUsesSDKBuildinfo proves --version reports the
// linker-injected SDK buildinfo version for this binary.
func TestVersionFlagUsesSDKBuildinfo(t *testing.T) {
	original := buildinfo.Version
	buildinfo.Version = "v0.0.0-test"
	t.Cleanup(func() { buildinfo.Version = original })

	var out bytes.Buffer
	handled, err := buildinfo.PrintVersionFlag([]string{"--version"}, &out, appName)
	if err != nil {
		t.Fatalf("PrintVersionFlag error = %v", err)
	}
	if !handled {
		t.Fatal("PrintVersionFlag did not handle --version")
	}
	if got := strings.TrimSpace(out.String()); got != appName+" v0.0.0-test" {
		t.Fatalf("version output = %q, want %q", got, appName+" v0.0.0-test")
	}
}
