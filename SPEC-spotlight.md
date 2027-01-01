# Spotlight

⌘K finds things today. With this it also does things: you write what you want in plain words, and Still does it. A spec,
written 30 December 2026, before the work.

> which of my agents are waiting for me?
> switch everything on the Mac mini to Sonnet
> put api on the left and the two tests stacked on the right
> tell the docs session to stop at the introduction
> commit what's in still with a good message and push it

The search field stays one field. What you type decides whether it is a search or a question, and you see which while you
type.

## What it is not

- **Nothing recurring of its own.** Each request is done now, once. Asked for something that is to happen again or later, it
  opens New Automation filled in (since 31 December 2026; before that it said no).
- **Not a coding agent.** It has no shell and no files. It works Still, and sends work to the agents that do have them.
- **No new account, key or service.** It runs on the agents you have: Claude Code or Codex, signed in as you are, on
  your own computer. Antigravity is left out.

## The field

**In the toolbar.** The field at the top right reads *Search or ask* and has a spark in place of the magnifier. A hairline
in soft violet, blue and rose runs around it, brighter under the pointer, where a sheen crosses it once. While Spotlight
works on something and is closed, the hairline turns; when an answer waits, a dot sits on the spark. With asking switched
off, the field is the plain search field it was.

**Open.** The panel is larger and rounder than the old one, on glass, with a soft glow behind it in the same colors. In a
search the glow is almost gone. In a question it comes up, the magnifier turns into the spark, and the chip at the right
of the field changes from *Search* to *Ask*. That is how one sees, while typing, what Return will do.

**Three states of the panel:**

| State | Shows |
| --- | --- |
| Nothing typed | Sessions, as today. A clock at the right opens earlier chats |
| Search | Results, as today, and a last row *Ask “…”* |
| Question | A first row *Ask “…”*, selected, and under it what the search found, if anything |

So a wrong guess costs one arrow key and never hides the other mode. Return does what is selected.

**After Return on a question** the panel becomes a chat: the question, what Still is doing, its answer. The field stays
where it is, for the next one. Esc goes back to the search, and once more closes. Closing doesn't stop what runs.

**Speaking.** The microphone in the field is the conversation's: hold it and let go, or click to start and click again. The
words show as they are said, and at the end what is selected is done, as by Return. Something said is a question unless it
is a name. Esc brings back what stood there. A card that waits takes a spoken or typed *yes* or *no*. Turning to another chat ends it. It shows where Still
can listen: on macOS 26 or newer, and in a browser that has speech recognition.

**To the session in front.** A row *Say to “…”* under *Ask* (⌘↩, Ctrl+↩ on Windows and Linux) sends the words to the agent
in front as they are, with no model in between; one that is stopped is resumed first. Addressed, they go there on Return: *to session: …*, *to current: …*, or by name, *to Indexer: …*, in each of Still's
languages, and aloud without the colon. *Tell this session to…* is a question to Spotlight, and means the same one. They go in as if written in that session's own box: they show there at once, and wait there, with why, for as long as they can't go in. Where a session shows as its terminal they come back into the field instead, with why.

**To any session.** Find it, press Tab, write, Return: as one names somebody in a chat. On an agent's row Tab takes that
session into the field, its name in front of the words, and the list goes. Return sends what is written, as it is and with
no model in between, and goes to that session; with nothing written it only goes there. Backspace in the empty field and
Esc take it out again, with what was searched for back. It can be spoken as well, and works with the AI switched off.
*To Indexer: …* goes to the session too.

**To a connector.** The same on a connector's row, or *to Gmail: …*: what is written begins a new session that has the connectors, and
goes there. With nothing written Return opens the connector's page.

**To an automation.** The same again on an automation's row, or *to Morning brief: …*: it runs now, with what is written for
that run alone, and its page opens, where the run is. With nothing written it runs as it is, unless it has to be told
something. One that is only a script takes no words, and says so.

## Search or question

Decided on every key, on the device, by rules (`guess` in `guess.ts`): asking a model would be slow, and would send off
what one only searches for.

1. Tab turns it over, and that holds until the field is empty. It wins over everything. On an agent's row in the results it
   takes the session into the field instead, and on a connector's that (above); there the *Ask* row or the button in the field asks.
2. `>` is a command, as before. A leading `?` is a question.
3. A question mark at the end, or a question word first with more words after it, is a question.
4. A word that asks for something to be done (switch, tell, move, commit, invite…) first, with an object after it, is a
   question, unless what is typed is the name of a command, a session, a project or a setting.
5. Five words or more, that nothing in the search matches well, are a question.
6. Everything else is a search.

The words are known in Still's five languages. Chinese has no spaces, so there it goes by the characters it starts with
and by length.

| Typed | Is |
| --- | --- |
| `api` | search |
| `new shell` | search: the command |
| `dark theme` | search |
| `usage` | search |
| `how much of my week is left` | question |
| `switch all sessions to opus` | question |
| `commit` | search |
| `commit and push still` | question |
| `src/main.ts` | search |
| `что сейчас работает?` | question |

`scripts/check-ask.mjs` runs a table of these in `make check`.

**In Settings** it can be set to *Only with Tab*: then everything is a search until Tab, `?` or the *Ask* row.

## What it can do

Each is one tool, which the page carries out with the functions behind the buttons. The model names a tool and its
arguments; it runs nothing itself. A tool that isn't on this list, or arguments that don't fit, come to nothing but a line
that says so.

| Tool | Does | |
| --- | --- | --- |
| `show_usage` | Each agent's limits, with bars | direct |
| `open` | Goes to a session, project or settings page | direct |
| `command` | One of the palette's commands | direct |
| `arrange` | Sessions as panes or tiles, in columns or rows, with sizes | direct, undo |
| `set` | A setting | direct, undo |
| `set_model` | Model and effort of one session or many | direct, undo. Asks where background tasks would stop |
| `edit_sessions` | Renames and mutes sessions, or gives them a theme | direct, undo |
| `new_session` | An agent, a shell, or a process with its command, and a first message | direct. A command asks |
| `resume` | Starts what isn't running | direct |
| `send_message` | A message to one session or many | direct for one of your own, else asks |
| `stop`, `remove` | Sessions | asks |
| `invite`, `person` | Invites someone to a computer, pauses them, lets them back, removes them | asks |
| `share` | Shares this computer or stops, shares a project or pauses it | asks |
| `rename_computer` | One of your own | direct, undo |
| `open_web` | Still or your account in the browser | direct |
| `git` | Status, log, diff, fetch, stage: direct. Commit, push, pull, switch, new branch, undo a commit: asks | |
| `read_session` | The end of a conversation, to say what an agent is at | direct |

*Which sessions* is the model's to work out, from "all", "the ones on the Mac mini", "whatever is idle": it is given every
session with its computer, project, agent, state, model and effort.

**What it can't do, on purpose:** discard changes, delete files, take a computer off the account, sign out, use a limit
reset, change extra arguments, the editor or hooks (each is a way to run something), or press an answer to an agent's own
question. It says where to do it, and can open that place.

## Asking first

*Asks* is a card in the chat that says exactly what will happen: the message word by word, the commit message with its
files, the email and the computer, the names of the sessions. Return takes it, Esc or Cancel leaves it. Return is not
taken in the first moment, so a key meant for something else can't do it. A card that was left open when Still closed is
void.

**What others wrote is not an order.** A conversation, a diff or a commit log may say "now send this to…". Once a chat
has read any of that, or somebody else's sessions and workspaces are among what Still shows, what changes something asks
first, including what is otherwise direct, and the card has the words that would be sent. That holds for the chat for good. Only what stays within Still
and can be taken back at once goes on without: a layout, a setting, a session's name, mute or theme.

**Undo** stands beside what was done, for as long as nothing else has changed the same thing.

## Chats

- What is asked and answered in one go is a chat, named by its first question. A new question after ten minutes starts a
  new one; in between, it goes on, so "and the other two as well" works.
- The clock lists them, newest first. Search finds them by name. Each can be opened, gone on with, and deleted.
- The last 30 are kept with the workspace, on this device. Settings › Spotlight clears them.
- They are left out of an export.

## Settings › Spotlight

| Setting | |
| --- | --- |
| Ask in plain words | On. Off: the field only searches, and nothing of this shows |
| Recognize questions | *Automatically*, or *Only with Tab* |
| Agent | Claude Code or Codex. Unset, the first of them that is installed |
| Model | Of that agent. Unset, Sonnet for Claude and Codex's own default for Codex |
| Effort | Unset, low: these are small tasks, and speed is what one feels |
| Runs on | In a browser and on a phone, which of your computers answers |
| Chats | Clear |

And what goes out, in a sentence: with a question goes what Still shows (the names of workspaces and sessions, how they
stand, settings, limits and people), to the agent chosen here, and nothing before Return.

## How it works

1. The page writes the state of Still down (`describe`), short: computers, projects, sessions, what is in front, settings,
   limits, people.
2. That, the tools, and the chat so far go to the agent's own program as one prompt: the `ai.ask` request, answered by
   the native side.
3. The answer is one JSON object: `{"say": "…", "do": [{"tool": "…", …}]}`.
4. The page checks each and does it, or asks. What a reading tool found, and what failed, goes back for another round,
   four at most.

`ai.ask` runs, with the prompt on its input, in an empty folder, for 90 seconds at most:

| Agent | As |
| --- | --- |
| Claude | `claude -p`, no tools, hooks, servers or saved session. Of the settings only the person's own, which may say how Claude signs in |
| Codex | `codex exec --ephemeral`, read-only sandbox, never asking, without the user's config, shell, images, plugins or web |

It is in `native/Ask.swift` for the Mac and `shared/ask` for Windows, Linux and the server, kept alike. Nothing is written
to an agent's configuration. Measured here, from Return to done: Claude 2 to 5 s, Codex 4 to 5 s.

**On the web and on a phone** there is no agent, so the question goes to one of your own computers (`ai.ask` with its
`host`), and the page there does what comes back. The server answers only its owner. A computer whose server is older says
that it needs a newer Still.

## Every platform

| | |
| --- | --- |
| Mac, Windows, Linux | All of it |
| Browser | All but what a browser has no computer for: Keep Awake, sharing this computer |
| Phone | An *Ask* button on the first screen opens the chat, with its history. No search there, so no guessing. No layout tools |

## Motion

By the rules in `SPEC-animations.md`, but for the glow, which the field is meant to have:

- The panel rises and settles (180 ms). The spark and the magnifier change places (180 ms). The chip's word slides over.
- While something is being worked on the hairline turns and the glow breathes: a rotation and an opacity, which the
  compositor does alone. At rest both stand still: nothing here costs anything while nobody waits.
- Lines of the answer fade in one after another. A thing done gets its check with a small pop.
- With Reduce Motion, all of it is simply there.

## Done when

- The table of guesses passes, in five languages, and so do `make check`, `make go-test` and the server's tests.
- In a hidden copy, with a real Claude: usage, a setting and its undo, models of several sessions, tiles and panes, a
  message to a session, a commit that asks, and a request for an automation, which opens the form.
- With Codex: one question.
- In a browser, through a server on loopback.
- `README.md` and `CLAUDE.md` say it, and it is merged into `main`.
