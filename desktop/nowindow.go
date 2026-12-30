// This computer's own sessions while Still runs with no window (boot.go). The page keeps them when a window is
// open; here nobody is there to, so Still does what the page would, in the page's own workspace file:
//
//   - as it starts, it brings back what was running when the computer went down (`reconcile` and `bringBack` in
//     ui/src/actions.ts), and from then on notes which runs have ended;
//   - it is the app their person's other devices ask to start, resume and remove them (`askedFor` there): it says
//     `app.here` to this computer's server, through Still Cloud as any device of the account, and answers.
//
// It doesn't follow what an agent does, so it tells a running one nothing: a new name or model for it waits for a
// window, or for the agent to stop.
//
// It touches the workspace only while it holds the lock of a Still with a window, which reads the file once it has
// that lock itself: the two never write over each other.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/andrei-m-code/still/shared/client"
)

// How often a Still with no window looks whether a run has ended, and tries again to hear what is asked of it.
var tendBeat, askAgain = 5 * time.Second, 10 * time.Second

// Its connection is found dead and kept alive as a window's is.
var askIdle, askPing = deadAfter, pingEvery

const runsKept = 3 // RUNS_KEPT in the page

var (
	errOpening  = errors.New("Still is opening on that computer. Try again in a moment.")
	errNoWindow = errors.New("Still has no window open on that computer. Stop the session first, or open Still there.")
	errUnread   = errors.New("Still on that computer didn’t answer.") // its workspace can't be read: nothing is done
	errGone     = errors.New("This session is gone.")
	tending     sync.Mutex // one thing at a time is done with the workspace
)

// absent is the saved workspace in the hands of a Still with no window.
type absent struct {
	h   *host
	ws  map[string]any
	was *order // how the page wrote it
}

// order is the order of a JSON document's keys, which a map loses. The page lists some of what it saves in the
// order it is saved in (canvases, archived sessions), so what is written back keeps it.
type order struct {
	keys  []string
	kids  map[string]*order
	items []*order
}

func orderOf(dec *json.Decoder) (*order, error) {
	tok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	o := &order{}
	switch tok {
	case json.Delim('{'):
		o.kids = map[string]*order{}
		for dec.More() {
			k, err := dec.Token()
			if err != nil {
				return nil, err
			}
			key, _ := k.(string)
			kid, err := orderOf(dec)
			if err != nil {
				return nil, err
			}
			if _, twice := o.kids[key]; !twice {
				o.keys = append(o.keys, key)
			}
			o.kids[key] = kid
		}
	case json.Delim('['):
		for dec.More() {
			kid, err := orderOf(dec)
			if err != nil {
				return nil, err
			}
			o.items = append(o.items, kid)
		}
	default:
		return nil, nil
	}
	_, err = dec.Token() // what closes it
	return o, err
}

// write is v as JSON, its keys in the order they had: new ones come after, by name.
func write(out *bytes.Buffer, v any, was *order) error {
	switch x := v.(type) {
	case map[string]any:
		keys, seen := make([]string, 0, len(x)), make(map[string]bool, len(x))
		if was != nil {
			for _, k := range was.keys {
				if _, ok := x[k]; ok {
					keys, seen[k] = append(keys, k), true
				}
			}
		}
		had := len(keys)
		for k := range x {
			if !seen[k] {
				keys = append(keys, k)
			}
		}
		sort.Strings(keys[had:])
		out.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				out.WriteByte(',')
			}
			if err := write(out, k, nil); err != nil {
				return err
			}
			out.WriteByte(':')
			var kid *order
			if was != nil {
				kid = was.kids[k]
			}
			if err := write(out, x[k], kid); err != nil {
				return err
			}
		}
		out.WriteByte('}')
	case []any:
		out.WriteByte('[')
		for i, item := range x {
			if i > 0 {
				out.WriteByte(',')
			}
			var kid *order
			if was != nil && i < len(was.items) {
				kid = was.items[i]
			}
			if err := write(out, item, kid); err != nil {
				return err
			}
		}
		out.WriteByte(']')
	default:
		var one bytes.Buffer
		enc := json.NewEncoder(&one)
		enc.SetEscapeHTML(false)
		if err := enc.Encode(x); err != nil {
			return err
		}
		out.Write(bytes.TrimSuffix(one.Bytes(), []byte("\n")))
	}
	return nil
}

// inWorkspace does something with the workspace as it is saved now, unless a Still with a window has it.
func (h *host) inWorkspace(do func(k *absent) error) error {
	tending.Lock()
	defer tending.Unlock()
	lock, free := tryHold(h.remote.server.window())
	if !free {
		return errOpening
	}
	if lock != nil {
		defer lock.Close()
	}
	raw, err := os.ReadFile(h.workspace())
	if err != nil {
		return err
	}
	var ws map[string]any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber() // what isn't touched goes back as it was written
	if err := dec.Decode(&ws); err != nil || fmt.Sprint(ws["v"]) != "1" {
		return errUnread // and it is never written over
	}
	was, err := orderOf(json.NewDecoder(bytes.NewReader(raw)))
	if err != nil {
		return errUnread
	}
	return do(&absent{h: h, ws: ws, was: was})
}

func (k *absent) save() error {
	var out bytes.Buffer
	if err := write(&out, k.ws, k.was); err != nil {
		return err
	}
	return k.h.save(out.String())
}

// own are this computer's sessions by id: one with a host is on a server, and that server's.
func (k *absent) own() map[string]map[string]any {
	out := map[string]map[string]any{}
	for id, v := range obj(k.ws["sessions"]) {
		if s := obj(v); s != nil && text(s["host"]) == "" {
			out[id] = s
		}
	}
	return out
}

func lastRun(s map[string]any) map[string]any {
	if runs := runsOf(s); len(runs) > 0 {
		return runs[len(runs)-1]
	}
	return nil
}

func ended(rec map[string]any) bool { return rec != nil && rec["ended"] != nil }

func isAgent(kind string) bool { return kind == "claude" || kind == "codex" || kind == "agy" }

func num(v any) (float64, bool) {
	switch n := v.(type) {
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	case float64:
		return n, true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	}
	return 0, false
}

func now() int64 { return time.Now().UnixMilli() }

// randomID is a run's id, as the page makes them.
func randomID() string {
	const letters = "abcdefghijklmnopqrstuvwxyz0123456789"
	b := make([]byte, 12)
	rand.Read(b)
	for i := range b {
		b[i] = letters[int(b[i])%len(letters)]
	}
	return string(b)
}

func randomUUID() string {
	var b [16]byte
	rand.Read(b[:])
	b[6], b[8] = b[6]&0x0f|0x40, b[8]&0x3f|0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func (k *absent) live(s map[string]any) bool {
	rec := lastRun(s)
	return rec != nil && !ended(rec) && k.h.runs.Status(text(rec["id"])).S == "live"
}

// settle brings a session's last run in line with its worker: one that is over is marked so, with how it ended.
// It says whether anything was noted.
func (k *absent) settle(s map[string]any) bool {
	rec := lastRun(s)
	if rec == nil || ended(rec) {
		return false
	}
	switch st := k.h.runs.Status(text(rec["id"])); st.S {
	case "live":
		return false
	case "exited":
		rec["ended"], rec["code"], rec["sig"] = int64(st.Ended), st.Code, st.Sig
		if st.Ended <= 0 {
			rec["ended"] = now()
		}
	default: // its worker is gone and left no word
		rec["ended"], rec["lost"] = now(), true
	}
	for _, t := range tasksOf(s) { // what it ran in the background went with it
		if text(t["state"]) == "running" {
			t["state"], t["ended"] = "done", rec["ended"]
		}
	}
	return true
}

func tasksOf(s map[string]any) []map[string]any {
	list, _ := s["tasks"].([]any)
	out := make([]map[string]any, 0, len(list))
	for _, t := range list {
		if m := obj(t); m != nil {
			out = append(out, m)
		}
	}
	return out
}

// tend notes which runs have ended by themselves, so that nothing takes them for cut off later.
func (k *absent) tend() error {
	changed := false
	for _, s := range k.own() {
		changed = k.settle(s) || changed
	}
	if !changed {
		return nil
	}
	return k.save()
}

// prune lets go of a session's older runs that are over, journals and all.
func (k *absent) prune(s map[string]any) {
	runs, _ := s["runs"].([]any)
	if len(runs) <= runsKept {
		return
	}
	kept := []any{}
	for i, r := range runs {
		if rec := obj(r); i < len(runs)-runsKept && ended(rec) {
			k.h.runs.Delete(text(rec["id"]))
			continue
		}
		kept = append(kept, r)
	}
	s["runs"] = kept
}

// size is the terminal a session's new run gets: its last one's, since no window is there to give one.
func (k *absent) size(s map[string]any) (cols, rows int) {
	if rec := lastRun(s); rec != nil {
		was := k.h.runs.History(text(rec["id"]), 1)
		cols, rows = was.Cols, was.Rows
	}
	if cols < 20 || rows < 5 {
		cols, rows = 120, 36
	}
	return cols, rows
}

// start runs a session's program: `launch` in the page. What is to start is on record before anything does.
func (k *absent) start(sid, mode, say string) error {
	s := k.own()[sid]
	if s == nil {
		return errGone
	}
	if text(s["kind"]) == "claude" && mode != "bg" && text(s["claudeId"]) == "" {
		s["claudeId"] = randomUUID()
	}
	l := k.h.launchOf(k.ws, s, mode, say)
	cols, rows := k.size(s)
	rec := map[string]any{"id": randomID(), "started": now(), "mode": mode}
	if l.titled {
		rec["titled"] = true
	}
	if l.dark != nil {
		rec["dark"] = *l.dark
	}
	runs, _ := s["runs"].([]any)
	s["runs"] = append(runs, rec)
	k.prune(s)
	delete(s, "tasks")
	if err := k.save(); err != nil {
		return err
	}
	extra := map[string]string{"STILL_SESSION": sid}
	for name, v := range l.vars {
		extra[name] = v
	}
	res, err := k.h.spawn(spawnArgs{ID: text(rec["id"]), Cwd: text(s["cwd"]), Argv: l.argv, Cols: cols, Rows: rows, Extra: extra})
	if err != nil {
		rec["ended"], rec["error"] = now(), err.Error()
		k.save()
		return err
	}
	rec["child"] = res.Child
	return k.save()
}

// another begins a new conversation for an agent's session: the old one stays among those it had.
func (k *absent) another(s map[string]any) {
	if id := text(s["claudeId"]); id != "" {
		had, _ := s["claudeIds"].([]any)
		s["claudeIds"] = append(had, id)
	}
	delete(s, "claudeId")
	delete(s, "bg")
	if text(s["kind"]) == "claude" { // the others pick their own id and report it
		s["claudeId"] = randomUUID()
	}
}

// bringBack starts again what was running when Still last went down with the computer: an agent goes back into
// its conversation, a shell or a process starts anew. A run that isn't marked ended and has no worker was cut off;
// one the page saw end, one its person stopped and one that is archived stay as they are. An agent that was in the
// middle of a turn when the page last looked is told to go on.
func (k *absent) bringBack() error {
	sessions, was := k.own(), map[string]map[string]any{}
	ids := make([]string, 0, len(sessions))
	for id := range sessions {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	changed := false
	for _, id := range ids {
		s, rec := sessions[id], lastRun(sessions[id])
		if rec == nil || ended(rec) {
			continue
		}
		if k.live(s) {
			// It ran on while no window was there, which nothing followed: whether it is in a turn isn't known.
			if rec["busy"] != nil {
				delete(rec, "busy")
				changed = true
			}
			continue
		}
		if !flag(rec["userStop"], false) && s["archived"] == nil {
			was[id] = rec
		}
		changed = k.settle(s) || changed
	}
	if changed {
		if err := k.save(); err != nil {
			return err
		}
	}
	for _, id := range ids {
		s, rec := sessions[id], was[id]
		if rec == nil {
			continue
		}
		// A command that had finished by itself is not run again.
		if code, ok := num(rec["code"]); text(s["kind"]) == "process" && ok && code == 0 && !truthy(rec["sig"]) {
			continue
		}
		if err := k.back(id, s, rec); err != nil {
			log.Println("bringing a session back:", err) // one that can't start doesn't hold up the rest
		}
	}
	return nil
}

func truthy(v any) bool {
	n, _ := num(v)
	return n != 0
}

func (k *absent) back(id string, s, rec map[string]any) error {
	kind, conv := text(s["kind"]), text(s["claudeId"])
	say := map[string]string{"asking": "Still was closed while you were waiting for my answer. Ask me again.", "working": "Continue where you left off."}[text(rec["busy"])]
	switch {
	case !exists(native(text(s["cwd"]))):
		return errors.New("its workspace is gone")
	case !isAgent(kind):
		return k.start(id, "new", "")
	case text(s["bg"]) != "" && text(rec["mode"]) == "bg":
		return k.start(id, "bg", "")
	case conv == "":
		return k.start(id, "new", "")
	case !k.h.hasConversation(s): // one that never had a prompt has nothing to resume
		if kind != "claude" {
			k.another(s)
		}
		return k.start(id, "new", "")
	}
	return k.start(id, "resume", say)
}

// asking is what the server passes on: something to do with a session of this app's.
type asking struct {
	N       uint64  `json:"n"`
	Session string  `json:"session"`
	Do      string  `json:"do"`
	Name    *string `json:"name"`
	Command *string `json:"command"`
	Model   *string `json:"model"`
	Effort  *string `json:"effort"`
}

// asked does it, as the page would if it were asked there (`askedFor`).
func (k *absent) asked(a asking) error {
	s := k.own()[a.Session]
	if s == nil {
		return errGone
	}
	kind := text(s["kind"])
	if k.settle(s) {
		k.save()
	}
	was := lastRun(s)
	switch a.Do {
	case "set":
		return k.set(s, a)
	case "remove":
		for i := 0; i < 50 && k.live(s); i++ { // it was stopped a moment ago
			time.Sleep(100 * time.Millisecond)
		}
		if k.live(s) {
			return errors.New("It is still running. Stop it first.")
		}
		return k.forget(a.Session, s)
	}
	if k.live(s) {
		return nil
	}
	if !exists(native(text(s["cwd"]))) {
		return errors.New("Its workspace no longer exists on that computer.")
	}
	var err error
	switch {
	case !isAgent(kind):
		err = k.start(a.Session, "new", "")
	case a.Do == "new" && was != nil:
		k.another(s)
		err = k.start(a.Session, "new", "")
	case text(s["bg"]) != "":
		err = k.start(a.Session, "bg", "")
	case a.Do != "resume" || text(s["claudeId"]) == "":
		err = k.start(a.Session, "new", "")
	case k.h.hasConversation(s):
		err = k.start(a.Session, "resume", "")
	default:
		return errors.New("It has no saved conversation to resume. Start a new one.")
	}
	if err != nil {
		return err
	}
	if rec := lastRun(s); rec == nil || text(rec["error"]) != "" {
		return errors.New("It didn’t start.")
	}
	return nil
}

// set gives a session another name, command, model or effort. A running agent would have to be told, or started
// again once it rests, which takes the page.
func (k *absent) set(s map[string]any, a asking) error {
	kind, changed := text(s["kind"]), false
	agentRuns := isAgent(kind) && k.live(s)
	if a.Name != nil {
		if name := strings.Join(strings.Fields(*a.Name), " "); name != "" && name != text(s["name"]) {
			if agentRuns && flag(lastRun(s)["titled"], false) {
				return errNoWindow
			}
			s["name"], s["named"], changed = name, true, true
		}
	}
	if a.Command != nil && *a.Command != "" && kind == "process" && *a.Command != text(s["command"]) {
		s["command"], changed = *a.Command, true
	}
	for key, want := range map[string]*string{"model": a.Model, "effort": a.Effort} {
		if want == nil || !isAgent(kind) || *want == text(s[key]) {
			continue
		}
		if agentRuns && text(lastRun(s)["mode"]) != "bg" {
			return errNoWindow
		}
		if changed = true; *want == "" {
			delete(s, key)
		} else {
			s[key] = *want
		}
	}
	if !changed {
		return nil
	}
	return k.save()
}

// forget removes a session that isn't running, with what it printed. Its tabs go too; a pane they leave empty
// stays, for the page to lay out.
func (k *absent) forget(id string, s map[string]any) error {
	delete(obj(k.ws["sessions"]), id)
	without := func(list any) []any {
		all, _ := list.([]any)
		return slices.DeleteFunc(slices.Clone(all), func(x any) bool { return x == any(id) })
	}
	projects, _ := k.ws["projects"].([]any)
	for _, p := range projects {
		if p := obj(p); p != nil && p["sessions"] != nil {
			p["sessions"] = without(p["sessions"])
		}
	}
	if k.ws["hiddenRecent"] != nil {
		k.ws["hiddenRecent"] = without(k.ws["hiddenRecent"])
	}
	for _, c := range obj(k.ws["canvases"]) {
		closeTabs(obj(c)["tree"], id)
	}
	if err := k.save(); err != nil {
		return err
	}
	for _, rec := range runsOf(s) {
		k.h.runs.Delete(text(rec["id"]))
	}
	return nil
}

// closeTabs takes a session's tabs out of a canvas's panes.
func closeTabs(node any, sid string) {
	n := obj(node)
	for _, kid := range anyList(n["kids"]) {
		closeTabs(kid, sid)
	}
	tabs, ok := n["tabs"].([]any)
	if !ok {
		return
	}
	active, _ := num(n["active"])
	kept := []any{}
	for i, t := range tabs {
		if v := obj(t); text(v["t"]) == "s" && text(v["sid"]) == sid {
			if float64(i) < active {
				active--
			}
			continue
		}
		kept = append(kept, t)
	}
	if len(kept) == len(tabs) {
		return
	}
	n["tabs"], n["active"] = kept, int(max(0, min(active, float64(len(kept)-1))))
}

func anyList(v any) []any { l, _ := v.([]any); return l }

// tendSessions is a Still with no window keeping this computer's sessions, until it is told to stop.
func (h *host) tendSessions(stop <-chan struct{}) {
	if err := h.inWorkspace((*absent).bringBack); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Println("sessions:", err)
	}
	go h.hearAsks(stop)
	for {
		select {
		case <-stop:
			return
		case <-time.After(tendBeat):
			h.inWorkspace((*absent).tend)
		}
	}
}

// hearAsks keeps a connection to this computer's server for as long as that runs, as the app whose sessions it
// shows.
func (h *host) hearAsks(stop <-chan struct{}) {
	for {
		s := h.remote.server
		if at, id := h.remote.signedIn(), s.computer(); at != nil && id != "" && s.on() {
			h.hearAt(at, id, stop)
		}
		select {
		case <-stop:
			return
		case <-time.After(askAgain):
		}
	}
}

func (h *host) hearAt(at *cloudAt, computer string, stop <-chan struct{}) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	w, err := at.dial(ctx, computer)
	if err != nil {
		return
	}
	w.SetIdle(askIdle) // silence for this long is a dead connection,
	c, err := client.Over(ctx, w, "")
	if err != nil {
		return
	}
	defer c.Close()
	go func() { // and it asks often enough itself that a live one is never silent, however seldom the server asks
		for {
			select {
			case <-c.Done():
				return
			case <-time.After(askPing):
				if w.Ping() != nil {
					return
				}
			}
		}
	}()
	key, err := h.remote.deviceKey()
	if err != nil || c.Hello.Cloud == "" {
		return
	}
	if _, err := c.Cloud(key, computerName()); err != nil {
		return
	}
	h.answerAsks(c, stop)
}

// answerAsks is the app on a connection that is signed in, until that ends.
func (h *host) answerAsks(c *client.Client, stop <-chan struct{}) {
	// Nobody sits here: it says so, and a page leaves it out of who is there.
	c.Call("presence.set", map[string]any{"on": "nobody"}, nil)
	if c.Call("app.here", struct{}{}, nil) != nil {
		return
	}
	for {
		select {
		case <-stop:
			return
		case <-c.Done():
			return
		case ev := <-c.Events:
			var a asking
			if ev.Name != "ask" || json.Unmarshal(ev.Data, &a) != nil {
				continue
			}
			go func() {
				why := ""
				if err := h.inWorkspace(func(k *absent) error { return k.asked(a) }); err != nil {
					why = err.Error()
				}
				c.Call("app.done", map[string]any{"n": a.N, "error": why}, nil)
			}()
		}
	}
}
