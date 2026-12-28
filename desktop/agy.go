// What Antigravity's CLI keeps on this computer, and what it answers about its account. As native/System.swift
// answers on the Mac.
package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

func (h *host) agyHome() string { return filepath.Join(h.home, ".gemini", "antigravity-cli") }

// agyUsage is the account's limits as they stand, by bucket (gemini-5h, 3p-weekly and so on), in the shape the
// status line gives them. It runs no model and leaves no conversation behind.
func (h *host) agyUsage() any {
	agy := h.program("agy")
	if agy == nil {
		return nil
	}
	return agyQuota(h.agent(agy, h.data, 30*time.Second, "usage", "--json").Out, time.Now())
}

func agyQuota(out []byte, now time.Time) any {
	quota := map[string]any{}
	for _, g := range array(object(object(parse(out)["command"])["data"])["groups"]) {
		for _, b := range array(object(g)["buckets"]) {
			if id := text(object(b)["id"]); id != "" {
				quota[id] = b
			}
		}
	}
	if len(quota) == 0 {
		return nil
	}
	return map[string]any{"at": now.UnixMilli(), "quota": quota}
}

// agyModels are the ones it offers, once for every effort.
func (h *host) agyModels() any {
	agy := h.program("agy")
	if agy == nil {
		return []any{}
	}
	return agyModelList(string(h.agent(agy, h.data, 30*time.Second, "models").Out))
}

// agyModelList reads its list: a line each, with the id and the name.
func agyModelList(out string) []any {
	list := []any{}
	for line := range strings.Lines(out) {
		id, name, ok := strings.Cut(strings.TrimSpace(line), "\t")
		if ok && !strings.Contains(id, " ") {
			list = append(list, map[string]any{"id": id, "name": strings.TrimSpace(name)})
		}
	}
	return list
}

// agyDefaults is the model it uses when it's given none, as its picker names it.
func (h *host) agyDefaults() any {
	out := map[string]any{}
	if m := text(readJSON(filepath.Join(h.agyHome(), "settings.json"))["model"]); m != "" {
		out["model"] = m
	}
	return out
}

var agyID = regexp.MustCompile(`^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$`)

// agySession is a conversation it has, by its id.
func (h *host) agySession(raw json.RawMessage) any {
	id := arg[struct{ ID string }](raw).ID
	if !agyID.MatchString(id) {
		return nil
	}
	for _, ext := range []string{".db", ".pb"} {
		p := filepath.Join(h.agyHome(), "conversations", id+ext)
		if _, err := os.Stat(p); err == nil {
			return map[string]any{"id": id, "path": web(p)}
		}
	}
	return nil
}
