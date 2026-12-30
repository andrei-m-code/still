// Package proc runs a short program and collects what it prints, with a time limit and a size limit.
package proc

import (
	"bytes"
	"context"
	"errors"
	"os/exec"
	"strings"
	"time"
)

// Options are the optional parts of a call.
type Options struct {
	Ctx     context.Context // ends it early, when there is one
	Dir     string
	Env     []string
	Input   []byte
	Timeout time.Duration // 15 seconds when zero
	MaxOut  int           // 32 MB when zero. Output past it is dropped
}

// Output is what a program left.
type Output struct {
	Code int // -1 when it never ran, or was stopped: for taking too long, Err says "Timed out."
	Out  []byte
	Err  string
}

// Text is the output as text.
func (o Output) Text() string { return string(o.Out) }

// limited keeps the first max bytes written to it and drops the rest, so a program that prints without end
// still finishes.
type limited struct {
	buf bytes.Buffer
	max int
}

func (l *limited) Write(p []byte) (int, error) {
	if room := l.max - l.buf.Len(); room > 0 {
		if len(p) > room {
			l.buf.Write(p[:room])
		} else {
			l.buf.Write(p)
		}
	}
	return len(p), nil
}

// Run runs exe with args and waits for it.
func Run(exe string, args []string, o Options) Output {
	if o.Timeout == 0 {
		o.Timeout = 15 * time.Second
	}
	if o.MaxOut == 0 {
		o.MaxOut = 32 << 20
	}
	if o.Ctx == nil {
		o.Ctx = context.Background()
	}
	ctx, cancel := context.WithTimeout(o.Ctx, o.Timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, args...)
	NoWindow(cmd)
	cmd.Dir = o.Dir
	cmd.Env = o.Env
	if o.Input != nil {
		cmd.Stdin = bytes.NewReader(o.Input)
	}
	out := &limited{max: o.MaxOut}
	errs := &limited{max: 1 << 20}
	cmd.Stdout, cmd.Stderr = out, errs
	cmd.WaitDelay = 2 * time.Second
	err := cmd.Run()
	res := Output{Out: out.buf.Bytes(), Err: errs.buf.String()}
	var exit *exec.ExitError
	switch {
	case err == nil:
	case ctx.Err() != nil: // stopped, which Windows reports as an exit with code 1 and nothing said
		res.Code, res.Err = -1, "Timed out."
	case errors.As(err, &exit):
		res.Code = exit.ExitCode()
	default:
		res.Code = -1
		if strings.TrimSpace(res.Err) == "" {
			res.Err = err.Error()
		}
	}
	return res
}
