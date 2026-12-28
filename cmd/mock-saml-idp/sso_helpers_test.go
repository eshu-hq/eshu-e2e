// SPDX-License-Identifier: MIT
// Copyright (c) 2025-2026 eshu-hq

package main

import (
	"bytes"
	"compress/flate"
	"encoding/base64"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// --- Fidelity contract (contracts/mock-idp-fidelity.v1.json) + SSO ---

const (
	testSPEntityID = "https://sp.example.test/metadata"
	testACSURL     = "https://sp.example.test/acs"
	testRequestID  = "_test_authn_1"
)

type samlFidelityEndpoint struct {
	ID                  string   `json:"id"`
	Path                string   `json:"path"`
	Status              int      `json:"status"`
	XMLContains         []string `json:"xml_contains"`
	XMLAttributes       []string `json:"xml_attributes"`
	ResponseFormField   string   `json:"response_form_field"`
	AssertionFields     []string `json:"assertion_fields"`
	AssertionAttributes []string `json:"assertion_attributes"`
	Signed              bool     `json:"signed"`
}

func loadSAMLFidelity(t *testing.T) []samlFidelityEndpoint {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "contracts", "mock-idp-fidelity.v1.json"))
	if err != nil {
		t.Fatalf("read fidelity contract: %v", err)
	}
	var contract struct {
		Providers map[string]struct {
			Endpoints []samlFidelityEndpoint `json:"endpoints"`
		} `json:"providers"`
	}
	if err := json.Unmarshal(raw, &contract); err != nil {
		t.Fatalf("decode fidelity contract: %v", err)
	}
	eps := contract.Providers["mock-saml-idp"].Endpoints
	if len(eps) == 0 {
		t.Fatal("fidelity contract has no mock-saml-idp endpoints")
	}
	return eps
}

// buildAuthnRequest renders one minimal unsigned AuthnRequest. issuer and
// acsURL are parameters so the missing-field cases can omit them.
func buildAuthnRequest(destination, issuer, acsURL string) []byte {
	instant := time.Now().UTC().Format(time.RFC3339)
	acsAttr := ""
	if acsURL != "" {
		acsAttr = fmt.Sprintf(` AssertionConsumerServiceURL=%q`, acsURL)
	}
	issuerEl := ""
	if issuer != "" {
		issuerEl = "<saml:Issuer>" + issuer + "</saml:Issuer>"
	}
	return []byte(fmt.Sprintf(`<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID=%q Version="2.0" IssueInstant=%q Destination=%q%s ProtocolBinding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST">%s</samlp:AuthnRequest>`,
		testRequestID, instant, destination, acsAttr, issuerEl))
}

func deflateB64(t *testing.T, raw []byte) string {
	t.Helper()
	var buf bytes.Buffer
	w, err := flate.NewWriter(&buf, flate.DefaultCompression)
	if err != nil {
		t.Fatalf("flate writer: %v", err)
	}
	if _, err := w.Write(raw); err != nil {
		t.Fatalf("deflate: %v", err)
	}
	if err := w.Close(); err != nil {
		t.Fatalf("close deflater: %v", err)
	}
	return base64.StdEncoding.EncodeToString(buf.Bytes())
}

type samlResponseFacts struct {
	inResponseTo string
	issuers      []string
	nameID       string
	attributes   map[string][]string
	hasSignature bool
	destination  string
}

// extractSAMLResponse pulls the base64 SAMLResponse out of crewjam's
// auto-post HTML form, exactly as a browser would submit it to the ACS.
func extractSAMLResponse(t *testing.T, page string) []byte {
	t.Helper()
	const marker = `name="SAMLResponse" value="`
	start := strings.Index(page, marker)
	if start < 0 {
		t.Fatalf("SSO response has no SAMLResponse form field: %.300s", page)
	}
	start += len(marker)
	end := strings.Index(page[start:], `"`)
	if end < 0 {
		t.Fatalf("unterminated SAMLResponse value: %.300s", page)
	}
	// crewjam renders through html/template, so '+' in the base64 arrives
	// escaped (e.g. &#43;); a browser unescapes it on submit, and so do we.
	raw, err := base64.StdEncoding.DecodeString(html.UnescapeString(page[start : start+end]))
	if err != nil {
		t.Fatalf("decode SAMLResponse: %v", err)
	}
	return raw
}

// parseSAMLResponse walks the response XML token stream (namespace-agnostic
// local names) and collects the facts the production verifier keys on.
func parseSAMLResponse(t *testing.T, raw []byte) samlResponseFacts {
	t.Helper()
	facts := samlResponseFacts{attributes: map[string][]string{}}
	dec := xml.NewDecoder(bytes.NewReader(raw))
	var stack []string
	var currentAttr string
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatalf("parse SAMLResponse XML: %v", err)
		}
		switch node := tok.(type) {
		case xml.StartElement:
			stack = append(stack, node.Name.Local)
			attrs := map[string]string{}
			for _, a := range node.Attr {
				attrs[a.Name.Local] = a.Value
			}
			switch node.Name.Local {
			case "Response":
				facts.inResponseTo = attrs["InResponseTo"]
				facts.destination = attrs["Destination"]
			case "Signature":
				facts.hasSignature = true
			case "Attribute":
				currentAttr = attrs["Name"]
			}
		case xml.CharData:
			text := strings.TrimSpace(string(node))
			if text == "" || len(stack) == 0 {
				continue
			}
			switch stack[len(stack)-1] {
			case "Issuer":
				facts.issuers = append(facts.issuers, text)
			case "NameID":
				facts.nameID = text
			case "AttributeValue":
				if currentAttr != "" {
					facts.attributes[currentAttr] = append(facts.attributes[currentAttr], text)
				}
			}
		case xml.EndElement:
			if node.Name.Local == "Attribute" {
				currentAttr = ""
			}
			if len(stack) > 0 {
				stack = stack[:len(stack)-1]
			}
		}
	}
	return facts
}
