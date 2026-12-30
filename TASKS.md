# Tasks

Known bugs and small things to do. Ideas for what comes next are in [ROADMAP.md](ROADMAP.md).

## Bugs

- [x] **A Claude that waits for a permission can lose its amber while it still asks.** Fixed on 30 December 2026, after
      0.0.26. It had two causes, both in `ui/src/term.ts`:
  - The terminal tells Claude when it gets or loses the keyboard, and Still took that for typing. So a click on the
    session, a switch of the view or a turn to another app marked the question as seen. This happened every time.
  - Where a terminal gets smaller, its last lines are gone until Claude has drawn anew. A look at the screen in that
    moment took the prompt for free. This was rare.
