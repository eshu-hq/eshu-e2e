// SPDX-License-Identifier: MIT
// Copyright (c) 2025-2026 eshu-hq

package buildinfo

import (
	"runtime/debug"
	"strings"
)

// Version is injected at build time via ldflags. Source builds default to dev.
var Version = "dev"

// AppVersion returns the normalized application version: a linker-injected
// value wins, then a Go module build-info version, then "dev".
func AppVersion() string {
	info, ok := debug.ReadBuildInfo()
	return normalizeAppVersion(Version, info, ok)
}

func normalizeAppVersion(rawVersion string, info *debug.BuildInfo, ok bool) string {
	version := strings.TrimSpace(rawVersion)
	if version != "" && version != "dev" {
		return version
	}
	if version == "dev" && ok && info != nil {
		moduleVersion := strings.TrimSpace(info.Main.Version)
		if moduleVersion != "" && moduleVersion != "(devel)" {
			return moduleVersion
		}
	}
	if version == "" {
		return "dev"
	}
	return version
}
