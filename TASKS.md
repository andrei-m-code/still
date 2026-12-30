# Tasks

Known bugs and small things to do. Ideas for what comes next are in [ROADMAP.md](ROADMAP.md).

## Bugs

- [x] **A Claude that waits for a permission can lose its amber while it still asks.** Fixed on 30 December 2026, after
      0.0.26. It had two causes, both in `ui/src/term.ts`:
  - The terminal tells Claude when it gets or loses the keyboard, and Still took that for typing. So a click on the
    session, a switch of the view or a turn to another app marked the question as seen. This happened every time.
  - Where a terminal gets smaller, its last lines are gone until Claude has drawn anew. A look at the screen in that
    moment took the prompt for free. This was rare.

## To do

- [ ] **Send files in pieces, so that typing doesn't wait for them.** A picture or file that goes along with a message to
      another computer is sent whole, up to 10 MB (`carry` in `ui/src/connect.ts`). At 100 KB/s that takes nearly two
      minutes, and what is typed meanwhile stands in line behind it. It should go a piece at a time, each once the one
      before has arrived, in every client.
- [ ] **Compress what a server sends.** Terminal output shrank to less than a third in a quick check, so opening Still on
      a slow connection could be about three times as fast. Every client has to read it, and say so as it signs in, so
      that older ones still get it plain.
