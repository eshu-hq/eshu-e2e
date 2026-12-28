// SPDX-License-Identifier: MIT
// Copyright (c) 2025-2026 eshu-hq

package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/oauth2"
)

// --- Fidelity contract (contracts/mock-idp-fidelity.v1.json) ---

type oidcFidelityEndpoint struct {
	ID            string   `json:"id"`
	Path          string   `json:"path"`
	Status        int      `json:"status"`
	JSONKeys      []string `json:"json_keys"`
	IDTokenClaims []string `json:"id_token_claims"`
}

func loadOIDCFidelity(t *testing.T) []oidcFidelityEndpoint {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "contracts", "mock-idp-fidelity.v1.json"))
	if err != nil {
		t.Fatalf("read fidelity contract: %v", err)
	}
	var contract struct {
		Providers map[string]struct {
			Endpoints []oidcFidelityEndpoint `json:"endpoints"`
		} `json:"providers"`
	}
	if err := json.Unmarshal(raw, &contract); err != nil {
		t.Fatalf("decode fidelity contract: %v", err)
	}
	eps := contract.Providers["mock-oidc-idp"].Endpoints
	if len(eps) == 0 {
		t.Fatal("fidelity contract has no mock-oidc-idp endpoints")
	}
	return eps
}

func postOIDCToken(t *testing.T, ts *httptest.Server, code string) (int, map[string]any) {
	t.Helper()
	resp, err := http.PostForm(ts.URL+"/token", url.Values{ //nolint:noctx // test-only synchronous request
		"grant_type": {"authorization_code"},
		"code":       {code},
		"client_id":  {"eshu-console-test"},
	})
	if err != nil {
		t.Fatalf("POST /token: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read /token: %v", err)
	}
	var body map[string]any
	if len(raw) > 0 && raw[0] == '{' {
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Fatalf("decode /token: %v", err)
		}
	}
	return resp.StatusCode, body
}

func authorizeOIDCCode(t *testing.T, ts *httptest.Server) string {
	t.Helper()
	cfg := oauth2.Config{
		ClientID:    "eshu-console-test",
		Endpoint:    oauth2.Endpoint{AuthURL: ts.URL + "/authorize", TokenURL: ts.URL + "/token"},
		RedirectURL: "https://console.example.test/api/v0/auth/oidc/callback",
	}
	return authorizeAndExtractCode(t, cfg)
}
