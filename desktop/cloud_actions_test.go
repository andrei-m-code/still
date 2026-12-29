package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestCloudAccountActionsFromAnotherComputer(t *testing.T) {
	requests := []string{}
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer account-token" {
			t.Error("account token missing")
		}
		requests = append(requests, r.Method+" "+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.Path {
		case "GET /app/contacts":
			json.NewEncoder(w).Encode(map[string]any{"contacts": []map[string]any{{"email": "kim@example.com", "used": 1}}})
		case "POST /app/contacts/remove":
			var in struct{ Email string }
			json.NewDecoder(r.Body).Decode(&in)
			if in.Email != "kim@example.com" {
				t.Errorf("removing contact %q", in.Email)
			}
			json.NewEncoder(w).Encode(map[string]any{"contacts": []any{}})
		case "POST /app/computers/remote/remove", "POST /app/computers/local/remove":
			json.NewEncoder(w).Encode(map[string]bool{"removed": true})
		default:
			t.Errorf("unexpected account action %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer web.Close()
	data := t.TempDir()
	c := newConnector(data, newOutbox())
	defer c.close()
	if err := c.keep(&cloudAt{URL: web.URL, Token: "account-token"}); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(data, "server")
	os.MkdirAll(dir, 0700)
	os.WriteFile(filepath.Join(dir, "cloud.json"), []byte(`{"computer":"local"}`), 0600)
	if got, err := asked(t, c, "", "cloud.contacts", map[string]any{}); err != nil || got["contacts"] == nil {
		t.Fatalf("listing contacts: %v %v", got, err)
	}
	if _, err := asked(t, c, "", "cloud.contacts", map[string]any{"email": "kim@example.com"}); err != nil {
		t.Fatal(err)
	}
	if _, err := asked(t, c, "", "cloud.unlink", map[string]any{"id": "remote"}); err != nil {
		t.Fatal(err)
	}
	if c.server.computer() != "local" {
		t.Fatal("removing another computer stopped or forgot the local server")
	}
	if _, err := asked(t, c, "", "cloud.unlink", map[string]any{}); err != nil {
		t.Fatal(err)
	}
	if c.server.computer() != "" {
		t.Fatal("removing the local computer didn't forget its server")
	}
	if len(requests) != 4 {
		t.Errorf("account requests: %v", requests)
	}
}
