package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAttachKeepsAPicture(t *testing.T) {
	raw, _ := json.Marshal(map[string]any{"name": "../Bild 1 – ü.png", "data": []byte("a picture")})
	path, _ := attach(raw)["path"].(string)
	defer os.RemoveAll(filepath.Dir(path))
	if name := filepath.Base(path); !strings.HasSuffix(name, ".png") || strings.ContainsAny(name, " –ü") {
		t.Errorf("kept as %q", name)
	}
	if got, _ := os.ReadFile(path); string(got) != "a picture" {
		t.Errorf("holds %q", got)
	}
}
