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
	"strings"
	"testing"
)

func defaultTestIdentity() IdentityConfig {
	return IdentityConfig{
		Login:  "e2e-github-user",
		UserID: 1001,
		Email:  "e2e-github-user@example.test",
		Org:    "eshu-e2e-org",
		Teams:  []TeamHandle{{Org: "eshu-e2e-org", Slug: "platform-team"}},
	}
}

func newTestServer(t *testing.T, cfg ServerConfig) *httptest.Server {
	t.Helper()
	srv, err := NewServer(cfg)
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	ts := httptest.NewServer(srv.Mux())
	t.Cleanup(ts.Close)
	return ts
}

func TestMockGitHubOAuthAndIdentityEndpoints(t *testing.T) {
	t.Parallel()

	ts := newTestServer(t, ServerConfig{Identity: defaultTestIdentity()})
	client := &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	authURL := ts.URL + "/login/oauth/authorize?client_id=eshu-client&redirect_uri=" +
		url.QueryEscape("https://console.example.test/api/v0/auth/github/callback") +
		"&state=state-value"
	authReq, err := http.NewRequestWithContext(t.Context(), http.MethodGet, authURL, nil)
	if err != nil {
		t.Fatalf("new authorize request: %v", err)
	}
	resp, err := client.Do(authReq)
	if err != nil {
		t.Fatalf("GET authorize: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusFound {
		t.Fatalf("authorize status = %d, want 302", resp.StatusCode)
	}
	loc, err := url.Parse(resp.Header.Get("Location"))
	if err != nil {
		t.Fatalf("parse redirect Location: %v", err)
	}
	code := loc.Query().Get("code")
	if code == "" || loc.Query().Get("state") != "state-value" {
		t.Fatalf("redirect Location = %q, want code and state=state-value", loc.String())
	}

	form := url.Values{
		"client_id":     {"eshu-client"},
		"client_secret": {"unused-mock-secret"},
		"code":          {code},
	}
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, ts.URL+"/login/oauth/access_token", strings.NewReader(form.Encode()))
	if err != nil {
		t.Fatalf("new token request: %v", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	tokResp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatalf("POST access_token: %v", err)
	}
	defer func() { _ = tokResp.Body.Close() }()
	if tokResp.StatusCode != http.StatusOK {
		t.Fatalf("access_token status = %d, want 200", tokResp.StatusCode)
	}
	var tok struct {
		AccessToken string `json:"access_token"`
		TokenType   string `json:"token_type"`
	}
	if err := json.NewDecoder(tokResp.Body).Decode(&tok); err != nil {
		t.Fatalf("decode access_token: %v", err)
	}
	if tok.AccessToken == "" {
		t.Fatal("access_token is empty")
	}

	userReq, err := http.NewRequestWithContext(t.Context(), http.MethodGet, ts.URL+"/user", nil)
	if err != nil {
		t.Fatalf("new /user request: %v", err)
	}
	userReq.Header.Set("Authorization", "Bearer "+tok.AccessToken)
	userResp, err := ts.Client().Do(userReq)
	if err != nil {
		t.Fatalf("GET /user: %v", err)
	}
	defer func() { _ = userResp.Body.Close() }()
	var user struct {
		ID    int64  `json:"id"`
		Login string `json:"login"`
	}
	if err := json.NewDecoder(userResp.Body).Decode(&user); err != nil {
		t.Fatalf("decode /user: %v", err)
	}
	if user.ID != 1001 || user.Login != "e2e-github-user" {
		t.Fatalf("unexpected /user = %+v", user)
	}

	emailReq, err := http.NewRequestWithContext(t.Context(), http.MethodGet, ts.URL+"/user/emails", nil)
	if err != nil {
		t.Fatalf("new /user/emails request: %v", err)
	}
	emailReq.Header.Set("Authorization", "Bearer "+tok.AccessToken)
	emailResp, err := ts.Client().Do(emailReq)
	if err != nil {
		t.Fatalf("GET /user/emails: %v", err)
	}
	defer func() { _ = emailResp.Body.Close() }()
	var emails []struct {
		Email    string `json:"email"`
		Primary  bool   `json:"primary"`
		Verified bool   `json:"verified"`
	}
	if err := json.NewDecoder(emailResp.Body).Decode(&emails); err != nil {
		t.Fatalf("decode /user/emails: %v", err)
	}
	if len(emails) != 1 || emails[0].Email != "e2e-github-user@example.test" || !emails[0].Primary || !emails[0].Verified {
		t.Fatalf("unexpected /user/emails = %+v", emails)
	}
}

// --- Fidelity contract (contracts/mock-idp-fidelity.v1.json) ---

type fidelityEndpoint struct {
	ID                    string              `json:"id"`
	Path                  string              `json:"path"`
	Status                int                 `json:"status"`
	JSONKeys              []string            `json:"json_keys"`
	JSONArrayItemKeys     []string            `json:"json_array_item_keys"`
	NestedKeys            map[string][]string `json:"nested_keys"`
	RedirectQueryKeys     []string            `json:"redirect_query_keys"`
	ErrorValue            string              `json:"error_value"`
	UnauthenticatedStatus int                 `json:"unauthenticated_status"`
	Page2Empty            bool                `json:"page2_empty"`
}

func loadGitHubFidelity(t *testing.T) []fidelityEndpoint {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "contracts", "mock-idp-fidelity.v1.json"))
	if err != nil {
		t.Fatalf("read fidelity contract: %v", err)
	}
	var contract struct {
		Providers map[string]struct {
			Endpoints []fidelityEndpoint `json:"endpoints"`
		} `json:"providers"`
	}
	if err := json.Unmarshal(raw, &contract); err != nil {
		t.Fatalf("decode fidelity contract: %v", err)
	}
	endpoints := contract.Providers["mock-github"].Endpoints
	if len(endpoints) == 0 {
		t.Fatal("fidelity contract has no mock-github endpoints")
	}
	return endpoints
}

func authorizeGitHubCode(t *testing.T, ts *httptest.Server) string {
	t.Helper()
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	authURL := ts.URL + "/login/oauth/authorize?client_id=eshu-client&redirect_uri=" +
		url.QueryEscape("https://console.example.test/api/v0/auth/github/callback") + "&state=state-value"
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, authURL, nil)
	if err != nil {
		t.Fatalf("new authorize request: %v", err)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("GET authorize: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusFound {
		t.Fatalf("authorize status = %d, want 302", resp.StatusCode)
	}
	loc, err := url.Parse(resp.Header.Get("Location"))
	if err != nil {
		t.Fatalf("parse redirect Location: %v", err)
	}
	code := loc.Query().Get("code")
	if code == "" || loc.Query().Get("state") != "state-value" {
		t.Fatalf("redirect Location = %q, want code and state=state-value", loc.String())
	}
	return code
}

func exchangeGitHubCode(t *testing.T, ts *httptest.Server, code string) (int, map[string]any) {
	t.Helper()
	form := url.Values{"client_id": {"eshu-client"}, "client_secret": {"unused"}, "code": {code}}
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, ts.URL+"/login/oauth/access_token", strings.NewReader(form.Encode()))
	if err != nil {
		t.Fatalf("new token request: %v", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	resp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatalf("POST access_token: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatalf("decode access_token: %v", err)
	}
	return resp.StatusCode, body
}

func getJSON(t *testing.T, ts *httptest.Server, path, auth string) (int, []byte) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, ts.URL+path, nil)
	if err != nil {
		t.Fatalf("new GET %s: %v", path, err)
	}
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	resp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatalf("GET %s: %v", path, err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read GET %s: %v", path, err)
	}
	return resp.StatusCode, raw
}

func requireKeys(t *testing.T, ep fidelityEndpoint, obj map[string]any, keys []string) {
	t.Helper()
	for _, key := range keys {
		if _, ok := obj[key]; !ok {
			t.Fatalf("%s %s: missing contract key %q in %v", ep.ID, ep.Path, key, obj)
		}
	}
}

// TestMockGitHubSatisfiesFidelityContract asserts every mock-github entry
// in contracts/mock-idp-fidelity.v1.json against the live handlers.
func TestMockGitHubSatisfiesFidelityContract(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{Identity: defaultTestIdentity()})
	seen := map[string]bool{}
	for _, ep := range loadGitHubFidelity(t) {
		seen[ep.ID] = true
		switch ep.ID {
		case "authorize":
			code := authorizeGitHubCode(t, ts)
			if code == "" {
				t.Fatal("authorize returned no code")
			}
		case "access_token_ok":
			status, body := exchangeGitHubCode(t, ts, authorizeGitHubCode(t, ts))
			if status != ep.Status {
				t.Fatalf("%s status = %d, want %d", ep.ID, status, ep.Status)
			}
			requireKeys(t, ep, body, ep.JSONKeys)
			if body["access_token"] == "" || body["access_token"] == nil {
				t.Fatalf("%s: empty access_token", ep.ID)
			}
		case "access_token_bad_code":
			status, body := exchangeGitHubCode(t, ts, "does-not-exist")
			if status != ep.Status {
				t.Fatalf("%s status = %d, want %d", ep.ID, status, ep.Status)
			}
			requireKeys(t, ep, body, ep.JSONKeys)
			if body["error"] != ep.ErrorValue {
				t.Fatalf("%s error = %v, want %q", ep.ID, body["error"], ep.ErrorValue)
			}
		case "user", "root":
			auth := "Bearer " + mockAccessToken
			if ep.ID == "root" {
				auth = ""
			}
			status, raw := getJSON(t, ts, ep.Path, auth)
			if status != ep.Status {
				t.Fatalf("%s status = %d, want %d", ep.ID, status, ep.Status)
			}
			var obj map[string]any
			if err := json.Unmarshal(raw, &obj); err != nil {
				t.Fatalf("%s: decode: %v", ep.ID, err)
			}
			requireKeys(t, ep, obj, ep.JSONKeys)
		case "user_emails", "user_org_memberships", "user_teams":
			status, raw := getJSON(t, ts, ep.Path, "Bearer "+mockAccessToken)
			if status != ep.Status {
				t.Fatalf("%s status = %d, want %d", ep.ID, status, ep.Status)
			}
			var items []map[string]any
			if err := json.Unmarshal(raw, &items); err != nil {
				t.Fatalf("%s: decode: %v", ep.ID, err)
			}
			if len(items) == 0 {
				t.Fatalf("%s: empty array, want fixture entries", ep.ID)
			}
			requireKeys(t, ep, items[0], ep.JSONArrayItemKeys)
			for parent, keys := range ep.NestedKeys {
				nested, ok := items[0][parent].(map[string]any)
				if !ok {
					t.Fatalf("%s: %q is not an object in %v", ep.ID, parent, items[0])
				}
				requireKeys(t, ep, nested, keys)
			}
			if ep.Page2Empty {
				status, raw := getJSON(t, ts, ep.Path+"?page=2", "Bearer "+mockAccessToken)
				if status != http.StatusOK || strings.TrimSpace(string(raw)) != "[]" {
					t.Fatalf("%s?page=2 = %d %s, want 200 []", ep.ID, status, raw)
				}
			}
		default:
			t.Fatalf("unhandled fidelity endpoint id %q: extend this test", ep.ID)
		}
		// Unauthenticated / garbage-token behavior is part of the contract.
		if ep.UnauthenticatedStatus != 0 && (ep.ID == "user" || ep.ID == "user_emails" || ep.ID == "user_org_memberships" || ep.ID == "user_teams" || ep.ID == "root") {
			for _, auth := range []string{"", "Bearer garbage-token"} {
				status, _ := getJSON(t, ts, ep.Path, auth)
				if status != ep.UnauthenticatedStatus {
					t.Fatalf("%s with auth %q: status = %d, want %d", ep.ID, auth, status, ep.UnauthenticatedStatus)
				}
			}
		}
	}
	for _, want := range []string{"authorize", "access_token_ok", "access_token_bad_code", "user", "user_emails", "user_org_memberships", "user_teams", "root"} {
		if !seen[want] {
			t.Fatalf("fidelity contract is missing endpoint %q", want)
		}
	}
}

func TestMockGitHubDoubleRedeemReturnsErrorField(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{Identity: defaultTestIdentity()})
	code := authorizeGitHubCode(t, ts)
	status, first := exchangeGitHubCode(t, ts, code)
	if status != http.StatusOK || first["access_token"] == nil || first["error"] != nil {
		t.Fatalf("first exchange = %d %v, want 200 with access_token and no error", status, first)
	}
	status, second := exchangeGitHubCode(t, ts, code)
	if status != http.StatusOK {
		t.Fatalf("second exchange status = %d, want 200 (GitHub error-field shape)", status)
	}
	if second["error"] == nil || second["error"] == "" {
		t.Fatalf("second exchange = %v, want non-empty error", second)
	}
	if second["error"] != "bad_verification_code" {
		t.Fatalf("second exchange error = %v, want bad_verification_code", second["error"])
	}
}

func TestMockGitHubUnknownCodeReturnsErrorField(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{Identity: defaultTestIdentity()})
	status, body := exchangeGitHubCode(t, ts, "never-issued")
	if status != http.StatusOK || body["error"] != "bad_verification_code" {
		t.Fatalf("unknown code = %d %v, want 200 bad_verification_code", status, body)
	}
}

func TestMockGitHubIdentityEndpointsRequireValidBearer(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{Identity: defaultTestIdentity()})
	for _, path := range []string{"/user", "/user/emails", "/user/memberships/orgs", "/user/teams"} {
		for _, auth := range []string{"", "Bearer garbage-token"} {
			status, _ := getJSON(t, ts, path, auth)
			if status != http.StatusUnauthorized {
				t.Fatalf("GET %s with auth %q = %d, want 401", path, auth, status)
			}
		}
	}
}

func TestMockGitHubPaginationAndRoot(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{Identity: defaultTestIdentity()})
	for _, path := range []string{"/user/memberships/orgs?page=2", "/user/teams?page=2"} {
		status, raw := getJSON(t, ts, path, "Bearer "+mockAccessToken)
		if status != http.StatusOK || strings.TrimSpace(string(raw)) != "[]" {
			t.Fatalf("GET %s = %d %s, want 200 []", path, status, raw)
		}
	}
	status, _ := getJSON(t, ts, "/", "")
	if status != http.StatusOK {
		t.Fatalf("GET / unauthenticated = %d, want 200", status)
	}
}
