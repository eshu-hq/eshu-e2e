// SPDX-License-Identifier: MIT
// Copyright (c) 2025-2026 eshu-hq

package buildinfo

import (
	"fmt"
	"io"
	"strings"
)

// PrintVersionFlag writes "<applicationName> <version>" for a single
// --version or -v argument and reports handled=false otherwise.
func PrintVersionFlag(args []string, stdout io.Writer, applicationName string) (bool, error) {
	if len(args) != 1 {
		return false, nil
	}
	switch args[0] {
	case "--version", "-v":
	default:
		return false, nil
	}
	name := strings.TrimSpace(applicationName)
	if name == "" {
		name = "eshu"
	}
	_, err := fmt.Fprintf(stdout, "%s %s\n", name, AppVersion())
	return true, err
}
