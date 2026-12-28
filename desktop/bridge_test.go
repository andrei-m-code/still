package main

import (
	"testing"
	"time"
)

func TestPumpWritesWhatIsQueuedAsOneScript(t *testing.T) {
	out := newOutbox()
	got := make(chan string, 1)
	out.eval = func(js string) { got <- js }
	out.call("info", "r1", "x")
	out.data("r1", []byte("one "))
	out.data("r1", []byte("two")) // joins the output before it
	out.data(`r"2`, []byte{0xff, 0})
	out.reply("e", 7, true, "")
	go out.pump()
	want := `__still.info("r1","x");__still.d("r1","b25lIHR3bw==");__still.d("r\"2","/wA=");__reply("e",7,"true",null)`
	select {
	case js := <-got:
		if js != want {
			t.Errorf("the script:\n got %s\nwant %s", js, want)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("nothing was run")
	}
}
