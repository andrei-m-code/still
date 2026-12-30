# Tasks

Known bugs and small things to do. Ideas for what comes next are in [ROADMAP.md](ROADMAP.md).

## Bugs

- [ ] **A Claude that waits for a permission can lose its amber while it still asks.** Seen once, on 30 December 2026,
      in 0.0.26 on a Mac, in a hidden test copy.
  - **What happened:** Claude asked whether it may run `npm test`, and its row said Needs input. The project was then
    switched from the standard view to tiles. The row lost Needs input, the tile had no glow, and ⌘J said "Nothing needs
    your attention." The question was still open in the terminal: Return answered it and Claude went on.
  - **Why it matters:** amber is how one finds the agent that waits. Without it, it waits unseen.
  - **When:** a window of 780 by 922, twelve sessions, nine of them at work. The tile was 10 of the board's 32 lines
    high, so Claude drew its question cut short ("↑ 2 more lines").
  - **Not reproduced:** the same switch kept its amber in four other takes, with tiles 7, 9 and 10 lines high, with and
    without other agents at work.
  - **Where to look (a guess, not confirmed):** what takes `attn` away with no answer given. `pulse` in
    `ui/src/actions.ts` does when `promptText` finds a free prompt on a screen that has been still for 3 s, which a
    question redrawn in a smaller terminal might look like for a moment. The other way is `acknowledge`, by way of
    `onInput`, if something the terminal sends by itself on the switch is taken for a key.
  - **To test:** log each change of `agent`, `attn` and `attn.acked` with the screen as it was then, and switch between
    the two views over and over while a question is open.
