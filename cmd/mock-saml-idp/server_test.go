// SPDX-License-Identifier: MIT
// Copyright (c) 2025-2026 eshu-hq

package main

import (
	"encoding/base64"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

const testEntityID = "https://mock-saml-idp.example.test/metadata"

func newTestServer(t *testing.T, cfg ServerConfig) (*httptest.Server, *Server) {
	t.Helper()
	ts := httptest.NewUnstartedServer(http.NotFoundHandler())
	addr := "http://" + ts.Listener.Addr().String()
	if strings.TrimSpace(cfg.BaseURL) == "" {
		cfg.BaseURL = addr
	}
	if strings.TrimSpace(cfg.EntityID) == "" {
		cfg.EntityID = testEntityID
	}
	if cfg.Identity.Subject == "" {
		cfg.Identity = IdentityConfig{
			Subject: "member-user-1",
			Email:   "member.user@example.test",
			Groups:  []string{"member"},
		}
	}
	srv, err := NewServer(cfg)
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	ts.Config.Handler = srv.Mux()
	ts.Start()
	t.Cleanup(ts.Close)
	return ts, srv
}

func TestMockSAMLIDPMetadataAndHealth(t *testing.T) {
	t.Parallel()

	ts, _ := newTestServer(t, ServerConfig{})

	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, ts.URL+"/metadata", nil)
	if err != nil {
		t.Fatalf("new /metadata request: %v", err)
	}
	resp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatalf("GET /metadata: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("/metadata status = %d, want 200", resp.StatusCode)
	}
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read /metadata: %v", err)
	}
	var md struct {
		XMLName  xml.Name `xml:"EntityDescriptor"`
		EntityID string   `xml:"entityID,attr"`
	}
	if err := xml.Unmarshal(raw, &md); err != nil {
		t.Fatalf("unmarshal /metadata XML: %v", err)
	}
	if md.EntityID != testEntityID {
		t.Fatalf("EntityID = %q, want %q", md.EntityID, testEntityID)
	}
	if !strings.Contains(string(raw), "IDPSSODescriptor") || !strings.Contains(string(raw), "X509Certificate") {
		t.Fatalf("metadata missing IDPSSODescriptor or X509Certificate")
	}
}

func assertSAMLResponse(t *testing.T, page string) samlResponseFacts {
	t.Helper()
	if !strings.Contains(page, testACSURL) {
		t.Fatalf("SSO form does not post to ACS %q: %.300s", testACSURL, page)
	}
	facts := parseSAMLResponse(t, extractSAMLResponse(t, page))
	if !facts.hasSignature {
		t.Fatal("SAMLResponse is not signed (no Signature element)")
	}
	if facts.inResponseTo != testRequestID {
		t.Fatalf("InResponseTo = %q, want %q", facts.inResponseTo, testRequestID)
	}
	if facts.nameID != "member-user-1" {
		t.Fatalf("NameID = %q, want member-user-1", facts.nameID)
	}
	foundIssuer := false
	for _, issuer := range facts.issuers {
		if issuer == testEntityID {
			foundIssuer = true
		}
	}
	if !foundIssuer {
		t.Fatalf("Issuers = %v, want %q present", facts.issuers, testEntityID)
	}
	if got := facts.attributes["email"]; len(got) != 1 || got[0] != "member.user@example.test" {
		t.Fatalf("email attribute = %v, want [member.user@example.test]", got)
	}
	if got := facts.attributes["groups"]; len(got) != 1 || got[0] != "member" {
		t.Fatalf("groups attribute = %v, want [member]", got)
	}
	return facts
}

// TestMockSAMLIDPSatisfiesFidelityContract asserts every mock-saml-idp
// entry in contracts/mock-idp-fidelity.v1.json against the live handlers.
func TestMockSAMLIDPSatisfiesFidelityContract(t *testing.T) {
	t.Parallel()
	ts, _ := newTestServer(t, ServerConfig{})
	seen := map[string]bool{}
	for _, ep := range loadSAMLFidelity(t) {
		seen[ep.ID] = true
		switch ep.ID {
		case "metadata":
			req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, ts.URL+ep.Path, nil)
			if err != nil {
				t.Fatalf("new metadata request: %v", err)
			}
			resp, err := ts.Client().Do(req)
			if err != nil {
				t.Fatalf("GET metadata: %v", err)
			}
			raw, err := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			if err != nil {
				t.Fatalf("read metadata: %v", err)
			}
			if resp.StatusCode != ep.Status {
				t.Fatalf("metadata status = %d, want %d", resp.StatusCode, ep.Status)
			}
			for _, want := range ep.XMLContains {
				if !strings.Contains(string(raw), want) {
					t.Fatalf("metadata missing contract element %q", want)
				}
			}
			for _, attr := range ep.XMLAttributes {
				if !strings.Contains(string(raw), attr+`="`+testEntityID+`"`) {
					t.Fatalf("metadata missing %s=%q", attr, testEntityID)
				}
			}
			if !strings.Contains(string(raw), ts.URL+"/sso") {
				t.Fatalf("metadata SingleSignOnService does not name %s/sso", ts.URL)
			}
		case "sso":
			// Both bindings are exercised in full by the dedicated
			// round-trip tests below; here the contract entry itself
			// must demand a signed response carrying every field and
			// attribute those tests assert on.
			if !ep.Signed || ep.ResponseFormField != "SAMLResponse" {
				t.Fatalf("sso contract entry must require a signed SAMLResponse form field: %+v", ep)
			}
			for _, field := range []string{"NameID", "Issuer", "InResponseTo"} {
				found := false
				for _, got := range ep.AssertionFields {
					found = found || got == field
				}
				if !found {
					t.Fatalf("sso contract entry missing assertion field %q", field)
				}
			}
			for _, attr := range []string{"email", "groups"} {
				found := false
				for _, got := range ep.AssertionAttributes {
					found = found || got == attr
				}
				if !found {
					t.Fatalf("sso contract entry missing assertion attribute %q", attr)
				}
			}
		default:
			t.Fatalf("unhandled fidelity endpoint id %q: extend this test", ep.ID)
		}
	}
	for _, want := range []string{"metadata", "sso"} {
		if !seen[want] {
			t.Fatalf("fidelity contract is missing endpoint %q", want)
		}
	}
}

func TestMockSAMLIDPSSORedirectBinding(t *testing.T) {
	t.Parallel()
	ts, _ := newTestServer(t, ServerConfig{})
	rawReq := buildAuthnRequest(ts.URL+"/sso", testSPEntityID, testACSURL)
	ssoURL := ts.URL + "/sso?SAMLRequest=" + url.QueryEscape(deflateB64(t, rawReq)) +
		"&RelayState=" + url.QueryEscape("relay-1")
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, ssoURL, nil)
	if err != nil {
		t.Fatalf("new SSO redirect request: %v", err)
	}
	resp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatalf("GET /sso (Redirect binding): %v", err)
	}
	body, err := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if err != nil {
		t.Fatalf("read /sso response: %v", err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("/sso status = %d, want 200; body: %.300s", resp.StatusCode, body)
	}
	assertSAMLResponse(t, string(body))
}

func TestMockSAMLIDPSSOPostBinding(t *testing.T) {
	t.Parallel()
	ts, _ := newTestServer(t, ServerConfig{})
	rawReq := buildAuthnRequest(ts.URL+"/sso", testSPEntityID, testACSURL)
	form := url.Values{
		"SAMLRequest": {base64.StdEncoding.EncodeToString(rawReq)},
		"RelayState":  {"relay-1"},
	}
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, ts.URL+"/sso", strings.NewReader(form.Encode()))
	if err != nil {
		t.Fatalf("new SSO POST request: %v", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatalf("POST /sso (POST binding): %v", err)
	}
	body, err := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if err != nil {
		t.Fatalf("read /sso response: %v", err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("/sso status = %d, want 200; body: %.300s", resp.StatusCode, body)
	}
	assertSAMLResponse(t, string(body))
}

func TestAuthnRequestEndpoints(t *testing.T) {
	t.Parallel()
	dest := "https://mock-saml-idp.example.test/sso"
	good := buildAuthnRequest(dest, testSPEntityID, testACSURL)

	t.Run("redirect binding", func(t *testing.T) {
		t.Parallel()
		req := httptest.NewRequest(http.MethodGet, "/sso?SAMLRequest="+url.QueryEscape(deflateB64(t, good)), nil)
		issuer, acs, err := authnRequestEndpoints(req)
		if err != nil || issuer != testSPEntityID || acs != testACSURL {
			t.Fatalf("authnRequestEndpoints(GET) = %q, %q, %v", issuer, acs, err)
		}
	})
	t.Run("post binding", func(t *testing.T) {
		t.Parallel()
		form := url.Values{"SAMLRequest": {base64.StdEncoding.EncodeToString(good)}}
		req := httptest.NewRequest(http.MethodPost, "/sso", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if err := req.ParseForm(); err != nil {
			t.Fatalf("ParseForm: %v", err)
		}
		issuer, acs, err := authnRequestEndpoints(req)
		if err != nil || issuer != testSPEntityID || acs != testACSURL {
			t.Fatalf("authnRequestEndpoints(POST) = %q, %q, %v", issuer, acs, err)
		}
	})
	t.Run("oversize post body rejected", func(t *testing.T) {
		t.Parallel()
		big := base64.StdEncoding.EncodeToString([]byte(strings.Repeat("a", maxAuthnRequestBytes+1)))
		form := url.Values{"SAMLRequest": {big}}
		req := httptest.NewRequest(http.MethodPost, "/sso", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if err := req.ParseForm(); err != nil {
			t.Fatalf("ParseForm: %v", err)
		}
		if _, _, err := authnRequestEndpoints(req); err == nil || !strings.Contains(err.Error(), "exceeds") {
			t.Fatalf("oversize POST err = %v, want exceeds-cap error", err)
		}
	})
	t.Run("oversize redirect body rejected", func(t *testing.T) {
		t.Parallel()
		big := []byte(strings.Repeat("<x/>", maxAuthnRequestBytes))
		req := httptest.NewRequest(http.MethodGet, "/sso?SAMLRequest="+url.QueryEscape(deflateB64(t, big)), nil)
		if _, _, err := authnRequestEndpoints(req); err == nil {
			t.Fatal("oversize redirect request was accepted")
		}
	})
	t.Run("malformed base64 rejected", func(t *testing.T) {
		t.Parallel()
		getReq := httptest.NewRequest(http.MethodGet, "/sso?SAMLRequest="+url.QueryEscape("!!!not-base64!!!"), nil)
		if _, _, err := authnRequestEndpoints(getReq); err == nil {
			t.Fatal("malformed redirect base64 was accepted")
		}
		form := url.Values{"SAMLRequest": {"!!!not-base64!!!"}}
		postReq := httptest.NewRequest(http.MethodPost, "/sso", strings.NewReader(form.Encode()))
		postReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if err := postReq.ParseForm(); err != nil {
			t.Fatalf("ParseForm: %v", err)
		}
		if _, _, err := authnRequestEndpoints(postReq); err == nil {
			t.Fatal("malformed POST base64 was accepted")
		}
	})
	t.Run("malformed XML rejected", func(t *testing.T) {
		t.Parallel()
		form := url.Values{"SAMLRequest": {base64.StdEncoding.EncodeToString([]byte("<not-closed"))}}
		req := httptest.NewRequest(http.MethodPost, "/sso", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if err := req.ParseForm(); err != nil {
			t.Fatalf("ParseForm: %v", err)
		}
		if _, _, err := authnRequestEndpoints(req); err == nil {
			t.Fatal("malformed XML was accepted")
		}
	})
	t.Run("missing issuer resolves no SP", func(t *testing.T) {
		t.Parallel()
		noIssuer := buildAuthnRequest(dest, "", testACSURL)
		req := httptest.NewRequest(http.MethodGet, "/sso?SAMLRequest="+url.QueryEscape(deflateB64(t, noIssuer)), nil)
		issuer, _, err := authnRequestEndpoints(req)
		if err != nil || issuer != "" {
			t.Fatalf("missing-issuer endpoints = %q, %v; want empty issuer, nil err", issuer, err)
		}
		if _, err := (synthesizedSPProvider{}).GetServiceProvider(req, testSPEntityID); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("GetServiceProvider(missing issuer) err = %v, want ErrNotExist", err)
		}
	})
	t.Run("missing ACS URL resolves no SP", func(t *testing.T) {
		t.Parallel()
		noACS := buildAuthnRequest(dest, testSPEntityID, "")
		form := url.Values{"SAMLRequest": {base64.StdEncoding.EncodeToString(noACS)}}
		req := httptest.NewRequest(http.MethodPost, "/sso", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if err := req.ParseForm(); err != nil {
			t.Fatalf("ParseForm: %v", err)
		}
		_, acs, err := authnRequestEndpoints(req)
		if err != nil || acs != "" {
			t.Fatalf("missing-ACS endpoints acs = %q, %v; want empty, nil", acs, err)
		}
		if _, err := (synthesizedSPProvider{}).GetServiceProvider(req, testSPEntityID); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("GetServiceProvider(missing ACS) err = %v, want ErrNotExist", err)
		}
	})
	t.Run("ACS index without URL is ErrNotExist", func(t *testing.T) {
		t.Parallel()
		instant := time.Now().UTC().Format(time.RFC3339)
		raw := []byte(fmt.Sprintf(`<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID=%q Version="2.0" IssueInstant=%q Destination=%q AssertionConsumerServiceIndex="0"><saml:Issuer>%s</saml:Issuer></samlp:AuthnRequest>`, testRequestID, instant, dest, testSPEntityID))
		form := url.Values{"SAMLRequest": {base64.StdEncoding.EncodeToString(raw)}}
		req := httptest.NewRequest(http.MethodPost, "/sso", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if err := req.ParseForm(); err != nil {
			t.Fatalf("ParseForm: %v", err)
		}
		if _, _, err := authnRequestEndpoints(req); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("ACS-index-only err = %v, want ErrNotExist", err)
		}
	})
}
