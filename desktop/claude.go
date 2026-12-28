// What Claude Code keeps about itself on this computer.
package main

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"slices"
	"time"
)

// claudeUsage is the plan usage Claude Code last fetched and cached in ~/.claude.json: the two limits the sidebar
// shows and every limit it lists, with the time it fetched them.
func (h *host) claudeUsage() any {
	// The file holds a record of every project Claude Code was used in, megabytes for some, and this is read
	// every minute: only the part that is wanted is made into values.
	var file struct {
		Cached map[string]any `json:"cachedUsageUtilization"`
	}
	raw, _ := os.ReadFile(filepath.Join(h.home, ".claude.json"))
	json.Unmarshal(raw, &file)
	c := file.Cached
	at, ok := number(c["fetchedAtMs"])
	u := object(c["utilization"])
	if !ok || u == nil {
		return nil
	}
	window := func(key string) any {
		w := object(u[key])
		pct, ok := number(w["utilization"])
		resets, dated := millis(w["resets_at"])
		if !ok || !dated {
			return nil
		}
		return map[string]any{"pct": pct, "resets": resets}
	}
	limits := []any{}
	for i, v := range array(u["limits"]) {
		l := object(v)
		pct, ok := number(l["percent"])
		if !ok {
			continue
		}
		o := map[string]any{"kind": text(l["kind"]), "group": text(l["group"]), "pct": pct}
		scope := object(l["scope"])
		for _, of := range []string{"model", "surface"} {
			if n := text(object(scope[of])["display_name"]); n != "" {
				o["name"] = n
				break
			}
		}
		if r, ok := millis(l["resets_at"]); ok {
			o["resets"] = r
		}
		for _, s := range array(u["weekly_scoped_shares"]) {
			if n, ok := number(object(s)["limit_index"]); ok && int(n) == i {
				if a, ok := number(object(s)["allowance_percent_of_weekly"]); ok {
					o["allowance"] = a
				}
				break
			}
		}
		limits = append(limits, o)
	}
	out := map[string]any{"at": at, "session": window("five_hour"), "week": window("seven_day"), "limits": limits}
	// The limit resets the account holds. Claude Code asks for them only from its own /usage view and the like,
	// so most copies come without: no "resets" then, and the page keeps the last it saw.
	if e := object(u["cedar_ember"]); e != nil {
		out["resets"] = claudeResets(e)
	}
	// Extra usage, paid for once a limit is reached: amounts come in the currency's smallest unit.
	if e := object(u["extra_usage"]); flag(e["is_enabled"], false) {
		places, ok := number(e["decimal_places"])
		if !ok {
			places = 2
		}
		unit := math.Pow(10, places)
		used, _ := number(e["used_credits"])
		x := map[string]any{"used": used / unit, "currency": "USD"}
		if c := text(e["currency"]); c != "" {
			x["currency"] = c
		}
		if l, ok := number(e["monthly_limit"]); ok {
			x["limit"] = l / unit
		}
		if p, ok := number(e["utilization"]); ok {
			x["pct"] = p
		}
		out["extra"] = x
	}
	return out
}

func claudeResets(e map[string]any) []any {
	// The one Claude Code would use next comes first.
	next, can := text(e["next_grant_id"]), flag(e["eligible"], true)
	grants := slices.Clone(array(e["grants"]))
	first := func(g any) int {
		if next != "" && text(object(g)["id"]) == next {
			return 0
		}
		return 1
	}
	slices.SortStableFunc(grants, func(a, b any) int { return first(a) - first(b) })
	out := []any{}
	for _, v := range grants {
		g := object(v)
		left, ok := number(g["resets_left"])
		if !ok || left <= 0 {
			continue
		}
		name := text(g["label"])
		if name == "" {
			name = "Limit reset"
		}
		o := map[string]any{"name": name, "left": left, "usable": can && flag(g["usable_now"], true)}
		// What it would give back: how much is used of the limits it clears. One that clears the week is a whole
		// reset; the others clear a model's own limit.
		var clears []string
		for _, c := range array(g["clears"]) {
			clears = append(clears, text(c))
		}
		used := object(g["percent_used"])
		o["whole"] = len(clears) == 0 || slices.Contains(clears, "seven_day")
		if len(clears) == 0 {
			for k := range used {
				clears = append(clears, k)
			}
		}
		most, any := 0.0, false
		for _, k := range clears {
			if n, ok := number(used[k]); ok && (!any || n > most) {
				most, any = n, true
			}
		}
		if any {
			o["used"] = most
		}
		if until, ok := millis(g["ends_at"]); ok {
			o["until"] = until
		}
		out = append(out, o)
	}
	return out
}

// claudeUsageFetch has Claude Code's own /usage command fetch fresh usage and save it to the same place, without
// a model call and, with --no-session-persistence, without leaving a session behind.
func (h *host) claudeUsageFetch() any {
	if claude := h.program("claude"); claude != nil {
		h.agent(claude, h.data, 30*time.Second, "-p", "/usage", "--no-session-persistence")
	}
	return h.claudeUsage()
}

// claudeAgents is what `claude agents --json` lists.
func (h *host) claudeAgents() any {
	if claude := h.program("claude"); claude != nil {
		var list any
		if json.Unmarshal(h.agent(claude, h.home, 10*time.Second, "agents", "--json").Out, &list) == nil && list != nil {
			return list
		}
	}
	return []any{}
}

// claudeDefaults is the model and effort in Claude's user settings: `efforts` are the levels it keeps per model.
func (h *host) claudeDefaults() any {
	out := map[string]any{}
	o := readJSON(filepath.Join(h.home, ".claude", "settings.json"))
	if o == nil {
		return out
	}
	if m := text(o["model"]); m != "" {
		out["model"] = m
	}
	efforts := map[string]string{}
	for model, v := range object(o["modelSettings"]) {
		if e := text(object(v)["effortLevel"]); e != "" {
			efforts[model] = e
		}
	}
	out["efforts"] = efforts
	return out
}
