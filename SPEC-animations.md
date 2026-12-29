# Animations

What should move in Still, how, and what should not. A spec, written December 2026. Steps 1 and 2 of the
[order of work](#order-of-work) are built: the issues at the end, the two tokens, 10, 13, 14 and 15, and the Sessions
list (1 to 5) on `glide` in `motion.ts`. The rest is not.

The aim is an app that feels finished. You start a session and see where it went. You close one and the gap closes.
Nobody should notice an animation. They should notice that they never lost their place.

Size is as in `ROADMAP.md`: **S** is one or two files, **M** is more than that.

| # | Animation | Size | |
| --- | --- | --- | --- |
| [1](#1-a-new-session-in-the-list) | A new session in the list | M | core |
| [2](#2-a-session-that-leaves-the-list) | A session that leaves the list | with 1 | core |
| [3](#3-folding-and-unfolding) | Folding and unfolding | with 1 | core |
| [4](#4-reordering) | Reordering | with 1 | core |
| [5](#5-working-finished-needs-you) | Working, finished, needs you | S | core |
| [6](#6-a-new-pane-tab-or-window) | A new pane, tab or window | M | core |
| [7](#7-a-terminals-first-output) | A terminal's first output | S | core |
| [8](#8-tabs) | Tabs: closing, moving, the underline | S | core |
| [9](#9-the-windows-view) | The windows view: landing and making room | M | core |
| [10](#10-where-a-drag-will-land) | Where a drag will land | S | repair |
| [11](#11-panels-that-close) | Panels that close | S | core |
| [12](#12-segmented-controls) | Segmented controls | S | nice |
| [13](#13-keep-awake) | Keep Awake | S | repair |
| [14](#14-usage-bars) | Usage bars | S | repair |
| [15](#15-send-and-stop) | Send and Stop | S | nice |
| [16](#16-a-step-that-is-done) | A step that is done | S | nice |
| [17](#17-changes-and-files) | Changes and Files | S | nice |
| [18](#18-the-sidebar-itself) | The sidebar itself | S | nice |
| [19](#19-back-on-a-phone) | Back, on a phone | S | nice |

*Repair* means the motion is already designed in `style.css` and never plays. That and the other things found wrong on the way
are at the end, under [Issues in the app today](#issues-in-the-app-today). They come first in the work.

## Rules

1. **Motion explains a change.** Something came, went, moved or finished. If nothing changed, nothing moves.
2. **Once, and short.** 120 ms for what leaves or changes state, 180 ms for what arrives or moves. No delays, no
   staggering, no bounce on anything larger than a dot.
3. **Never in the way.** The new state is real on the first frame: laid out, clickable, with the keyboard where it
   belongs. The animation only draws the way there. A key or a click never waits for one.
4. **Small distances, or true ones.** Something that moved comes from where it was. Something new fades in where it
   stands. Nothing flies in from an edge.
5. **Transform and opacity.** A terminal is laid out once and never has its width or height animated: each step would
   resize its program. A small thing (a thumb, a bar, a fold's edge) may repaint for its 180 ms. Nothing new is endless.
6. **Quiet on a large change.** No motion at launch, on the first draw of a list, on switching workspace, while the
   window is out of sight, or when more than 12 things arrive at once (an import, a server that connects).
7. **No setting.** Reduce Motion in the system turns it off.

## Timing

Two durations beside the curve that is there, in `:root`:

| Token | Value | For |
| --- | --- | --- |
| `--quick` | `.12s` | leaving, a change of state |
| `--move` | `.18s` | arriving, making room, sliding |
| `--ease` | `cubic-bezier(.2, .8, .2, 1)` | everything (exists) |
| pop | `cubic-bezier(.3, 1.4, .6, 1)`, 260 ms | dots, checks and faces only (exists, in `popFaces`) |

What moves today stays as it is: popovers, sheets, the conversation's `m-rise`, the sparks and rings, the glow of a
window that needs you.

## How it is built

### Why CSS alone doesn't do it

Still redraws by replacing. `renderCanvas` and `renderToolbar` build everything anew, and `setKids` puts a new node in
place of any that differs. So:

- a CSS entrance on `.row`, `.tab` or `.win` would play again on every redraw;
- a CSS transition on a class such as `.open` or `.on` never runs, because the node with the new class never had the old one.

What persists is the key: a session's id, a view's key, a project's id. Motion hangs on that.

### `ui/src/motion.ts`

One small file (under 150 lines, no dependency) which generalizes what `popFaces` does with its `seen` set:

- `glide(name, read)`, called through `afterRender`. `read` returns what is on screen by key, with its place. Compared with
  the last time: a new key fades in, a key whose place changed glides from the old one, a key that is gone is
  forgotten. It is the FLIP technique, played with `Element.animate`.
- `leave(el)`: makes an element `inert`, fades it over `--quick`, and removes it. For panels, which are live elements.
- `thumb(group)`: slides the marker of a segmented control or tab strip from the last choice to this one.
- `calm()`: whether Reduce Motion is on. Every function above asks it first and then only does the end state.

Four things a prototype in a running copy showed to matter:

- **A redraw in the middle.** Agents redraw the lists often, so a moving row may be replaced in mid-flight. Keep each
  motion by key with its start time and give the new node the same animation with the same `startTime`. It goes on where
  it was.
- **Cards move as blocks.** With the Cards layout a workspace's sessions stand on their block's own background (`.kids`).
  Move the block, and measure its rows against the block. Rows measured against the list move twice and slide off their card.
- **Measure after everything is drawn**, in `afterRender`, all reads before any write, so it costs one layout.
- **Offsets, not screen positions** (`offsetTop`), or scrolling counts as moving.

What leaves a list isn't played out: it goes at once and the rest closes the gap. A ghost of the row would lie under
the names sliding over it, and `setKids` would take it for a row.

## The Sessions list

### 1. A new session in the list

- **When** a session is started here, by you, or appears in a shared workspace.
- **What is seen** The rows below move down to make room, and the new row fades in where it stands. One movement.
- **How** Rows below: `translateY` from their old place, `--move`. The new row: opacity 0 to 1, `--move`, with no movement of its own.
- **An agent asks for its name first.** The field has the keyboard on the first frame, and typing works while the row
  is still fading in. The row doesn't fade a second time when the name is given.
- **Escape there** takes the session back: the row goes and the gap closes (2).
- **Where** `glide` after `renderSessions` in `sidebar.ts`, keyed by session id, project id and block.
- **Not** when the list is first drawn, comes back from Files or Changes, or was scrolled past the row.

### 2. A session that leaves the list

- **When** it is removed (its five seconds are over, or at once), archived, or moves to History.
- **What is seen** The row goes, and the rows below close the gap.
- **How** As in 1, upward. The ring that counts down the five seconds stays as it is, and Cancel just takes it away.
- **Not** a red flash, a shrinking row or a slide to the side. It was asked for, and it is done.

### 3. Folding and unfolding

- **When** a workspace, History, a session's background tasks, a computer or Archived is folded or opened.
- **What is seen** Opening: the arrow turns, the block uncovers from its top edge down, and what is below makes room at
  the same pace. Closing: the content goes, the arrow turns back, and what is below moves up.
- **How** The block: `clip-path: inset(0 0 <h> 0)` to `inset(0)` over `--move`, its rows standing still. In a card, with the card's
  corners (`round 0 0 10px 10px`), so the edge that moves is round. The arrow: 90 degrees, the same time. What is below: `glide`.
- **Where** The same call as 1. The arrow is turned by key too, and its dead CSS transitions go.
- **Not** when a workspace opens because you activated it from somewhere else, such as search.

### 4. Reordering

- **When** a session or a workspace is dropped in a new place.
- **What is seen** The rows between the old place and the new one move over by one, and the dragged row glides to its own.
- **How** Nothing of its own: `glide` sees the new places. The drop line stays as it is.
- **Not** while dragging. The line says where it will land, and the list holds still under the pointer.

### 5. Working, finished, needs you

The moment that matters most in Still, and today it is a swap from one frame to the next.

- **When** the status at the right of a row changes.
- **What is seen** Finished unseen: the ring is gone and the dot pops in its place, once. Question or Needs input: the words
  fade in. Everything else (Exited, Offline, Starting…) changes with no motion.
- **How** Dot: scale .3 to 1 with opacity, the pop curve, 260 ms, as a face arrives. Words: opacity, `--move`.
- **Where** `statusText` in `sidebar.ts`, keyed by session and kind of status. Only when the last status is known.
- **Not** a pulse, a colored row, a glow or a sound. The row's status is the only thing that marks it, and the window's
  glow is there already. A muted session's words don't fade in.

## Panes, tabs and windows

### 6. A new pane, tab or window

The other half of starting a session. It happens together with 1, so the eye goes from the row to the place.

- **When** a session, a file or a diff opens in a pane, tab or window that wasn't there.
- **What is seen** *Tab:* its label fades in, and tabs to the right move over. *Pane:* it fades in where it stands, beside one that
  already has its new size. *Window:* it fades in and grows a little.
- **How** Opacity over `--move`. A window also scales from .97. Neither pane nor terminal is scaled or slid.
- **Where** `glide` after `renderCanvas`, keyed by group and by `vkey`.
- **Each terminal is resized once**, by its layout, as today. The scale doesn't count: a transform changes no size that
  a `ResizeObserver` sees.
- **Not** when a workspace is switched or a tab is chosen. Those show what was there already.

### 7. A terminal's first output

- **When** a program is started in a terminal that is empty.
- **What is seen** The first screen fades in whole, where today an empty pane fills in pieces.
- **How** `cover(true)` on a fresh attach, and off 60 ms after the first output, or after 400 ms with none. The fade is the
  one saved output has (`.term .xt`, .18 s).
- **Where** `onReplay` and `data` in `term.ts`, beside `revealIn`.
- **Keys go through** while it is covered, and any key uncovers it at once.
- **Not** for a resumed session (it has its own way), nor under the conversation, which covers the terminal anyway.

### 8. Tabs

- **When** a tab is closed, moved, or another one is chosen.
- **What is seen** Closed: it goes, and those to its right close up. Moved: they trade places. Chosen: the underline
  slides to the new tab. The content under it changes at once.
- **How** `glide` along x, `--move`. The underline: `thumb`, `--quick`, so it keeps up with Next Tab pressed again and again.
- **Where** `tabStrip` in `canvas.ts`. `.tab::after` keeps its look and loses its transition.
- **Not** between two panes: the underline doesn't travel from one strip to another.

### 9. The windows view

- **When** a dragged window is let go, a window comes or goes in the standard layout, or the size is changed.
- **What is seen** Let go: the window settles the last few points onto its cell, where today it jumps. Otherwise: windows glide
  to their new cells.
- **How** Each window has its new size at once and is moved by `translate` alone, `--move`. The landing starts from where the
  window was held.
- **Where** `grabWindow` and `renderWindows` in `canvas.ts`, keyed by session id or view key.
- **In a layout of your own no other window moves**, as decided: only the one you moved, or the new one fading in.
- **Not** while the size slider or a window's edge is being dragged, nor when the app's window is resized. Not between the
  Standard and Windows views: that is a different picture, and it changes at once.
- **Linux** draws terminals on the CPU. Leave board motion off there until it has been seen on a real machine.

### 10. Where a drag will land

- **When** a row or tab is dragged over the panes.
- **What is seen** The blue preview glides from half to half as the pointer moves. It appears at once, without a glide, the
  first time.
- **How** The `.12s` transition is there already. `hit` in `canvas.ts` hides the preview on each move of the pointer and then
  measures, which ends the transition before it begins. Hide it only when there is nothing under the pointer to drop on.
- **Not** for the small line between tabs, which has to be exact, or the label at the pointer.

## Everywhere else

### 11. Panels that close

Almost everything in Still arrives softly and vanishes in one frame. This is the smallest change with the widest effect.

- **When** search, Settings, a sheet, the usage, Still Cloud or model panel, a toast, the update card, the card of an ended session,
  or the team chat closes.
- **What is seen** It fades. It doesn't move or shrink.
- **How** `leave(el)`: opacity to 0 over `--quick`.
- **The app has moved on already.** Focus goes back, the command runs and clicks pass through on the first frame. A panel that is
  opened again while it fades is a new one, on top.
- **Where** `close` in `palette.ts`, `settings.ts` and `launch.ts`; `closeUsage` in `sidebar.ts`; `closeCloud`; `closeTalk`; `toast` in
  `ui.ts`; `clearEnd` in `term.ts`; `update.ts`. The chat's room is given back first, once, and the panel fades over it.
- **Jump to live** in a terminal fades in and out the same way, as the conversation's own button does.
- **Not** the command list over the message box, the find bar or a rename field: they follow typing.

### 12. Segmented controls

- **When** Sessions, Files and Changes are switched, or Standard and Windows, Conversation and Terminal, or a choice in Settings.
- **What is seen** The light tile slides under the new choice, as in macOS. The content changes at once.
- **How** The tile becomes a `::before` of the chosen button, and `thumb` moves its `left` and `right` from the old button's edges,
  `--move`. The words lie above it and don't move.
- **Where** `.seg` and `.sb-modes` in `style.css`, and wherever they are drawn (`renderModes`, `viewSwitch`, `Reader.paint`, `choice` in
  `settings.ts`). The buttons differ in width in most languages, so the tile's width changes on the way.

### 13. Keep Awake

- **When** it is switched on or off, or begins and stops holding the Mac.
- **What is seen** What `style.css` already describes: the button lights up, the cup settles a little lower, and the steam comes up.
- **How** Keep the control's element between redraws of the toolbar and change its classes. The CSS does the rest.
- **Where** `awakeControl` in `main.ts`.
- **Not** moving steam. It is still once it is there (see Staying fast in `CLAUDE.md`).

### 14. Usage bars

- **When** a limit's figure changes.
- **What is seen** The bar grows to the new value. After a reset it runs back.
- **How** The `.3s` on the width is there. Set the new width on the bar that is there and don't draw the row anew.
- **Where** `usageRow` in `usage.ts`, and what draws the rows in `sidebar.ts`.
- **Not** counting digits.

### 15. Send and Stop

- **When** the button by the message box turns from an arrow into a stop sign, and back.
- **What is seen** One fades into the other in place.
- **How** Both icons in one cell, opacity over `--quick`, in place of `display`. CSS alone: the button is a live element.
- **Where** `.reader-go` in `style.css`.

### 16. A step that is done

- **When** a subagent finishes or an item of the agent's checklist is checked off, in a conversation that is open.
- **What is seen** The check pops in, once.
- **How** Scale .6 to 1 with opacity, the pop curve, 260 ms. Failed and Stopped appear with no motion.
- **Where** `helped` and `checklist` in `chat.ts`. The checklist is drawn anew each time, so by item. Not for what was done
  before the conversation was opened (`begun`).

### 17. Changes and Files

- **When** a file is staged, unstaged, discarded or committed, or a folder is opened or closed.
- **What is seen** As in the Sessions list: the row goes from one section and fades in in the other, and the rest closes up or makes
  room. After a commit its line fades in under History, which says that it worked.
- **How** `glide`, keyed by section and path. In Files an opened folder's rows fade in and those below move down.
  The arrow of a folder or a commit turns as in 3.
- **Where** `render` in `changes.ts`, `renderTree` in `explorer.ts`.
- **Not** when an agent's edits change the list. It redraws by itself many times a minute, and a list that moves by itself is
  noise. Only after something you did there.

### 18. The sidebar itself

- **When** it is shown.
- **What is seen** The panes take their new size at once, and the sidebar's content fades in. Hiding it is instant.
- **How** Opacity, `--quick`. Every terminal is resized once, as today.
- **Not** a slide. With the width animated, every terminal would be resized all the way. With the panes slid over, a
  strip at the right would stay empty meanwhile.

### 19. Back, on a phone

- **When** you leave a screen.
- **What is seen** It slides out to the right, over the one before. Today it slides in and vanishes.
- **How** `m-in` in reverse, .2 s. The screen below is drawn and takes taps from the first frame. `home()` slides the top one only.
- **Where** `pop` in `mobile/web/src/nav.ts`, which already asks for Reduce Motion.

## What stays still

On purpose, so that nobody adds it later:

- **Switching** between sessions, tabs, workspaces, and the Standard and Windows views. It happens hundreds of times a day.
- **Typing and terminals.** No smooth cursor, no smooth scrolling, no fading lines.
- **Search results**, and any list that follows typing.
- **An agent's logo in a row**, and your own face.
- **What others do**, beyond the bubbles that pop in today and rows making room.
- **The conversation's steps** folding into one line: the text is held at its end, and a second motion would fight that.
- **Hover.** Colors change at once, as they do in macOS.
- **Shadows and anything inside an SVG**, endlessly. Both are painted by the page on every frame.
- **Celebrations.** No confetti, no shimmer, no progress that is made up.

## Reduce Motion

Everything here goes straight to its end state. The one thing that goes on is what says "working": the ring and the spark fade
slowly in place of turning (see [issue 2](#2-the-working-ring-stands-still-under-reduce-motion)).

## Order of work

1. **The [issues](#issues-in-the-app-today)**, the two tokens, and 10, 13, 14 and 15. Small, and each is worth having alone. *Built.*
2. **`motion.ts` and the Sessions list**: 1 to 5. This is where most of the feeling comes from. *Built.*
3. **Panels that close**: 11.
4. **The canvas**: 6 to 9.
5. **The rest**: 12, 16 to 19.

Each step can ship by itself. After step 2, use it for a few days before going on: if a motion is noticed, make it shorter or
take it out.

## Done when

- `make check` passes. No new texts are needed, so no new translations.
- **Redrawing with nothing changed starts no animation.** Count calls of `Element.animate` in a hidden copy over
  `invalidate('sidebar')` and `invalidate('canvas')`: zero.
- **A redraw in mid-flight doesn't start it over**: the same `startTime` on the new node.
- **Each terminal is resized once** per change of layout (count `term.onResize`).
- **The keyboard is where it belongs on the first frame**: the name field after a new agent, the terminal after a new shell, the
  pane after search closes. A key typed at that moment arrives.
- **Nothing is left behind**: 300 ms after a panel closes its element is gone, also when it was opened and closed quickly.
- **With Reduce Motion** `Element.animate` is never called, and the ring still shows work.
- Both sidebar layouts (List and Cards), light and dark, gaps on and glued.
- The page works in the Windows and Linux app, the browser and the phone, which share `ui/src`.
- At rest Still uses as much CPU as before, measured as `CLAUDE.md` says. How it feels can't be judged in a hidden copy, whose
  frames are throttled: that takes a person and a real window.

## What this is based on

Tried in a hidden copy on a Mac: which of the declared transitions run, which nodes survive a redraw, the drop preview, a
window's landing, the board's scroll position, how often terminals are resized, and a prototype of `glide` and `thumb` with
rows arriving, leaving, reordering and unfolding in both layouts. Reduce Motion was tried by applying its rules by hand.

Read in the code only: History's, a computer's and the background tasks' arrows, the panels' closing, smooth scrolling under
Reduce Motion, the conversation, Changes, and the phone. Not tried: Windows, Linux, a phone, a browser, or how smooth any of it is.

## Issues in the app today

Found while writing this, and fixed with step 1, but for the transitions of issue 5 whose motion comes with animations 8,
12 and 17. Line numbers are those of commit `938888e`, before the fixes.

| # | Issue | Kind | Needed by |
| --- | --- | --- | --- |
| 1 | The windows view loses its scroll position | bug | 6, 9 |
| 2 | The working ring stands still under Reduce Motion | bug | |
| 3 | Scripted motion ignores Reduce Motion | bug | all of them |
| 4 | The drag preview jumps instead of gliding | bug, small | 10 |
| 5 | Transitions that never play | dead code | 3, 8, 12, 13, 14 |

### 1. The windows view loses its scroll position

- **What happens** With more windows than fit, scroll the board down and then choose a session in the list, or start, archive or
  remove one. The board goes back to its top, and at most scrolls just far enough to show the window in front.
- **Cause** Each redraw of the canvas makes a new `.board` (`renderWindows`, `canvas.ts:159`) and puts it in place of the old one
  (`canvas.ts:101`). Nothing carries its `scrollTop` over.
- **Fix** Read `scrollTop` before the redraw and set it after, when the board is still the same workspace's. `renderSessions` does this
  for the list already.
- **Checked** in a hidden copy with nine large windows: 300, 500 and 700 each became 0 after `invalidate('canvas')`.

### 2. The working ring stands still under Reduce Motion

- **What happens** With Reduce Motion on, the ring and the spark of a working agent don't move at all, so it looks stuck.
- **Cause** `style.css:414` and `style.css:1286` give them a slow fade instead of a turn (`spark-breathe`). The rule for `*` at
  `style.css:1097` says `animation: none !important`, which wins.
- **Fix** Leave `.spinner`, the sparks and `.m-spark` out of that rule.
- **Checked** by applying both rules in a hidden copy: the ring's animation came out as `none`. Not seen with the system's
  setting on.

### 3. Scripted motion ignores Reduce Motion

- **What happens** With Reduce Motion on, faces still pop, the card of an ended session still rises, the shelf over the message box still
  changes height, and the conversation still glides to its end.
- **Cause** The rule at `style.css:1097` reaches CSS only. `Element.animate` (`faces.ts:113`, `term.ts:636`, `reader.ts:466`) and
  `behavior: 'smooth'` (`chat.ts:157`, `reader.ts:137`, `talkpanel.ts:101`) never ask.
- **Fix** One `calm()` in `motion.ts`, asked by all six. `mobile/web/src/nav.ts` has the same check for its screens.
- **Checked** for `Element.animate`: it ran with the rule applied. The smooth scrolling is read from the code.

### 4. The drag preview jumps instead of gliding

- **What happens** Drag a session over a pane from its left half to its right: the blue preview jumps, though `#drop` has a `.12s`
  transition for exactly this (`style.css:740`).
- **Cause** `hit` hides the preview at each move of the pointer (`canvas.ts:854`) and then measures the pane, which makes the browser
  take note of it as hidden. An element that comes back from `display: none` starts no transition.
- **Fix** Hide it only when there is nothing under the pointer to drop on. It takes no pointer events, so it is never in its
  own way.
- **Checked** in a hidden copy: from one half to the other, no transition ran. A test element that was hidden and measured
  first started none either, and one that stayed visible did.

### 5. Transitions that never play

The element is replaced by one that is already in its final state, so there is nothing to run from.

| What | Rule in `style.css` | Replaced by | Checked | Then |
| --- | --- | --- | --- | --- |
| Arrow of a workspace | 550 | `setKids` | ran nothing | animation 3 |
| Arrows of History, background tasks, a computer | 434, 443, 475 | `setKids` | read only | animation 3 |
| Arrow of a folder in Files | 611 | `setKids` | ran nothing | animation 17 |
| Arrow of a commit in Changes | 645 | `setKids` | read only | animation 17 |
| Highlight of Sessions, Files, Changes and of Standard, Windows | 114 | `renderModes`, `renderToolbar` | ran nothing | animation 12 |
| Tab underline | 721 | `renderCanvas` | ran nothing | animation 8 |
| Keep Awake: button, cup and steam | 673, 679, 681 | `renderToolbar` | ran nothing | animation 13 |
| Usage bars | 274 | `renderUsage` | ran nothing | animation 14 |
| Ring around a theme in Settings | 1049 | its list | read only | delete the rule |

A rule whose motion moves to `motion.ts` is deleted with it, so that the style sheet says only what happens.
