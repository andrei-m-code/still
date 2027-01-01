// This computer's own sessions while Still runs with no window (boot.go). The page keeps them when a window is
// open; here nobody is there to, so Still does what the page would, in the page's own workspace file:
//
//   - as it starts, it brings back what was running when the computer went down (`reconcile` and `bringBack` in
//     ui/src/actions.ts), and from then on notes which runs have ended;
//   - it is the app their person's other devices ask to start, resume and remove them (`askedFor` there): it says
//     `app.here` to this computer's server, through Still Cloud as any device of the account, and answers.
//
// It doesn't follow what an agent does, so it tells a running one nothing: a new model for it waits for a window, or
// for the agent to stop. A new name is taken at once, and the agent hears of it later (`untold`). Nor does it learn a conversation id that an agent picks by itself.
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
	"maps"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/andrei-m-code/still/shared/client"
)

// How often a Still with no window looks whether a run has ended, and tries again to hear what is asked of it.
const tendBeat, askAgain = 5 * time.Second, 10 * time.Second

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
	raw []byte // as the page wrote it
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
	return do(&absent{h: h, ws: ws, raw: raw})
}

// save writes the workspace with everything where the page had it (order.go).
func (k *absent) save() error {
	was, _ := orderOf(k.raw)
	var out bytes.Buffer
	if err := was.write(&out, k.ws); err != nil {
		return err
	}
	return k.h.save(out.String())
}

// own are this computer's sessions by id: one with a host is on a server, and that server's.
func (k *absent) own() map[string]map[string]any {
	out := map[string]map[string]any{}
	for id, v := range object(k.ws["sessions"]) {
		if s := object(v); s != nil && text(s["host"]) == "" {
			out[id] = s
		}
	}
	return out
}

func lastRun(s map[string]any) map[string]any {
	if runs := objects(s["runs"]); len(runs) > 0 {
		return runs[len(runs)-1]
	}
	return nil
}

func ended(rec map[string]any) bool { return rec != nil && rec["ended"] != nil }

func isAgent(kind string) bool { return kind == "claude" || kind == "codex" || kind == "agy" }

// nowMillis is the time as the page counts it.
func nowMillis() int64 { return time.Now().UnixMilli() }

// randomID is a run's id, as the page makes them (`uid`): it begins with a letter.
func randomID() string {
	const letters = "abcdefghijklmnopqrstuvwxyz0123456789"
	b := make([]byte, 12)
	rand.Read(b)
	for i := range b {
		b[i] = letters[int(b[i])%len(letters)]
	}
	if b[0] < 'a' {
		b[0] = 'r'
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

// settle brings a session's last run in line with its worker, and says whether anything was noted. One that is over
// is marked so, with how it ended. One whose worker is gone with no word was cut off, which is noted only where
// what becomes of it is decided too (cutOff): marked and left, it would be over for good.
func (k *absent) settle(s map[string]any, cutOff bool) bool {
	rec := lastRun(s)
	if rec == nil || ended(rec) {
		return false
	}
	switch st := k.h.runs.Status(text(rec["id"])); {
	case st.S == "exited":
		rec["ended"], rec["code"], rec["sig"] = int64(st.Ended), st.Code, st.Sig
		if st.Ended <= 0 {
			rec["ended"] = nowMillis()
		}
	case st.S == "live" || !cutOff:
		return false
	default:
		rec["ended"], rec["lost"] = nowMillis(), true
	}
	for _, t := range objects(s["tasks"]) { // what it ran in the background went with it
		if text(t["state"]) == "running" {
			t["state"], t["ended"] = "done", rec["ended"]
		}
	}
	return true
}

// tend notes which runs have ended by themselves, so that nothing takes them for cut off later. One that was cut
// off stays as it is: the computer may be going down, and it is to come back after.
func (k *absent) tend() error {
	changed := false
	for _, s := range k.own() {
		changed = k.settle(s, false) || changed
	}
	if !changed {
		return nil
	}
	return k.save()
}

// prune lets go of a session's older runs that are over, journals and all.
func (k *absent) prune(s map[string]any) {
	runs := array(s["runs"])
	if len(runs) <= runsKept {
		return
	}
	kept := []any{}
	for i, r := range runs {
		if rec := object(r); i < len(runs)-runsKept && ended(rec) {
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
	if s["run"] != nil {
		return errNoWindow
	}
	if text(s["kind"]) == "claude" && mode != "bg" && text(s["claudeId"]) == "" {
		s["claudeId"] = randomUUID()
	}
	l := k.h.launchOf(k.ws, s, mode, say)
	cols, rows := k.size(s)
	rec := map[string]any{"id": randomID(), "started": nowMillis(), "mode": mode}
	if l.titled {
		if text(s["kind"]) == "claude" { // it was started with the name
			delete(s, "untold")
		}
		rec["titled"] = true
	}
	if say != "" { // cut off again, it is told again
		rec["busy"] = "working"
	}
	if l.dark != nil {
		rec["dark"] = *l.dark
	}
	s["runs"] = append(array(s["runs"]), rec)
	k.prune(s)
	delete(s, "tasks")
	if err := k.save(); err != nil {
		return err
	}
	extra := map[string]string{"STILL_SESSION": sid}
	for name, v := range l.vars {
		extra[name] = v
	}
	res, err := k.h.spawn(spawnArgs{ID: text(rec["id"]), Cwd: text(s["cwd"]), Argv: l.argv, Cols: cols, Rows: rows, Extra: extra, Asks: asksStill(k.ws, s)})
	if err != nil {
		rec["ended"], rec["error"] = nowMillis(), err.Error()
		k.save()
		return err
	}
	rec["child"] = res.Child
	return k.save()
}

// another begins a new conversation for an agent's session: the old one stays among those it had.
func (k *absent) another(s map[string]any) {
	if id := text(s["claudeId"]); id != "" {
		s["claudeIds"] = append(array(s["claudeIds"]), id)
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
// middle of a turn when the page last looked is told to go on. Each is taken in turn and saved with its new run,
// so one that Still doesn't get to, going down again, is as it was for the next time.
func (k *absent) bringBack() error {
	sessions, changed := k.own(), false
	for _, id := range slices.Sorted(maps.Keys(sessions)) {
		s, rec := sessions[id], lastRun(sessions[id])
		if rec == nil || ended(rec) {
			continue
		}
		// A run of an automation has limits that only the page knows, which goes on with it once there is a window.
		if s["run"] != nil {
			continue
		}
		if !k.settle(s, true) {
			// It ran on while no window was there, which nothing followed: whether it is in a turn isn't known.
			if rec["busy"] != nil {
				delete(rec, "busy")
				changed = true
			}
			continue
		}
		changed = true
		code, exited := number(rec["code"])
		sig, _ := number(rec["sig"])
		switch {
		case flag(rec["userStop"], false) || s["archived"] != nil:
		case text(s["kind"]) == "process" && exited && code == 0 && sig == 0: // a command that had finished by itself
		default:
			if err := k.back(id, s, rec); err != nil {
				log.Println("bringing a session back:", err) // one that can't start doesn't hold up the rest
			}
		}
	}
	if !changed {
		return nil
	}
	return k.save()
}

func (k *absent) back(id string, s, rec map[string]any) error {
	kind, conv := text(s["kind"]), text(s["claudeId"])
	say := map[string]string{"asking": "Still was closed while you were waiting for my answer. Ask me again.", "working": "Continue where you left off."}[text(rec["busy"])]
	switch {
	case !isAgent(kind): // with its folder gone it fails to start, which its row then says
		return k.start(id, "new", "")
	case !k.h.files.Stat(native(text(s["cwd"]))).Exists:
		return errors.New("its workspace is gone")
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
	if k.settle(s, true) {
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
	if !k.h.files.Stat(native(text(s["cwd"]))).Exists {
		return errors.New("Its workspace no longer exists on that computer.")
	}
	switch {
	case !isAgent(kind):
		return k.start(a.Session, "new", "")
	case a.Do == "new" && was != nil:
		k.another(s)
		return k.start(a.Session, "new", "")
	case text(s["bg"]) != "":
		return k.start(a.Session, "bg", "")
	case a.Do != "resume" || text(s["claudeId"]) == "":
		return k.start(a.Session, "new", "")
	case k.h.hasConversation(s):
		return k.start(a.Session, "resume", "")
	}
	return errors.New("It has no saved conversation to resume. Start a new one.")
}

// set gives a session another name, command, model or effort. For a new model a running agent would have to be started
// again once it rests, which takes the page.
func (k *absent) set(s map[string]any, a asking) error {
	kind, changed := text(s["kind"]), false
	agentRuns := isAgent(kind) && k.live(s)
	if a.Name != nil {
		if name := strings.Join(strings.Fields(*a.Name), " "); name != "" && name != text(s["name"]) {
			s["name"], s["named"], changed = name, true, true
			if isAgent(kind) && lastRun(s) != nil {
				s["untold"] = true // the page tells it, as soon as a window follows it
			}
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

// forget removes a session that isn't running, with what it printed. A tab of it stays where it was and says in
// the page that the session was removed: laying a canvas out again is the page's.
func (k *absent) forget(id string, s map[string]any) error {
	delete(object(k.ws["sessions"]), id)
	without := func(list any) []any {
		return slices.DeleteFunc(slices.Clone(array(list)), func(x any) bool { return x == any(id) })
	}
	for _, p := range objects(k.ws["projects"]) {
		if p["sessions"] != nil {
			p["sessions"] = without(p["sessions"])
		}
	}
	if k.ws["hiddenRecent"] != nil {
		k.ws["hiddenRecent"] = without(k.ws["hiddenRecent"])
	}
	if err := k.save(); err != nil {
		return err
	}
	for _, rec := range objects(s["runs"]) {
		k.h.runs.Delete(text(rec["id"]))
	}
	return nil
}

// trouble is said in the log when it begins and when it changes, not at every try: nobody sits at this computer
// to see it, and the log is where its person looks.
type trouble string

func (t *trouble) log(what string, err error) {
	now := ""
	if err != nil {
		now = err.Error()
	}
	if now != "" && now != string(*t) {
		log.Println(what, now)
	}
	*t = trouble(now)
}

// tendSessions is a Still with no window keeping this computer's sessions, until it is told to stop.
func (h *host) tendSessions(stop <-chan struct{}) {
	var said trouble
	do := func(what func(*absent) error) {
		// No workspace yet, or a window that has it, is no trouble.
		if err := h.inWorkspace(what); err != errOpening && !errors.Is(err, os.ErrNotExist) {
			said.log("sessions:", err)
		}
	}
	do((*absent).bringBack)
	go h.hearAsks(stop)
	for {
		select {
		case <-stop:
			return
		case <-time.After(tendBeat):
			do((*absent).tend)
		}
	}
}

// hearAsks keeps a connection to this computer's server for as long as that runs, as the app whose sessions it
// shows. It is found dead and kept alive as a window's is.
func (h *host) hearAsks(stop <-chan struct{}) {
	var said trouble
	for {
		s := h.remote.server
		if at, id := h.remote.signedIn(), s.computer(); at != nil && id != "" && s.on() {
			said.log("hearing what is asked:", h.hearAt(at, id, stop, deadAfter, pingEvery))
		}
		select {
		case <-stop:
			return
		case <-time.After(askAgain):
		}
	}
}

// hearAt is one such connection until it ends. An error is why it never came to answer.
func (h *host) hearAt(at *cloudAt, computer string, stop <-chan struct{}, idle, ping time.Duration) error {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	w, err := at.dial(ctx, computer)
	if err != nil {
		return err
	}
	w.SetIdle(idle) // silence for this long is a dead connection,
	c, err := client.Over(ctx, w, "")
	if err != nil {
		return err
	}
	defer c.Close()
	go func() { // and it asks often enough itself that a live one is never silent, however seldom the server asks
		for {
			select {
			case <-c.Done():
				return
			case <-time.After(ping):
				if w.Ping() != nil {
					return
				}
			}
		}
	}()
	key, err := h.remote.deviceKey()
	if err != nil {
		return err
	}
	if c.Hello.Cloud == "" {
		return errors.New("this computer’s server isn’t reached through Still Cloud")
	}
	if _, err := c.Cloud(key, computerName()); err != nil {
		return err
	}
	return h.answerAsks(c, stop)
}

// answerAsks is the app on a connection that is signed in, until that ends: what is asked is done one at a time,
// in the order it came.
func (h *host) answerAsks(c *client.Client, stop <-chan struct{}) error {
	// Nobody sits here: it says so, and a page leaves it out of who is there.
	c.Call("presence.set", map[string]any{"on": "nobody"}, nil)
	if err := c.Call("app.here", struct{}{}, nil); err != nil {
		return err
	}
	for {
		select {
		case <-stop:
			return nil
		case <-c.Done():
			return nil
		case ev := <-c.Events:
			var a asking
			if ev.Name != "ask" || json.Unmarshal(ev.Data, &a) != nil {
				continue
			}
			why := ""
			if err := h.inWorkspace(func(k *absent) error { return k.asked(a) }); err != nil {
				why = err.Error()
			}
			c.Call("app.done", map[string]any{"n": a.N, "error": why}, nil)
		}
	}
}
