// The door between the page and this program, shaped like the Mac app's: the page asks by `rpc` and tells by
// `still`, and hears back through `__still` calls run in it.
package main

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"sync"
	"time"
)

// message is one thing the page said. Id is 0 when it wants no answer.
type message struct {
	Epoch string          `json:"e"` // which load of the page
	N     uint64          `json:"n"` // its place among that load's messages, from 1
	ID    uint64          `json:"id"`
	M     string          `json:"m"`
	A     json.RawMessage `json:"a"`
}

// inbox puts the page's messages back in the order they were sent: Wails hands each to a goroutine of its own,
// and keystrokes must not overtake each other.
type inbox struct {
	mu    sync.Mutex
	epoch string
	next  uint64
	held  map[uint64]message
	out   chan message
}

func newInbox() *inbox { return &inbox{out: make(chan message, 256)} }

// receive takes a message as it arrives. A first message of a new load is preceded by "page.loaded".
func (b *inbox) receive(raw string) {
	var m message
	if json.Unmarshal([]byte(raw), &m) != nil || m.Epoch == "" || m.N == 0 {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if m.Epoch != b.epoch {
		b.epoch, b.next, b.held = m.Epoch, 1, map[uint64]message{}
		b.out <- message{Epoch: m.Epoch, M: "page.loaded"}
	}
	b.held[m.N] = m
	for {
		n, ok := b.held[b.next]
		if !ok {
			return
		}
		delete(b.held, b.next)
		b.next++
		b.out <- n
	}
}

// outItem is script to run in the page, or output of a run, which is gathered before it is made into script.
type outItem struct {
	js   string
	run  string
	data []byte
}

type outbox struct {
	items chan outItem
	eval  func(js string)
}

func newOutbox() *outbox { return &outbox{items: make(chan outItem, 1024)} }

func (o *outbox) js(script string)            { o.items <- outItem{js: script} }
func (o *outbox) data(run string, p []byte)   { o.items <- outItem{run: run, data: p} }
func (o *outbox) call(fn string, args ...any) { o.js("__still." + fn + "(" + literals(args) + ")") }

// reply answers a request of the load epoch. result is what the page parses; errText, when set, rejects.
func (o *outbox) reply(epoch string, id uint64, result any, errText string) {
	if errText != "" {
		o.js("__reply(" + literals([]any{epoch, id, nil, errText}) + ")")
		return
	}
	raw, err := json.Marshal(result)
	if err != nil {
		o.js("__reply(" + literals([]any{epoch, id, nil, err.Error()}) + ")")
		return
	}
	o.js("__reply(" + literals([]any{epoch, id, string(raw), nil}) + ")")
}

// literals writes values as the arguments of a JavaScript call. JSON is JavaScript, and Go escapes the two
// line separators that would not be.
func literals(args []any) string {
	parts := make([]string, len(args))
	for i, a := range args {
		raw, err := json.Marshal(a)
		if err != nil {
			raw = []byte("null")
		}
		parts[i] = string(raw)
	}
	return strings.Join(parts, ",")
}

// pump runs what is queued, in order. Output after a quiet moment (a typed character coming back) goes to the
// page at once; a stream is gathered for a few milliseconds at a time.
func (o *outbox) pump() {
	var last time.Time
	var js []byte // the script, built in place: output is most of it, and megabytes a second when a program prints
	for first := range o.items {
		batch := []outItem{first}
		size := len(first.data)
		add := func(it outItem) {
			size += len(it.data)
			if n := len(batch) - 1; it.data != nil && batch[n].data != nil && batch[n].run == it.run {
				batch[n].data = append(batch[n].data, it.data...) // each frame is read into a slice of its own
				return
			}
			batch = append(batch, it)
		}
		var wait <-chan time.Time
		if time.Since(last) < 8*time.Millisecond {
			wait = time.After(4 * time.Millisecond)
		}
	gather:
		for size < 1<<20 {
			if wait == nil {
				select {
				case it := <-o.items:
					add(it)
				default:
					break gather
				}
				continue
			}
			select {
			case it := <-o.items:
				add(it)
			case <-wait:
				break gather
			}
		}
		js = js[:0]
		for i, it := range batch {
			if i > 0 {
				js = append(js, ';')
			}
			if it.data == nil {
				js = append(js, it.js...)
				continue
			}
			js = append(append(append(js, "__still.d("...), literals([]any{it.run})...), `,"`...)
			js = append(base64.StdEncoding.AppendEncode(js, it.data), `")`...) // base64 needs no escaping
		}
		o.eval(string(js))
		last = time.Now()
	}
}
